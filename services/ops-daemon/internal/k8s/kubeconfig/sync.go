package kubeconfig

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/fsnotify/fsnotify"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// EventClusterState is the EventBus topic emitted when kubeconfig discovery or
// cluster connection lifecycle state changes.
const EventClusterState = "k8s.cluster.state"

// ClusterStatePayload is emitted on EventBus under EventClusterState.
type ClusterStatePayload struct {
	Type    string   `json:"type,omitempty"`
	Reason  string   `json:"reason"`
	Added   []string `json:"added,omitempty"`
	Updated []string `json:"updated,omitempty"`
	Deleted []string `json:"deleted,omitempty"`
}

// Options configures kubeconfig discovery, debouncing, and polling intervals.
type Options struct {
	HomeDir             string
	DataDir             string
	EnvKubeconfig       string
	DisableEnvDiscovery bool
	DebounceInterval    time.Duration // default 100ms
	WriteStability      time.Duration // default 1000ms
	PollInterval        time.Duration // default 2s (for WSL UNC / ForcePolling)
	ForcePolling        bool
}

func (o Options) withDefaults() Options {
	if o.HomeDir == "" {
		if h, err := os.UserHomeDir(); err == nil {
			o.HomeDir = h
		}
	}
	if strings.TrimSpace(o.DataDir) == "" {
		if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
			o.DataDir = filepath.Join(cfgDir, "Navis", "ops-daemon")
		} else {
			o.DataDir = filepath.Join(os.TempDir(), "navis-ops-daemon")
		}
	}
	if !o.DisableEnvDiscovery && o.EnvKubeconfig == "" {
		o.EnvKubeconfig = os.Getenv("KUBECONFIG")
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

// ChangeCallback is invoked after Rescan detects added, updated, or deleted clusters.
type ChangeCallback func(added, updated, deleted []string)

// Manager manages multi-source kubeconfig discovery, filesystem watching,
// WSL UNC polling, and incremental synchronization into store.Store.
type Manager struct {
	store *store.Store
	bus   *eventbus.Bus
	opts  Options

	scanMu sync.Mutex

	mu          sync.RWMutex
	clusters    map[string]LoadedCluster
	fileHashes  map[string]string // cleanPath -> last content hash
	watchDirs   map[string]bool   // active fsnotify watched paths
	pollTargets map[string]pollTarget
	callbacks   []ChangeCallback

	watcher   *fsnotify.Watcher
	triggerCh chan watchEvent
	cancel    context.CancelFunc
	wg        sync.WaitGroup
	started   bool
	closed    bool
}

type pollTarget struct {
	path  string
	isDir bool
}

// NewManager creates a kubeconfig discovery/sync Manager.
func NewManager(st *store.Store, bus *eventbus.Bus, opts Options) *Manager {
	return &Manager{
		store:       st,
		bus:         bus,
		opts:        opts.withDefaults(),
		clusters:    make(map[string]LoadedCluster),
		fileHashes:  make(map[string]string),
		watchDirs:   make(map[string]bool),
		pollTargets: make(map[string]pollTarget),
		triggerCh:   make(chan watchEvent, 128),
	}
}

// OnChange registers a callback fired whenever Rescan adds, updates, or soft-deletes clusters.
func (m *Manager) OnChange(fn ChangeCallback) {
	if fn == nil {
		return
	}
	m.mu.Lock()
	m.callbacks = append(m.callbacks, fn)
	m.mu.Unlock()
}

// GetLoadedCluster returns the in-memory LoadedCluster (including rest.Config) for clusterID.
func (m *Manager) GetLoadedCluster(clusterID string) (LoadedCluster, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	c, ok := m.clusters[clusterID]
	return c, ok
}

// ListLoadedClusters returns a snapshot of all currently loaded clusters sorted by ID.
func (m *Manager) ListLoadedClusters() []LoadedCluster {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]LoadedCluster, 0, len(m.clusters))
	for _, c := range m.clusters {
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// ListSources returns all kubeconfig discovery sources persisted in store.Store.
func (m *Manager) ListSources(ctx context.Context) ([]types.KubeconfigSource, error) {
	srcs, err := m.store.ListK8sSources(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]types.KubeconfigSource, 0, len(srcs))
	for _, s := range srcs {
		out = append(out, toTypeSource(s))
	}
	return out, nil
}

