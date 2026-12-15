package kubeconfig

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func sampleKubeconfigYAML(contexts ...struct {
	name   string
	server string
	ns     string
}) string {
	var b strings.Builder
	b.WriteString("apiVersion: v1\nkind: Config\nclusters:\n")
	for _, c := range contexts {
		b.WriteString(fmt.Sprintf("- name: %s-cluster\n  cluster:\n    server: %s\n", c.name, c.server))
	}
	b.WriteString("users:\n")
	for _, c := range contexts {
		b.WriteString(fmt.Sprintf("- name: %s-user\n  user:\n    token: secret-token-%s\n", c.name, c.name))
	}
	b.WriteString("contexts:\n")
	for _, c := range contexts {
		b.WriteString(fmt.Sprintf("- name: %s\n  context:\n    cluster: %s-cluster\n    user: %s-user\n", c.name, c.name, c.name))
		if c.ns != "" {
			b.WriteString(fmt.Sprintf("    namespace: %s\n", c.ns))
		}
	}
	if len(contexts) > 0 {
		b.WriteString(fmt.Sprintf("current-context: %s\n", contexts[0].name))
	}
	return b.String()
}

func TestSanitizedChildEnv(t *testing.T) {
	in := []string{
		"PATH=/usr/bin",
		"KUBECONFIG=/home/user/.kube/config",
		"kubeconfig=/tmp/other",
		"KubeConfig=foo",
		"KUBECACHEDIR=/tmp/cache",
		"HOME=/home/user",
	}
	got := SanitizedChildEnv(in)
	if len(got) != 3 {
		t.Fatalf("expected 3 entries, got %d: %v", len(got), got)
	}
	for _, e := range got {
		if strings.Contains(strings.ToLower(e), "kubeconfig=") {
			t.Fatalf("KUBECONFIG leaked in sanitized env: %v", got)
		}
	}
	// Original slice must not be mutated.
	if len(in) != 6 {
		t.Fatalf("input slice mutated")
	}
}

func TestIsWSLUNCPathAndIgnoreRules(t *testing.T) {
	wslPaths := []string{
		`\\wsl.localhost\Ubuntu-22.04\home\user\.kube\config`,
		`\\WSL$\Debian\home\user\.kube`,
		`//wsl.localhost/Ubuntu/etc/rancher/k3s/k3s.yaml`,
	}
	for _, p := range wslPaths {
		if !IsWSLUNCPath(p) {
			t.Errorf("expected IsWSLUNCPath(%q) = true", p)
		}
	}
	nonWSL := []string{
		`C:\Users\rocket\.kube\config`,
		`/home/user/.kube/config`,
		`\\fileserver\share\kubeconfig`,
	}
	for _, p := range nonWSL {
		if IsWSLUNCPath(p) {
			t.Errorf("expected IsWSLUNCPath(%q) = false", p)
		}
	}

	ignored := []string{
		"config.lock",
		".config.swp",
		".DS_Store",
		"kubecache-1234",
		"kubectx",
		"config.bak",
		"config.bak-20261130-152040",
		"config.backup-1",
		"config.replaced-20261130-160520",
		"config.old",
		"config.orig",
		"config.tmp",
		"config~",
	}
	for _, name := range ignored {
		if !ShouldIgnoreFile(name) {
			t.Errorf("expected ShouldIgnoreFile(%q) = true", name)
		}
	}
	kept := []string{"config", "prod.yaml", "eks-staging.yml", "staging.yml"}
	for _, name := range kept {
		if ShouldIgnoreFile(name) {
			t.Errorf("expected ShouldIgnoreFile(%q) = false", name)
		}
	}
}

