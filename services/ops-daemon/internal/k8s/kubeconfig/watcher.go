package kubeconfig

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"github.com/fsnotify/fsnotify"
)

type watchEvent struct {
	path   string
	remove bool
}

// Start performs an initial Rescan and starts the filesystem watcher (fsnotify)
// with write-stability debouncing and the WSL UNC polling fallback loop.
func (m *Manager) Start(ctx context.Context) error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return context.Canceled
	}
	if m.started {
		m.mu.Unlock()
		return nil
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		m.mu.Unlock()
		return err
	}
	runCtx, cancel := context.WithCancel(ctx)
	m.watcher = w
	m.cancel = cancel
	m.started = true
	m.mu.Unlock()

	if err := m.Rescan(runCtx); err != nil {
		// Initial rescan errors on individual files are captured on sources;
		// only unexpected store failures bubble up here.
		_ = m.Close()
		return err
	}

	m.wg.Add(3)
	go m.fsnotifyLoop(runCtx)
	go m.debounceLoop(runCtx)
	go m.pollLoop(runCtx)

	return nil
}

// Close stops all background watchers and waits for goroutines to exit.
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	cancel := m.cancel
	w := m.watcher
	m.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	var closeErr error
	if w != nil {
		closeErr = w.Close()
	}
	m.wg.Wait()
	return closeErr
}

func (m *Manager) syncWatches(desired map[string]bool) {
	m.mu.Lock()
	w := m.watcher
	if w == nil || m.closed {
		m.mu.Unlock()
		return
	}
	current := make(map[string]bool, len(m.watchDirs))
	for k, v := range m.watchDirs {
		current[k] = v
	}
	m.mu.Unlock()

	// Add new directories/paths that exist on disk.
	added := make([]string, 0)
	for p := range desired {
		if current[p] {
			continue
		}
		if _, err := os.Stat(p); err != nil {
			continue
		}
		if err := w.Add(p); err == nil {
			added = append(added, p)
		}
	}

	// Remove watches no longer desired.
	removed := make([]string, 0)
	for p := range current {
		if !desired[p] {
			_ = w.Remove(p)
			removed = append(removed, p)
		}
	}

	if len(added) > 0 || len(removed) > 0 {
		m.mu.Lock()
		for _, p := range added {
			m.watchDirs[p] = true
		}
		for _, p := range removed {
			delete(m.watchDirs, p)
		}
		m.mu.Unlock()
	}
}

func (m *Manager) fsnotifyLoop(ctx context.Context) {
	defer m.wg.Done()
	m.mu.RLock()
	w := m.watcher
	m.mu.RUnlock()
	if w == nil {
		return
	}

	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-w.Events:
			if !ok {
				return
			}
			if ShouldIgnoreFile(ev.Name) {
				continue
			}
			isRemove := ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)
			if ev.Has(fsnotify.Write) || ev.Has(fsnotify.Create) || isRemove {
				select {
				case m.triggerCh <- watchEvent{path: cleanSourcePath(ev.Name), remove: isRemove}:
				default:
				}
			}
		case _, ok := <-w.Errors:
			if !ok {
				return
			}
		}
	}
}

// debounceLoop implements awaitWriteFinish semantics:
//   - remove/rename events debounce for DebounceInterval (default 100ms)
//   - write/create events poll every DebounceInterval (100ms) until file size & mtime
//     remain unchanged for WriteStability (default 1000ms)
func (m *Manager) debounceLoop(ctx context.Context) {
	defer m.wg.Done()

	type fileSample struct {
		size        int64
		modNano     int64
		stableSince time.Time
		remove      bool
	}

	pending := make(map[string]*fileSample)
	ticker := time.NewTicker(m.opts.DebounceInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-m.triggerCh:
			now := time.Now()
			if ev.remove {
				pending[ev.path] = &fileSample{
					stableSince: now,
					remove:      true,
				}
				continue
			}
			info, err := os.Stat(ev.path)
			if err != nil {
				pending[ev.path] = &fileSample{
					stableSince: now,
					remove:      true,
				}
				continue
			}
			pending[ev.path] = &fileSample{
				size:        info.Size(),
				modNano:     info.ModTime().UnixNano(),
				stableSince: now,
			}

		case <-ticker.C:
			if len(pending) == 0 {
				continue
			}
			now := time.Now()
			ready := false
			for p, sample := range pending {
				if sample.remove {
					if now.Sub(sample.stableSince) >= m.opts.DebounceInterval {
						delete(pending, p)
						ready = true
					}
					continue
				}
				info, err := os.Stat(p)
				if err != nil {
					delete(pending, p)
					ready = true
					continue
				}
				curSize := info.Size()
				curMod := info.ModTime().UnixNano()
				if curSize != sample.size || curMod != sample.modNano {
					sample.size = curSize
					sample.modNano = curMod
					sample.stableSince = now
					continue
				}
				if now.Sub(sample.stableSince) >= m.opts.WriteStability {
					delete(pending, p)
					ready = true
				}
			}
			if ready {
				_ = m.Rescan(ctx)
			}
		}
	}
}

// pollLoop handles Windows WSL UNC paths (\\wsl.localhost\, \\wsl$\) and
// ForcePolling targets via periodic stat+sha256 comparison (default 2s).
func (m *Manager) pollLoop(ctx context.Context) {
	defer m.wg.Done()

	ticker := time.NewTicker(m.opts.PollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.mu.RLock()
			if len(m.pollTargets) == 0 {
				m.mu.RUnlock()
				continue
			}
			targets := make([]pollTarget, 0, len(m.pollTargets))
			for _, t := range m.pollTargets {
				targets = append(targets, t)
			}
			prevHashes := make(map[string]string, len(m.fileHashes))
			for k, v := range m.fileHashes {
				prevHashes[k] = v
			}
			m.mu.RUnlock()

			if m.pollTargetsChanged(targets, prevHashes) {
				_ = m.Rescan(ctx)
			}
		}
	}
}

func (m *Manager) pollTargetsChanged(targets []pollTarget, prevHashes map[string]string) bool {
	current := make(map[string]string)
	for _, t := range targets {
		if t.isDir {
			files, err := scanDirFiles(t.path)
			if err != nil {
				continue
			}
			for _, f := range files {
				if h, hErr := hashFileState(f, MaxDirFileSize); hErr == nil {
					current[f] = h
				}
			}
		} else {
			if h, hErr := hashFileState(t.path, MaxExplicitFileSize); hErr == nil {
				current[t.path] = h
			}
		}
	}

	for path, h := range current {
		if prevHashes[path] != h {
			return true
		}
	}
	// Detect deleted polled files that belonged to one of the polled targets.
	for oldPath := range prevHashes {
		if _, exists := current[oldPath]; exists {
			continue
		}
		for _, t := range targets {
			if (!t.isDir && oldPath == t.path) || (t.isDir && filepath.Dir(oldPath) == t.path) {
				return true
			}
		}
	}
	return false
}