// AddSource registers a custom "file" or "directory" kubeconfig source and triggers a Rescan.
func (m *Manager) AddSource(ctx context.Context, kind, path, label string) (types.KubeconfigSource, error) {
	normKind := strings.ToLower(strings.TrimSpace(kind))
	switch normKind {
	case "dir", SourceKindDirectory:
		normKind = SourceKindDirectory
	case SourceKindFile:
		normKind = SourceKindFile
	default:
		return types.KubeconfigSource{}, fmt.Errorf("kubeconfig: unsupported source kind %q (expected file or directory)", kind)
	}

	trimmedPath := strings.TrimSpace(path)
	if trimmedPath == "" {
		return types.KubeconfigSource{}, errors.New("kubeconfig: source path is required")
	}
	cleanPath := cleanSourcePath(trimmedPath)

	existing, err := m.store.ListK8sSources(ctx)
	if err != nil {
		return types.KubeconfigSource{}, err
	}
	for _, s := range existing {
		if s.Kind == normKind && cleanSourcePath(s.Path) == cleanPath {
			return toTypeSource(s), nil
		}
	}

	id := ComputeSourceID(normKind, cleanPath)
	src := store.K8sSource{
		ID:      id,
		Kind:    normKind,
		Path:    cleanPath,
		Label:   strings.TrimSpace(label),
		Enabled: true,
	}
	if err := m.store.UpsertK8sSource(ctx, src); err != nil {
		return types.KubeconfigSource{}, err
	}

	if err := m.Rescan(ctx); err != nil {
		return types.KubeconfigSource{}, err
	}

	updated, err := m.store.ListK8sSources(ctx)
	if err != nil {
		return toTypeSource(src), nil
	}
	for _, s := range updated {
		if s.ID == id {
			return toTypeSource(s), nil
		}
	}
	return toTypeSource(src), nil
}

// RemoveSource removes a custom kubeconfig source by ID and triggers a Rescan
// to soft-delete clusters belonging only to that source.
func (m *Manager) RemoveSource(ctx context.Context, id string) error {
	if id == DefaultSourceID || id == EnvSourceID {
		return fmt.Errorf("kubeconfig: cannot remove built-in source %q", id)
	}
	if err := m.store.DeleteK8sSource(ctx, id); err != nil {
		return err
	}
	return m.Rescan(ctx)
}

