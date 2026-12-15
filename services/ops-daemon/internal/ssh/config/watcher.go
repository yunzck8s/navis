package config

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// Options configures OpenSSH config discovery, fsnotify debouncing, and WSL polling.
type Options struct {
	HomeDir          string
	ConfigPaths      []string
	DebounceInterval time.Duration // default 100ms
	WriteStability   time.Duration // default 1000ms
	PollInterval     time.Duration // default 2s for WSL UNC / ForcePolling
	ForcePolling     bool
}

func (o Options) withDefaults() Options {
	if strings.TrimSpace(o.HomeDir) == "" {
		if h, err := os.UserHomeDir(); err == nil {
			o.HomeDir = h
		}
	}
	if len(o.ConfigPaths) == 0 && o.HomeDir != "" {
		o.ConfigPaths = []string{filepath.Join(o.HomeDir, ".ssh", "config")}
	}
	if o.DebounceInterval <= 0 {
		o.DebounceInterval = 100 * time.Millisecond
	}
	if o.WriteStability <= 0 {
		o.WriteStability = 1000 * time.Millisecond
	}
	if o.PollInterval <= 0 {
		o.PollInterval = 2 * time.Second
	}
	return o
}

type watchEvent struct {
	path   string
	remove bool
}

// Manager discovers and watches ~/.ssh/config (and Include files) in read-only mode,
// syncing discovered hosts into store.Store while never modifying user config files.
type Manager struct {
	store *store.Store
	bus   *eventbus.Bus
	opts  Options

	scanMu sync.Mutex

	mu          sync.RWMutex
	sources     []types.ConfigSource
	fileHashes  map[string]string
	watchDirs   map[string]bool
	pollTargets map[string]bool
	watcher     *fsnotify.Watcher
	triggerCh   chan watchEvent
	cancel      context.CancelFunc
	wg          sync.WaitGroup
	started     bool
	closed      bool
}

// NewManager constructs an OpenSSH config watcher and sync manager.
func NewManager(st *store.Store, bus *eventbus.Bus, opts Options) *Manager {
	return &Manager{
		store:       st,
		bus:         bus,
		opts:        opts.withDefaults(),
		fileHashes:  make(map[string]string),
		watchDirs:   make(map[string]bool),
		pollTargets: make(map[string]bool),
		triggerCh:   make(chan watchEvent, 128),
	}
}

// Start performs an initial Rescan and launches fsnotify + debounce + WSL poll loops.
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

// ListSources returns the most recently scanned OpenSSH config files (primary + Includes).
func (m *Manager) ListSources() []types.ConfigSource {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]types.ConfigSource, len(m.sources))
	copy(out, m.sources)
	return out
}

// Rescan parses all configured OpenSSH config paths and syncs discovered hosts into SQLite.
func (m *Manager) Rescan(ctx context.Context) error {
	m.scanMu.Lock()
	defer m.scanMu.Unlock()

	var (
		allHosts      []ParsedHost
		allSources    []types.ConfigSource
		seenSources   = make(map[string]bool)
		desiredDirs   = make(map[string]bool)
		desiredPolls  = make(map[string]bool)
		nextHashes    = make(map[string]string)
	)

	for _, cfgPath := range m.opts.ConfigPaths {
		abs := cleanPath(expandTilde(cfgPath, m.opts.HomeDir))
		if abs == "" {
			continue
		}
		res, _ := ParseFile(abs, m.opts.HomeDir)
		allHosts = append(allHosts, res.Hosts...)
		for _, src := range res.Sources {
			cPath := cleanPath(src.Path)
			if !seenSources[cPath] {
				seenSources[cPath] = true
				allSources = append(allSources, src)
			}
			if m.opts.ForcePolling || IsWSLUNCPath(cPath) {
				desiredPolls[cPath] = true
			} else {
				desiredDirs[filepath.Dir(cPath)] = true
			}
			if h, err := hashFile(cPath); err == nil {
				nextHashes[cPath] = h
			}
		}
		// Ensure primary config directory is watched even before ~/.ssh/config exists.
		if !m.opts.ForcePolling && !IsWSLUNCPath(abs) {
			desiredDirs[filepath.Dir(abs)] = true
		} else {
			desiredPolls[abs] = true
		}
	}

	var added, updated, deleted []string
	if m.store != nil {
		existing, err := m.store.ListSSHHostsBySource(ctx, "ssh_config")
		if err != nil {
			return err
		}
		existingByID := make(map[string]store.SSHHost, len(existing))
		for _, h := range existing {
			existingByID[h.ID] = h
		}

		discoveredIDs := make(map[string]bool, len(allHosts))
		for _, ph := range allHosts {
			id := ComputeConfigHostID(ph.SourcePath, ph.Alias)
			if discoveredIDs[id] {
				continue
			}
			discoveredIDs[id] = true

			opts := types.HostOptions{
				IdentityFiles:        ph.IdentityFiles,
				ProxyCommand:         ph.ProxyCommand,
				KeepaliveIntervalSec: ph.ServerAliveInterval,
				KeepaliveCountMax:    ph.ServerAliveCountMax,
				ServerAliveInterval:  ph.ServerAliveInterval,
				ServerAliveCountMax:  ph.ServerAliveCountMax,
				ConnectTimeoutSec:    ph.ConnectTimeoutSec,
				SshConfigAlias:       ph.Alias,
			}
			if len(ph.IdentityFiles) > 0 {
				opts.IdentityFilePath = ph.IdentityFiles[0]
			}
			optsJSON, _ := json.Marshal(opts)
			jumpJSON, _ := json.Marshal(ph.ProxyJump)
			if len(ph.ProxyJump) == 0 {
				jumpJSON = []byte("[]")
			}

			authType := "agent"
			if len(ph.IdentityFiles) > 0 {
				authType = "private_key"
			}

			rec := store.SSHHost{
				ID:                 id,
				Source:             "ssh_config",
				SourcePath:         ph.SourcePath,
				Title:              ph.Alias,
				Host:               ph.HostName,
				Port:               ph.Port,
				Username:           ph.User,
				AuthType:           authType,
				ProxyJumpChainJSON: jumpJSON,
				ForwardAgent:       ph.ForwardAgent,
				VerifyHostKey:      ph.VerifyHostKey,
				OptionsJSON:        optsJSON,
			}
			if err := m.store.UpsertDiscoveredSSHHost(ctx, rec); err != nil {
				return err
			}
			if _, existed := existingByID[id]; existed {
				updated = append(updated, id)
			} else {
				added = append(added, id)
			}
		}

		for id := range existingByID {
			if !discoveredIDs[id] {
				if err := m.store.SoftDeleteSSHHost(ctx, id); err == nil {
					deleted = append(deleted, id)
				}
			}
		}
	}

	m.mu.Lock()
	m.sources = allSources
	m.fileHashes = nextHashes
	m.pollTargets = desiredPolls
	m.mu.Unlock()

	m.syncWatches(desiredDirs)

	if m.bus != nil && (len(added) > 0 || len(updated) > 0 || len(deleted) > 0) {
		m.bus.Publish(eventbus.Event{
			Type: types.EventSSHHostState,
			Payload: types.HostStateEvent{
				Reason:  "ssh_config_rescan",
				Added:   added,
				Updated: updated,
				Deleted: deleted,
			},
		})
	}
	return nil
}