func TestMultiSourceDiscoveryAndSizeCaps(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()

	homeDir := t.TempDir()
	kubeDir := filepath.Join(homeDir, ".kube")
	if err := os.MkdirAll(filepath.Join(kubeDir, "nested-subdir"), 0o755); err != nil {
		t.Fatal(err)
	}

	// Default ~/.kube/config
	defCfgPath := filepath.Join(kubeDir, "config")
	defYAML := sampleKubeconfigYAML(struct{ name, server, ns string }{"dev-ctx", "https://127.0.0.1:6443", "default"})
	if err := os.WriteFile(defCfgPath, []byte(defYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	// Depth-1 extra valid file in ~/.kube/
	extraPath := filepath.Join(kubeDir, "prod.yaml")
	extraYAML := sampleKubeconfigYAML(struct{ name, server, ns string }{"prod-ctx", "https://10.0.0.10:6443", "prod"})
	if err := os.WriteFile(extraPath, []byte(extraYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	// Ignored files & depth-2 nested dir file (must not be scanned)
	_ = os.WriteFile(filepath.Join(kubeDir, "ignored.lock"), []byte(extraYAML), 0o600)
	_ = os.WriteFile(filepath.Join(kubeDir, "kubecache-tmp"), []byte(extraYAML), 0o600)
	_ = os.WriteFile(filepath.Join(kubeDir, "nested-subdir", "deep.yaml"), []byte(sampleKubeconfigYAML(struct{ name, server, ns string }{"deep-ctx", "https://10.0.0.99:6443", ""})), 0o600)

	// Oversized file (> 2 MiB) in ~/.kube/ dir scan should be skipped with warning/error, not crash
	oversizeDirFile := filepath.Join(kubeDir, "oversize.yaml")
	oversizeContent := extraYAML + "\n# " + strings.Repeat("a", int(MaxDirFileSize)+1024)
	if err := os.WriteFile(oversizeDirFile, []byte(oversizeContent), 0o600); err != nil {
		t.Fatal(err)
	}

	// KUBECONFIG env var file
	envFile := filepath.Join(t.TempDir(), "env-kubeconfig")
	envYAML := sampleKubeconfigYAML(struct{ name, server, ns string }{"env-ctx", "https://10.0.0.20:6443", "kube-system"})
	if err := os.WriteFile(envFile, []byte(envYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	// Custom file source (> 2 MiB, <= 32 MiB) to verify 32 MiB explicit file cap
	customFile := filepath.Join(t.TempDir(), "large-explicit.yaml")
	customYAML := sampleKubeconfigYAML(struct{ name, server, ns string }{"custom-ctx", "https://10.0.0.30:6443", "apps"}) +
		"\n# " + strings.Repeat("b", int(MaxDirFileSize)+4096)
	if err := os.WriteFile(customFile, []byte(customYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(st, bus, Options{
		HomeDir:       homeDir,
		EnvKubeconfig: envFile,
	})

	if err := mgr.Rescan(ctx); err != nil {
		t.Fatalf("Rescan: %v", err)
	}

	// Add custom file source
	src, err := mgr.AddSource(ctx, "file", customFile, "Large Custom")
	if err != nil {
		t.Fatalf("AddSource: %v", err)
	}
	if src.ClusterCount != 1 {
		t.Fatalf("expected custom source ClusterCount=1, got %d (err=%s)", src.ClusterCount, src.LastError)
	}

	loaded := mgr.ListLoadedClusters()
	if len(loaded) != 4 {
		t.Fatalf("expected 4 loaded clusters (dev, prod, env, custom), got %d: %+v", len(loaded), loaded)
	}

	// Verify deterministic clusterId = sha256("${sourcePath}:${contextName}")[:16]
	sum := sha256.Sum256([]byte(filepath.Clean(defCfgPath) + ":dev-ctx"))
	expectedID := hex.EncodeToString(sum[:])[:16]
	if _, ok := mgr.GetLoadedCluster(expectedID); !ok {
		t.Fatalf("expected deterministic clusterId %s to be loaded", expectedID)
	}

	// Verify ListSources
	sources, err := mgr.ListSources(ctx)
	if err != nil {
		t.Fatalf("ListSources: %v", err)
	}
	if len(sources) != 3 {
		t.Fatalf("expected 3 sources (default, custom, env), got %d", len(sources))
	}

	// Verify RemoveSource soft-deletes its cluster
	if err := mgr.RemoveSource(ctx, src.ID); err != nil {
		t.Fatalf("RemoveSource: %v", err)
	}
	if _, ok := mgr.GetLoadedCluster(ComputeClusterID(customFile, "custom-ctx")); ok {
		t.Fatalf("expected custom-ctx to be removed after RemoveSource")
	}
}

func TestValidationStrictUTF8AndPerContext(t *testing.T) {
	dir := t.TempDir()

	// Invalid UTF-8 file
	badUTF8 := filepath.Join(dir, "bad-utf8.yaml")
	if err := os.WriteFile(badUTF8, []byte{0xff, 0xfe, 0xfd}, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := LoadFile("s1", badUTF8, SourceKindFile, MaxExplicitFileSize); err == nil {
		t.Fatalf("expected UTF-8 error for invalid bytes")
	}

	// Mixed valid + invalid context in one file
	mixedPath := filepath.Join(dir, "mixed.yaml")
	mixed := `apiVersion: v1
kind: Config
clusters:
- name: good-cluster
  cluster:
    server: https://good.example.com:6443
- name: empty-server
  cluster:
    server: ""
users:
- name: good-user
  user:
    token: tok
contexts:
- name: good
  context:
    cluster: good-cluster
    user: good-user
- name: broken-missing-cluster
  context:
    cluster: nonexistent
    user: good-user
- name: broken-empty-server
  context:
    cluster: empty-server
    user: good-user
`
	if err := os.WriteFile(mixedPath, []byte(mixed), 0o600); err != nil {
		t.Fatal(err)
	}
	clusters, warns, err := LoadFile("s1", mixedPath, SourceKindFile, MaxExplicitFileSize)
	if err != nil {
		t.Fatalf("LoadFile mixed unexpected error: %v", err)
	}
	if len(clusters) != 1 || clusters[0].ContextName != "good" {
		t.Fatalf("expected 1 valid context 'good', got %+v", clusters)
	}
	if len(warns) != 2 {
		t.Fatalf("expected 2 per-context warnings, got %d: %v", len(warns), warns)
	}
}

func TestIncrementalSyncSoftDeleteAndEventBus(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()
	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	homeDir := t.TempDir()
	kubeDir := filepath.Join(homeDir, ".kube")
	_ = os.MkdirAll(kubeDir, 0o755)
	cfgPath := filepath.Join(kubeDir, "config")

	twoCtx := sampleKubeconfigYAML(
		struct{ name, server, ns string }{"alpha", "https://10.0.0.1:6443", "ns1"},
		struct{ name, server, ns string }{"beta", "https://10.0.0.2:6443", "ns2"},
	)
	_ = os.WriteFile(cfgPath, []byte(twoCtx), 0o600)

	mgr := NewManager(st, bus, Options{
		HomeDir:             homeDir,
		DisableEnvDiscovery: true,
	})
	if err := mgr.Rescan(ctx); err != nil {
		t.Fatalf("Rescan 1: %v", err)
	}

	select {
	case ev := <-evCh:
		if ev.Type != EventClusterState {
			t.Fatalf("expected %s, got %s", EventClusterState, ev.Type)
		}
		payload, ok := ev.Payload.(ClusterStatePayload)
		if !ok || payload.Type != "clusters.reloaded" {
			t.Fatalf("expected ClusterStatePayload type=clusters.reloaded, got %#v", ev.Payload)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for EventClusterState")
	}

	// Set user preferences on beta
	betaID := ComputeClusterID(cfgPath, "beta")
	alias := "Beta Prod"
	pinned := true
	if _, err := st.UpdateK8sClusterPrefs(ctx, betaID, store.K8sClusterPrefsUpdate{
		Alias:  &alias,
		Pinned: &pinned,
	}); err != nil {
		t.Fatalf("UpdateK8sClusterPrefs: %v", err)
	}

	// Remove beta from kubeconfig -> soft-deleted
	oneCtx := sampleKubeconfigYAML(struct{ name, server, ns string }{"alpha", "https://10.0.0.1:6443", "ns1"})
	_ = os.WriteFile(cfgPath, []byte(oneCtx), 0o600)
	if err := mgr.Rescan(ctx); err != nil {
		t.Fatalf("Rescan 2: %v", err)
	}
	if _, err := st.GetK8sCluster(ctx, betaID); err == nil {
		t.Fatalf("expected beta to be soft-deleted")
	}

	// Restore beta -> prefs must be preserved
	_ = os.WriteFile(cfgPath, []byte(twoCtx), 0o600)
	if err := mgr.Rescan(ctx); err != nil {
		t.Fatalf("Rescan 3: %v", err)
	}
	gotBeta, err := st.GetK8sCluster(ctx, betaID)
	if err != nil {
		t.Fatalf("expected beta restored: %v", err)
	}
	if gotBeta.Alias != "Beta Prod" || !gotBeta.Pinned {
		t.Fatalf("expected beta preferences preserved, got alias=%q pinned=%v", gotBeta.Alias, gotBeta.Pinned)
	}
}

func TestWatcherDebounceAndPolling(t *testing.T) {
	ctx := context.Background()
	for _, forcePoll := range []bool{false, true} {
		name := "fsnotify"
		if forcePoll {
			name = "polling"
		}
		t.Run(name, func(t *testing.T) {
			st, err := store.Open(":memory:")
			if err != nil {
				t.Fatalf("store.Open: %v", err)
			}
			defer st.Close()
			bus := eventbus.New()

			homeDir := t.TempDir()
			kubeDir := filepath.Join(homeDir, ".kube")
			_ = os.MkdirAll(kubeDir, 0o755)
			cfgPath := filepath.Join(kubeDir, "config")
			_ = os.WriteFile(cfgPath, []byte(sampleKubeconfigYAML(
				struct{ name, server, ns string }{"ctx-one", "https://10.0.0.1:6443", ""},
			)), 0o600)

			mgr := NewManager(st, bus, Options{
				HomeDir:             homeDir,
				DisableEnvDiscovery: true,
				DebounceInterval:    20 * time.Millisecond,
				WriteStability:      60 * time.Millisecond,
				PollInterval:        50 * time.Millisecond,
				ForcePolling:        forcePoll,
			})
			if err := mgr.Start(ctx); err != nil {
				t.Fatalf("Start: %v", err)
			}
			defer mgr.Close()

			if len(mgr.ListLoadedClusters()) != 1 {
				t.Fatalf("expected 1 initial cluster")
			}

			// Modify file to add second context
			time.Sleep(30 * time.Millisecond)
			_ = os.WriteFile(cfgPath, []byte(sampleKubeconfigYAML(
				struct{ name, server, ns string }{"ctx-one", "https://10.0.0.1:6443", ""},
				struct{ name, server, ns string }{"ctx-two", "https://10.0.0.2:6443", ""},
			)), 0o600)

			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				if len(mgr.ListLoadedClusters()) == 2 {
					return
				}
				time.Sleep(25 * time.Millisecond)
			}
			t.Fatalf("timed out waiting for %s watcher to detect 2nd context (got %d)", name, len(mgr.ListLoadedClusters()))
		})
	}
}

func TestImportYAMLValidationSanitizationAndDedup(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()

	homeDir := t.TempDir()
	dataDir := t.TempDir()
	mgr := NewManager(st, bus, Options{
		HomeDir:             homeDir,
		DataDir:             dataDir,
		DisableEnvDiscovery: true,
	})

	// 1. Reject empty, malformed, zero-context, and broken-context YAML.
	invalidInputs := []struct {
		label string
		yaml  string
	}{
		{"empty", "   \n\t "},
		{"malformed", "clusters: [not: valid: yaml"},
		{"zero-context", "apiVersion: v1\nkind: Config\nclusters:\n- name: c1\n  cluster:\n    server: https://10.0.0.1:6443\n"},
		{"broken-context", "apiVersion: v1\nkind: Config\ncontexts:\n- name: bad\n  context:\n    cluster: missing\n"},
	}
	for _, tc := range invalidInputs {
		if _, err := mgr.ImportYAML(ctx, "bad", tc.yaml); err == nil {
			t.Fatalf("expected ImportYAML to reject %s input", tc.label)
		}
	}

	// 2. Valid YAML import writes under <DataDir>/kubeconfigs/ and loads clusters.
	validYAML1 := sampleKubeconfigYAML(struct{ name, server, ns string }{"import-prod", "https://10.10.0.1:6443", "prod"})
	src1, err := mgr.ImportYAML(ctx, "prod-cluster.yaml", validYAML1)
	if err != nil {
		t.Fatalf("ImportYAML valid 1: %v", err)
	}
	expectedDir := filepath.Clean(filepath.Join(dataDir, "kubeconfigs"))
	if filepath.Dir(src1.Path) != expectedDir || filepath.Base(src1.Path) != "prod-cluster.yaml" {
		t.Fatalf("unexpected imported path %q (expected dir %q, base prod-cluster.yaml)", src1.Path, expectedDir)
	}
	if src1.ClusterCount != 1 {
		t.Fatalf("expected ClusterCount=1, got %d (err=%s)", src1.ClusterCount, src1.LastError)
	}
	if _, ok := mgr.GetLoadedCluster(ComputeClusterID(src1.Path, "import-prod")); !ok {
		t.Fatalf("expected imported cluster to be loaded immediately")
	}

	// 3. Duplicate name produces a deduplicated filename instead of overwriting.
	validYAML2 := sampleKubeconfigYAML(struct{ name, server, ns string }{"import-prod-2", "https://10.10.0.2:6443", "staging"})
	src2, err := mgr.ImportYAML(ctx, "prod-cluster", validYAML2)
	if err != nil {
		t.Fatalf("ImportYAML valid 2 (dedup): %v", err)
	}
	if src2.Path == src1.Path || filepath.Dir(src2.Path) != expectedDir {
		t.Fatalf("expected deduplicated path under %q different from %q, got %q", expectedDir, src1.Path, src2.Path)
	}
	if len(mgr.ListLoadedClusters()) != 2 {
		t.Fatalf("expected 2 loaded clusters after dedup import, got %d", len(mgr.ListLoadedClusters()))
	}

	// 4. Path traversal & separator sanitization stays strictly inside <DataDir>/kubeconfigs/.
	traversalCases := []struct {
		name       string
		wantPrefix string
	}{
		{"../../etc/passwd", "etc-passwd"},
		{`..\..\Windows\System32\secret.yml`, "Windows-System32-secret"},
		{"..././...", "imported"},
		{"   ", "imported-"},
	}
	for i, tc := range traversalCases {
		yml := sampleKubeconfigYAML(struct{ name, server, ns string }{
			fmt.Sprintf("trav-%d", i),
			fmt.Sprintf("https://10.20.0.%d:6443", i+1),
			"default",
		})
		src, err := mgr.ImportYAML(ctx, tc.name, yml)
		if err != nil {
			t.Fatalf("ImportYAML traversal case %q: %v", tc.name, err)
		}
		if filepath.Dir(src.Path) != expectedDir {
			t.Fatalf("path traversal escaped dir for %q: %q", tc.name, src.Path)
		}
		base := filepath.Base(src.Path)
		if !strings.HasPrefix(base, tc.wantPrefix) || !strings.HasSuffix(base, ".yaml") {
			t.Fatalf("sanitized base for %q = %q, want prefix %q and .yaml suffix", tc.name, base, tc.wantPrefix)
		}
	}
}