// ImportYAML validates raw kubeconfig YAML, saves it under <DataDir>/kubeconfigs/,
// and registers it as a managed file source so clusters sync immediately.
func (m *Manager) ImportYAML(ctx context.Context, name string, yamlContent string) (types.KubeconfigSource, error) {
	if strings.TrimSpace(yamlContent) == "" {
		return types.KubeconfigSource{}, errors.New("kubeconfig: invalid yaml: content is required")
	}
	if !utf8.ValidString(yamlContent) {
		return types.KubeconfigSource{}, errors.New("kubeconfig: invalid yaml: content is not valid UTF-8")
	}
	rawBytes := []byte(yamlContent)
	if int64(len(rawBytes)) > MaxExplicitFileSize {
		return types.KubeconfigSource{}, fmt.Errorf("kubeconfig: invalid yaml: exceeds size limit (%d > %d bytes)", len(rawBytes), MaxExplicitFileSize)
	}

	rawCfg, err := clientcmd.Load(rawBytes)
	if err != nil {
		return types.KubeconfigSource{}, fmt.Errorf("kubeconfig: invalid yaml: %w", err)
	}
	if rawCfg == nil || len(rawCfg.Contexts) == 0 {
		return types.KubeconfigSource{}, errors.New("kubeconfig: invalid yaml: no contexts found")
	}

	ctxNames := make([]string, 0, len(rawCfg.Contexts))
	for ctxName := range rawCfg.Contexts {
		ctxNames = append(ctxNames, ctxName)
	}
	sort.Strings(ctxNames)
	validCount := 0
	var ctxWarns []string
	for _, ctxName := range ctxNames {
		if _, warn := buildLoadedContext("", "imported.yaml", SourceKindFile, rawCfg, ctxName); warn != "" {
			ctxWarns = append(ctxWarns, warn)
			continue
		}
		validCount++
	}
	if validCount == 0 {
		return types.KubeconfigSource{}, fmt.Errorf("kubeconfig: invalid yaml: %s", strings.Join(ctxWarns, "; "))
	}

	kubeconfigsDir := cleanSourcePath(filepath.Join(m.opts.DataDir, "kubeconfigs"))
	if err := os.MkdirAll(kubeconfigsDir, 0o700); err != nil {
		return types.KubeconfigSource{}, fmt.Errorf("kubeconfig: create import directory: %w", err)
	}

	baseName := sanitizeImportFilename(name)
	destPath, err := writeUniqueImportFile(kubeconfigsDir, baseName, rawBytes)
	if err != nil {
		return types.KubeconfigSource{}, err
	}

	label := strings.TrimSpace(name)
	if label == "" {
		label = baseName
	}
	src, err := m.AddSource(ctx, SourceKindFile, destPath, label)
	if err != nil {
		_ = os.Remove(destPath)
		return types.KubeconfigSource{}, err
	}
	return src, nil
}