// IsWSLUNCPath reports whether p targets a Windows WSL UNC share
// (\\wsl.localhost\ or \\wsl$\), where ReadDirectoryChangesW is unreliable.
func IsWSLUNCPath(p string) bool {
	lower := strings.ToLower(strings.TrimSpace(p))
	return strings.HasPrefix(lower, `\\wsl.localhost\`) ||
		strings.HasPrefix(lower, `\\wsl$\`) ||
		strings.HasPrefix(lower, `//wsl.localhost/`) ||
		strings.HasPrefix(lower, `//wsl$/`)
}

func shouldIgnoreFile(name string) bool {
	base := filepath.Base(name)
	lower := strings.ToLower(base)
	if base == ".DS_Store" || strings.HasSuffix(lower, "~") {
		return true
	}
	for _, suf := range []string{".lock", ".swp", ".tmp", ".bak", ".orig"} {
		if strings.HasSuffix(lower, suf) {
			return true
		}
	}
	return false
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

	var added, removed []string
	for dir := range desired {
		if current[dir] {
			continue
		}
		if _, err := os.Stat(dir); err != nil {
			continue
		}
		if err := w.Add(dir); err == nil {
			added = append(added, dir)
		}
	}
	for dir := range current {
		if !desired[dir] {
			_ = w.Remove(dir)
			removed = append(removed, dir)
		}
	}
	if len(added) > 0 || len(removed) > 0 {
		m.mu.Lock()
		for _, dir := range added {
			m.watchDirs[dir] = true
		}
		for _, dir := range removed {
			delete(m.watchDirs, dir)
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
			if shouldIgnoreFile(ev.Name) {
				continue
			}
			isRemove := ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)
			if ev.Has(fsnotify.Write) || ev.Has(fsnotify.Create) || isRemove {
				select {
				case m.triggerCh <- watchEvent{path: cleanPath(ev.Name), remove: isRemove}:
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
				pending[ev.path] = &fileSample{stableSince: now, remove: true}
				continue
			}
			info, err := os.Stat(ev.path)
			if err != nil {
				pending[ev.path] = &fileSample{stableSince: now, remove: true}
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
				if info.Size() != sample.size || info.ModTime().UnixNano() != sample.modNano {
					sample.size = info.Size()
					sample.modNano = info.ModTime().UnixNano()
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
			targets := make([]string, 0, len(m.pollTargets))
			for p := range m.pollTargets {
				targets = append(targets, p)
			}
			prevHashes := make(map[string]string, len(m.fileHashes))
			for k, v := range m.fileHashes {
				prevHashes[k] = v
			}
			m.mu.RUnlock()

			changed := false
			for _, p := range targets {
				h, err := hashFile(p)
				if err != nil {
					if prevHashes[p] != "" {
						changed = true
						break
					}
					continue
				}
				if prevHashes[p] != h {
					changed = true
					break
				}
			}
			if changed {
				_ = m.Rescan(ctx)
			}
		}
	}
}

func hashFile(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.IsDir() || info.Size() > MaxConfigFileSize {
		return "", os.ErrInvalid
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]), nil
}