func sanitizeImportFilename(name string) string {
	s := strings.TrimSpace(name)
	s = strings.ReplaceAll(s, "..", "")
	lower := strings.ToLower(s)
	if strings.HasSuffix(lower, ".yaml") {
		s = s[:len(s)-5]
	} else if strings.HasSuffix(lower, ".yml") {
		s = s[:len(s)-4]
	}

	var b strings.Builder
	prevDash := false
	for _, r := range s {
		isSafe := (r >= 'a' && r <= 'z') ||
			(r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') ||
			r == '_' || r == '-'
		if isSafe {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	out := strings.Trim(b.String(), "-_")
	if out == "" {
		return "imported"
	}
	if len(out) > 64 {
		out = strings.TrimRight(out[:64], "-_")
		if out == "" {
			return "imported"
		}
	}
	return out
}

func writeUniqueImportFile(dir, baseName string, data []byte) (string, error) {
	candidate := filepath.Join(dir, baseName+".yaml")
	for attempt := 0; attempt < 16; attempt++ {
		if attempt > 0 {
			var suffixBytes [3]byte
			_, _ = rand.Read(suffixBytes[:])
			candidate = filepath.Join(dir, fmt.Sprintf("%s-%d-%s.yaml", baseName, time.Now().UTC().Unix(), hex.EncodeToString(suffixBytes[:])))
		}
		f, err := os.OpenFile(candidate, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			if errors.Is(err, os.ErrExist) {
				continue
			}
			return "", fmt.Errorf("kubeconfig: write imported file: %w", err)
		}
		_, writeErr := f.Write(data)
		closeErr := f.Close()
		if writeErr != nil {
			_ = os.Remove(candidate)
			return "", fmt.Errorf("kubeconfig: write imported file: %w", writeErr)
		}
		if closeErr != nil {
			_ = os.Remove(candidate)
			return "", fmt.Errorf("kubeconfig: close imported file: %w", closeErr)
		}
		return cleanSourcePath(candidate), nil
	}
	return "", errors.New("kubeconfig: failed to allocate unique filename for import")
}

// Rescan discovers all enabled sources, validates contexts, incrementally syncs
// k8s_clusters in store.Store (soft-deleting missing contexts), and emits
// k8s.cluster.state on EventBus if changes occurred.
func (m *Manager) Rescan(ctx context.Context) error {
	m.scanMu.Lock()
	defer m.scanMu.Unlock()

	now := time.Now().UTC()
	discovered := make(map[string]LoadedCluster)
	newFileHashes := make(map[string]string)
	desiredWatches := make(map[string]bool)
	desiredPolls := make(map[string]pollTarget)

	// 1. Default ~/.kube source (~/.kube/config + depth-1 ~/.kube/*)
	if m.opts.HomeDir != "" {
		kubeDir := cleanSourcePath(filepath.Join(m.opts.HomeDir, ".kube"))
		defaultConfig := cleanSourcePath(filepath.Join(kubeDir, "config"))
		m.registerTarget(kubeDir, true, desiredWatches, desiredPolls)
		m.registerTarget(defaultConfig, false, desiredWatches, desiredPolls)

		count, lastErr := m.scanDefaultSource(kubeDir, defaultConfig, discovered, newFileHashes)
		defSrc := store.K8sSource{
			ID:            DefaultSourceID,
			Kind:          SourceKindDefault,
			Path:          kubeDir,
			Label:         "Default (~/.kube)",
			Enabled:       true,
			ClusterCount:  count,
			LastScannedAt: &now,
			LastError:     lastErr,
		}
		if err := m.store.UpsertK8sSource(ctx, defSrc); err != nil {
			return err
		}
	}

	// 2. User-configured custom file/directory sources from store
	storedSources, err := m.store.ListK8sSources(ctx)
	if err != nil {
		return err
	}
	for _, src := range storedSources {
		if src.ID == DefaultSourceID || src.ID == EnvSourceID {
			continue
		}
		if !src.Enabled {
			src.ClusterCount = 0
			src.LastScannedAt = &now
			src.LastError = ""
			_ = m.store.UpsertK8sSource(ctx, src)
			continue
		}
		cleanPath := cleanSourcePath(src.Path)
		isDir := src.Kind == SourceKindDirectory || src.Kind == "dir"
		m.registerTarget(cleanPath, isDir, desiredWatches, desiredPolls)

		count, lastErr := m.scanCustomSource(src.ID, cleanPath, isDir, discovered, newFileHashes)
		src.ClusterCount = count
		src.LastScannedAt = &now
		src.LastError = lastErr
		if err := m.store.UpsertK8sSource(ctx, src); err != nil {
			return err
		}
	}

	// 3. KUBECONFIG env var paths
	if !m.opts.DisableEnvDiscovery && strings.TrimSpace(m.opts.EnvKubeconfig) != "" {
		envPaths := splitKubeconfigEnv(m.opts.EnvKubeconfig)
		count := 0
		var errs []string
		for _, p := range envPaths {
			m.registerTarget(p, false, desiredWatches, desiredPolls)
			loaded, warns, loadErr := LoadFile(EnvSourceID, p, SourceKindEnv, MaxExplicitFileSize)
			if loadErr != nil {
				if !errors.Is(loadErr, os.ErrNotExist) {
					errs = append(errs, fmt.Sprintf("%s: %v", p, loadErr))
				}
				continue
			}
			if h, err := hashFileState(p, MaxExplicitFileSize); err == nil {
				newFileHashes[p] = h
			}
			for _, c := range loaded {
				if _, exists := discovered[c.ID]; !exists {
					discovered[c.ID] = c
					count++
				}
			}
			errs = append(errs, warns...)
		}
		envSrc := store.K8sSource{
			ID:            EnvSourceID,
			Kind:          SourceKindEnv,
			Path:          m.opts.EnvKubeconfig,
			Label:         "KUBECONFIG",
			Enabled:       true,
			ClusterCount:  count,
			LastScannedAt: &now,
			LastError:     strings.Join(errs, "; "),
		}
		if err := m.store.UpsertK8sSource(ctx, envSrc); err != nil {
			return err
		}
	} else {
		// Remove stale env source entry if env var was cleared.
		_ = m.store.DeleteK8sSource(ctx, EnvSourceID)
	}

	// 4. Incremental sync into store.Store
	existingClusters, err := m.store.ListK8sClusters(ctx)
	if err != nil {
		return err
	}
	existingMap := make(map[string]store.K8sCluster, len(existingClusters))
	for _, c := range existingClusters {
		existingMap[c.ID] = c
	}

	m.mu.RLock()
	prevLoaded := make(map[string]LoadedCluster, len(m.clusters))
	for k, v := range m.clusters {
		prevLoaded[k] = v
	}
	m.mu.RUnlock()

	var added, updated, deleted []string

	// Sort discovered IDs for deterministic sync order
	discoveredIDs := make([]string, 0, len(discovered))
	for id := range discovered {
		discoveredIDs = append(discoveredIDs, id)
	}
	sort.Strings(discoveredIDs)

	for _, id := range discoveredIDs {
		c := discovered[id]
		rec := store.K8sCluster{
			ID:               c.ID,
			SourceID:         c.SourceID,
			SourcePath:       c.SourcePath,
			ContextName:      c.ContextName,
			Name:             c.Name,
			ServerURL:        c.ServerURL,
			DefaultNamespace: c.DefaultNamespace,
		}
		prevDB, inDB := existingMap[id]
		prevMem, inMem := prevLoaded[id]
		if !inDB {
			if err := m.store.UpsertK8sCluster(ctx, rec); err != nil {
				return err
			}
			added = append(added, id)
		} else if clusterMetadataChanged(prevDB, rec) || (inMem && !restConfigEqual(prevMem, c)) || !inMem {
			if err := m.store.UpsertK8sCluster(ctx, rec); err != nil {
				return err
			}
			updated = append(updated, id)
		}
	}

	for _, existing := range existingClusters {
		if _, ok := discovered[existing.ID]; !ok {
			if err := m.store.SoftDeleteK8sCluster(ctx, existing.ID); err != nil && !errors.Is(err, store.ErrNotFound) {
				return err
			}
			deleted = append(deleted, existing.ID)
		}
	}

	m.mu.Lock()
	m.clusters = discovered
	m.fileHashes = newFileHashes
	m.pollTargets = desiredPolls
	callbacks := append([]ChangeCallback(nil), m.callbacks...)
	m.mu.Unlock()

	m.syncWatches(desiredWatches)

	if len(added) > 0 || len(updated) > 0 || len(deleted) > 0 {
		if m.bus != nil {
			m.bus.Publish(eventbus.Event{
				Type: EventClusterState,
				Payload: ClusterStatePayload{
					Type:    "clusters.reloaded",
					Reason:  "kubeconfig_sync",
					Added:   added,
					Updated: updated,
					Deleted: deleted,
				},
			})
		}
		for _, cb := range callbacks {
			cb(added, updated, deleted)
		}
	}

	return nil
}

func (m *Manager) registerTarget(p string, isDir bool, watches map[string]bool, polls map[string]pollTarget) {
	if p == "" {
		return
	}
	if m.opts.ForcePolling || IsWSLUNCPath(p) {
		polls[p] = pollTarget{path: p, isDir: isDir}
		return
	}
	if isDir {
		watches[p] = true
		return
	}
	// Watch parent dir for explicit files so atomic renames / missing-then-created files are caught.
	parent := filepath.Dir(p)
	if parent != "" {
		watches[parent] = true
	}
}

func (m *Manager) scanDefaultSource(
	kubeDir, defaultConfig string,
	discovered map[string]LoadedCluster,
	hashes map[string]string,
) (int, string) {
	count := 0
	var errs []string
	seenFiles := make(map[string]bool)

	// Explicit ~/.kube/config gets 32 MiB cap.
	if _, err := os.Stat(defaultConfig); err == nil {
		seenFiles[defaultConfig] = true
		loaded, warns, loadErr := LoadFile(DefaultSourceID, defaultConfig, SourceKindDefault, MaxExplicitFileSize)
		if loadErr != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", defaultConfig, loadErr))
		} else {
			if h, hErr := hashFileState(defaultConfig, MaxExplicitFileSize); hErr == nil {
				hashes[defaultConfig] = h
			}
			for _, c := range loaded {
				if _, exists := discovered[c.ID]; !exists {
					discovered[c.ID] = c
					count++
				}
			}
		}
		errs = append(errs, warns...)
	}

	// Depth-1 scan of ~/.kube/ gets 2 MiB cap.
	files, err := scanDirFiles(kubeDir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err.Error())
		}
		return count, strings.Join(errs, "; ")
	}
	for _, f := range files {
		if seenFiles[f] {
			continue
		}
		seenFiles[f] = true
		loaded, warns, loadErr := LoadFile(DefaultSourceID, f, SourceKindDefault, MaxDirFileSize)
		if loadErr != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", f, loadErr))
			continue
		}
		if h, hErr := hashFileState(f, MaxDirFileSize); hErr == nil {
			hashes[f] = h
		}
		for _, c := range loaded {
			if _, exists := discovered[c.ID]; !exists {
				discovered[c.ID] = c
				count++
			}
		}
		errs = append(errs, warns...)
	}
	return count, strings.Join(errs, "; ")
}

func (m *Manager) scanCustomSource(
	sourceID, cleanPath string,
	isDir bool,
	discovered map[string]LoadedCluster,
	hashes map[string]string,
) (int, string) {
	if !isDir {
		loaded, warns, err := LoadFile(sourceID, cleanPath, SourceKindFile, MaxExplicitFileSize)
		if err != nil {
			return 0, err.Error()
		}
		if h, hErr := hashFileState(cleanPath, MaxExplicitFileSize); hErr == nil {
			hashes[cleanPath] = h
		}
		count := 0
		for _, c := range loaded {
			if _, exists := discovered[c.ID]; !exists {
				discovered[c.ID] = c
				count++
			}
		}
		return count, strings.Join(warns, "; ")
	}

	files, err := scanDirFiles(cleanPath)
	if err != nil {
		return 0, err.Error()
	}
	count := 0
	var errs []string
	for _, f := range files {
		loaded, warns, loadErr := LoadFile(sourceID, f, SourceKindDirectory, MaxDirFileSize)
		if loadErr != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", f, loadErr))
			continue
		}
		if h, hErr := hashFileState(f, MaxDirFileSize); hErr == nil {
			hashes[f] = h
		}
		for _, c := range loaded {
			if _, exists := discovered[c.ID]; !exists {
				discovered[c.ID] = c
				count++
			}
		}
		errs = append(errs, warns...)
	}
	return count, strings.Join(errs, "; ")
}

func splitKubeconfigEnv(raw string) []string {
	parts := filepath.SplitList(raw)
	seen := make(map[string]bool, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		cp := cleanSourcePath(p)
		if !seen[cp] {
			seen[cp] = true
			out = append(out, cp)
		}
	}
	return out
}

func clusterMetadataChanged(db store.K8sCluster, next store.K8sCluster) bool {
	return db.SourceID != next.SourceID ||
		db.SourcePath != next.SourcePath ||
		db.ContextName != next.ContextName ||
		db.Name != next.Name ||
		db.ServerURL != next.ServerURL
}

func restConfigEqual(a, b LoadedCluster) bool {
	return reflect.DeepEqual(a.ClientConfig, b.ClientConfig)
}

func toTypeSource(s store.K8sSource) types.KubeconfigSource {
	created := s.CreatedAt
	return types.KubeconfigSource{
		ID:            s.ID,
		Kind:          s.Kind,
		Path:          s.Path,
		Label:         s.Label,
		Enabled:       s.Enabled,
		ClusterCount:  s.ClusterCount,
		LastScannedAt: s.LastScannedAt,
		LastError:     s.LastError,
		CreatedAt:     &created,
	}
}

// ComputeSnapshotHash computes a deterministic hash over a sorted map of file hashes.
func ComputeSnapshotHash(hashes map[string]string) string {
	keys := make([]string, 0, len(hashes))
	for k := range hashes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	h := sha256.New()
	for _, k := range keys {
		h.Write([]byte(k))
		h.Write([]byte("="))
		h.Write([]byte(hashes[k]))
		h.Write([]byte("\n"))
	}
	return hex.EncodeToString(h.Sum(nil))
}
