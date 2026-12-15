package helm

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/repo"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/version"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeClusterProvider struct {
	restCfg   *rest.Config
	clientset kubernetes.Interface
}

func (f *fakeClusterProvider) GetClusterConfig(_ context.Context, _ string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	return f.restCfg, f.clientset, nil, nil
}

func (f *fakeClusterProvider) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	return types.ClusterSummary{ID: clusterID, Name: "test", Status: types.ClusterStatusAccessGranted}, true
}

func (f *fakeClusterProvider) ListClusterSummaries() []types.ClusterSummary { return nil }
func (f *fakeClusterProvider) MarkClusterUsed(_ string) func()             { return func() {} }
func (f *fakeClusterProvider) GetClusterPrefs(_ string) (store.K8sCluster, bool) {
	return store.K8sCluster{}, false
}

// startFakeHelmAPIServer spins up a minimal K8s API server supporting Discovery,
// Secrets (for Helm v3 secret storage driver), Namespaces, and ConfigMaps.
func startFakeHelmAPIServer(t *testing.T) *httptest.Server {
	t.Helper()
	var mu sync.Mutex
	secrets := map[string]corev1.Secret{}
	configMaps := map[string]corev1.ConfigMap{}

	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		defer mu.Unlock()

		p := r.URL.Path
		switch {
		case p == "/version":
			_ = json.NewEncoder(w).Encode(version.Info{Major: "1", Minor: "31", GitVersion: "v1.31.0"})
		case p == "/openapi/v2":
			w.Header().Set("Content-Type", "application/com.github.proto-openapi.spec.v2.v1.0+protobuf")
			w.WriteHeader(http.StatusOK)
		case p == "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})
		case p == "/apis":
			_ = json.NewEncoder(w).Encode(metav1.APIGroupList{})
		case p == "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{
					{Name: "namespaces", Namespaced: false, Kind: "Namespace", Verbs: []string{"get", "list", "create"}},
					{Name: "secrets", Namespaced: true, Kind: "Secret", Verbs: []string{"get", "list", "create", "update", "delete"}},
					{Name: "configmaps", Namespaced: true, Kind: "ConfigMap", Verbs: []string{"get", "list", "create", "update", "patch", "delete"}},
				},
			})

		case strings.HasPrefix(p, "/api/v1/namespaces/") && strings.HasSuffix(p, "/secrets"):
			parts := strings.Split(strings.Trim(p, "/"), "/")
			ns := parts[3]
			if r.Method == http.MethodGet {
				var items []corev1.Secret
				for k, s := range secrets {
					if strings.HasPrefix(k, ns+"/") {
						items = append(items, s)
					}
				}
				_ = json.NewEncoder(w).Encode(corev1.SecretList{
					TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "SecretList"},
					Items:    items,
				})
				return
			}
			if r.Method == http.MethodPost {
				var s corev1.Secret
				_ = json.NewDecoder(r.Body).Decode(&s)
				s.Namespace = ns
				secrets[ns+"/"+s.Name] = s
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(s)
				return
			}

		case p == "/api/v1/secrets" && r.Method == http.MethodGet:
			var items []corev1.Secret
			for _, s := range secrets {
				items = append(items, s)
			}
			_ = json.NewEncoder(w).Encode(corev1.SecretList{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "SecretList"},
				Items:    items,
			})

		case strings.Contains(p, "/secrets/"):
			parts := strings.Split(strings.Trim(p, "/"), "/")
			if len(parts) == 6 {
				ns, name := parts[3], parts[5]
				key := ns + "/" + name
				switch r.Method {
				case http.MethodGet:
					s, ok := secrets[key]
					if !ok {
						http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
						return
					}
					_ = json.NewEncoder(w).Encode(s)
				case http.MethodPut:
					var s corev1.Secret
					_ = json.NewDecoder(r.Body).Decode(&s)
					s.Namespace = ns
					secrets[key] = s
					_ = json.NewEncoder(w).Encode(s)
				case http.MethodDelete:
					delete(secrets, key)
					_ = json.NewEncoder(w).Encode(metav1.Status{
						TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
						Status:   metav1.StatusSuccess,
					})
				}
				return
			}

		case strings.HasPrefix(p, "/api/v1/namespaces/") && strings.HasSuffix(p, "/configmaps"):
			parts := strings.Split(strings.Trim(p, "/"), "/")
			ns := parts[3]
			if r.Method == http.MethodPost {
				var cm corev1.ConfigMap
				_ = json.NewDecoder(r.Body).Decode(&cm)
				cm.Namespace = ns
				configMaps[ns+"/"+cm.Name] = cm
				w.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(w).Encode(cm)
				return
			}

		case strings.Contains(p, "/configmaps/"):
			parts := strings.Split(strings.Trim(p, "/"), "/")
			if len(parts) == 6 {
				ns, name := parts[3], parts[5]
				key := ns + "/" + name
				switch r.Method {
				case http.MethodGet:
					cm, ok := configMaps[key]
					if !ok {
						http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
						return
					}
					_ = json.NewEncoder(w).Encode(cm)
				case http.MethodPut, http.MethodPatch:
					raw, _ := io.ReadAll(r.Body)
					var patch map[string]any
					_ = json.Unmarshal(raw, &patch)
					cm := configMaps[key]
					cm.APIVersion = "v1"
					cm.Kind = "ConfigMap"
					cm.Name = name
					cm.Namespace = ns
					if d, ok := patch["data"].(map[string]any); ok {
						if cm.Data == nil {
							cm.Data = map[string]string{}
						}
						for k, v := range d {
							if s, ok := v.(string); ok {
								cm.Data[k] = s
							}
						}
					}
					configMaps[key] = cm
					_ = json.NewEncoder(w).Encode(cm)
				case http.MethodDelete:
					delete(configMaps, key)
					_ = json.NewEncoder(w).Encode(metav1.Status{
						TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
						Status:   metav1.StatusSuccess,
					})
				}
				return
			}

		case strings.HasPrefix(p, "/api/v1/namespaces/"):
			parts := strings.Split(strings.Trim(p, "/"), "/")
			if len(parts) == 4 && r.Method == http.MethodGet {
				_ = json.NewEncoder(w).Encode(corev1.Namespace{
					TypeMeta:   metav1.TypeMeta{APIVersion: "v1", Kind: "Namespace"},
					ObjectMeta: metav1.ObjectMeta{Name: parts[3]},
				})
				return
			}
			http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
		case p == "/openapi/v3":
			http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
		default:
			t.Logf("UNHANDLED %s %s", r.Method, r.URL.String())
			http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
		}
	}))
}

func createTempChart(t *testing.T, version string) string {
	t.Helper()
	dir := t.TempDir()
	chartDir := filepath.Join(dir, "demo")
	if err := os.MkdirAll(filepath.Join(chartDir, "templates"), 0o755); err != nil {
		t.Fatal(err)
	}
	chartYAML := "apiVersion: v2\nname: demo\nversion: " + version + "\nappVersion: \"1.0.0\"\ndescription: Demo chart\n"
	if err := os.WriteFile(filepath.Join(chartDir, "Chart.yaml"), []byte(chartYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(chartDir, "values.yaml"), []byte("greeting: hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	cmTpl := `apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-cfg
  namespace: {{ .Release.Namespace }}
data:
  greeting: {{ .Values.greeting | quote }}
`
	if err := os.WriteFile(filepath.Join(chartDir, "templates", "configmap.yaml"), []byte(cmTpl), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(chartDir, "templates", "NOTES.txt"), []byte("Installed {{ .Release.Name }}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return chartDir
}

func TestRESTClientGetterInMemory(t *testing.T) {
	srv := startFakeHelmAPIServer(t)
	defer srv.Close()

	cfg := &rest.Config{
		Host: srv.URL,
		ContentConfig: rest.ContentConfig{
			ContentType: "application/json",
		},
	}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("NewForConfig: %v", err)
	}
	getter := newRESTClientGetter(cfg, cs, "apps")

	rc, err := getter.ToRESTConfig()
	if err != nil || rc.Host != srv.URL {
		t.Fatalf("ToRESTConfig failed: rc=%v err=%v", rc, err)
	}
	dc, err := getter.ToDiscoveryClient()
	if err != nil || dc == nil {
		t.Fatalf("ToDiscoveryClient failed: %v", err)
	}
	mapper, err := getter.ToRESTMapper()
	if err != nil || mapper == nil {
		t.Fatalf("ToRESTMapper failed: %v", err)
	}
	ns, _, err := getter.ToRawKubeConfigLoader().Namespace()
	if err != nil || ns != "apps" {
		t.Fatalf("ToRawKubeConfigLoader namespace=%q err=%v", ns, err)
	}
}

func TestHelmClientLifecycleInstallUpgradePreviewRollbackUninstall(t *testing.T) {
	srv := startFakeHelmAPIServer(t)
	defer srv.Close()

	cfg := &rest.Config{
		Host: srv.URL,
		ContentConfig: rest.ContentConfig{
			ContentType: "application/json",
		},
	}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("NewForConfig: %v", err)
	}
	client := NewClient(&fakeClusterProvider{restCfg: cfg, clientset: cs})
	client.driver = "secret"

	chartDir := createTempChart(t, "0.1.0")
	ctx := context.Background()

	// 1. InstallChart
	rel, err := client.InstallChart(ctx, types.HelmInstallRequest{
		ClusterID:   "cl-1",
		ReleaseName: "my-demo",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: hi\n",
	})
	if err != nil {
		t.Fatalf("InstallChart: %v", err)
	}
	if rel.Name != "my-demo" || rel.Revision != 1 || rel.Status != "deployed" {
		t.Fatalf("unexpected installed release: %+v", rel)
	}

	// 2. ListReleases
	list, err := client.ListReleases(ctx, "cl-1", "")
	if err != nil {
		t.Fatalf("ListReleases: %v", err)
	}
	if len(list) != 1 || list[0].Name != "my-demo" {
		t.Fatalf("unexpected ListReleases: %+v", list)
	}

	// 3. GetReleaseDetail
	detail, err := client.GetReleaseDetail(ctx, "cl-1", "default", "my-demo")
	if err != nil {
		t.Fatalf("GetReleaseDetail: %v", err)
	}
	if !strings.Contains(detail.Manifest, "greeting: \"hi\"") || !strings.Contains(detail.Notes, "Installed my-demo") {
		t.Fatalf("unexpected detail: manifest=%s notes=%s", detail.Manifest, detail.Notes)
	}
	if len(detail.History) != 1 {
		t.Fatalf("expected 1 history item, got %d", len(detail.History))
	}

	// 4. PreviewUpgradeDiff
	diff, err := client.PreviewUpgradeDiff(ctx, types.HelmUpgradeRequest{
		ClusterID:   "cl-1",
		ReleaseName: "my-demo",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: world\n",
	})
	if err != nil {
		t.Fatalf("PreviewUpgradeDiff: %v", err)
	}
	if !strings.Contains(diff, `-  greeting: "hi"`) || !strings.Contains(diff, `+  greeting: "world"`) {
		t.Fatalf("unexpected upgrade preview diff:\n%s", diff)
	}

	// 5. UpgradeRelease
	upgRel, err := client.UpgradeRelease(ctx, types.HelmUpgradeRequest{
		ClusterID:   "cl-1",
		ReleaseName: "my-demo",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: world\n",
	})
	if err != nil {
		t.Fatalf("UpgradeRelease: %v", err)
	}
	if upgRel.Revision != 2 || upgRel.Status != "deployed" {
		t.Fatalf("unexpected upgraded release: %+v", upgRel)
	}

	// 6. RollbackRelease to revision 1
	if err := client.RollbackRelease(ctx, types.HelmRollbackRequest{
		ClusterID:   "cl-1",
		ReleaseName: "my-demo",
		Namespace:   "default",
		Revision:    1,
	}); err != nil {
		t.Fatalf("RollbackRelease: %v", err)
	}
	afterRB, err := client.GetReleaseDetail(ctx, "cl-1", "default", "my-demo")
	if err != nil {
		t.Fatalf("GetReleaseDetail after rollback: %v", err)
	}
	if afterRB.Revision != 3 || len(afterRB.History) != 3 || !strings.Contains(afterRB.Manifest, `greeting: "hi"`) {
		t.Fatalf("unexpected state after rollback: rev=%d hist=%d manifest=%s", afterRB.Revision, len(afterRB.History), afterRB.Manifest)
	}

	// 7. UninstallRelease
	if _, err := client.UninstallRelease(ctx, "cl-1", "default", "my-demo"); err != nil {
		t.Fatalf("UninstallRelease: %v", err)
	}
	afterDel, err := client.ListReleases(ctx, "cl-1", "default")
	if err != nil {
		t.Fatalf("ListReleases after uninstall: %v", err)
	}
	if len(afterDel) != 0 {
		t.Fatalf("expected 0 releases after uninstall, got %d", len(afterDel))
	}
}

func TestHelmListChartsFromRepoCache(t *testing.T) {
	tmpDir := t.TempDir()
	repoCfg := filepath.Join(tmpDir, "repositories.yaml")
	cacheDir := filepath.Join(tmpDir, "cache")
	if err := os.MkdirAll(cacheDir, 0o755); err != nil {
		t.Fatal(err)
	}

	rf := repo.NewFile()
	rf.Add(&repo.Entry{Name: "bitnami", URL: "https://charts.bitnami.com/bitnami"})
	if err := rf.WriteFile(repoCfg, 0o644); err != nil {
		t.Fatal(err)
	}

	idx := repo.NewIndexFile()
	idx.Generated = time.Now().UTC()
	_ = idx.MustAdd(&chart.Metadata{
		Name:        "nginx",
		Version:     "15.1.0",
		AppVersion:  "1.25.3",
		Description: "NGINX Open Source web server",
		Keywords:    []string{"http", "web"},
	}, "nginx-15.1.0.tgz", "https://charts.bitnami.com/bitnami", "sha256:aaa")
	_ = idx.MustAdd(&chart.Metadata{
		Name:        "nginx",
		Version:     "15.0.0",
		AppVersion:  "1.25.2",
		Description: "NGINX Open Source web server",
	}, "nginx-15.0.0.tgz", "https://charts.bitnami.com/bitnami", "sha256:bbb")
	_ = idx.MustAdd(&chart.Metadata{
		Name:        "redis",
		Version:     "18.0.0",
		AppVersion:  "7.2.0",
		Description: "In-memory cache",
	}, "redis-18.0.0.tgz", "https://charts.bitnami.com/bitnami", "sha256:ccc")
	if err := idx.WriteFile(filepath.Join(cacheDir, "bitnami-index.yaml"), 0o644); err != nil {
		t.Fatal(err)
	}

	c := NewClient(nil)
	c.settings.RepositoryConfig = repoCfg
	c.settings.RepositoryCache = cacheDir

	all, err := c.ListCharts(context.Background(), "cl-1", "")
	if err != nil {
		t.Fatalf("ListCharts: %v", err)
	}
	if len(all) != 2 {
		t.Fatalf("expected 2 charts, got %d", len(all))
	}

	filtered, err := c.ListCharts(context.Background(), "cl-1", "nginx")
	if err != nil {
		t.Fatalf("ListCharts filtered: %v", err)
	}
	if len(filtered) != 1 || filtered[0].Name != "nginx" || len(filtered[0].Versions) != 2 || filtered[0].Version != "15.1.0" {
		t.Fatalf("unexpected filtered charts: %+v", filtered)
	}
}

func TestHelmDiffDetailRevisionDetailAndRepoCRUD(t *testing.T) {
	srv := startFakeHelmAPIServer(t)
	defer srv.Close()

	cfg := &rest.Config{
		Host: srv.URL,
		ContentConfig: rest.ContentConfig{
			ContentType: "application/json",
		},
	}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("NewForConfig: %v", err)
	}

	tmpDir := t.TempDir()
	client := NewClient(&fakeClusterProvider{restCfg: cfg, clientset: cs})
	client.driver = "secret"
	client.repoConfigPath = filepath.Join(tmpDir, "repositories.yaml")
	client.settings.RepositoryCache = filepath.Join(tmpDir, "cache")

	chartDir := createTempChart(t, "0.2.0")
	ctx := context.Background()

	// 1. Install rev 1 & upgrade to rev 2
	if _, err := client.InstallChart(ctx, types.HelmInstallRequest{
		ClusterID:   "cl-1",
		ReleaseName: "demo-rel",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: alpha\n",
	}); err != nil {
		t.Fatalf("InstallChart: %v", err)
	}
	if _, err := client.UpgradeRelease(ctx, types.HelmUpgradeRequest{
		ClusterID:   "cl-1",
		ReleaseName: "demo-rel",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: beta\n",
	}); err != nil {
		t.Fatalf("UpgradeRelease: %v", err)
	}

	// 2. PreviewUpgradeDiffDetail
	diffRes, err := client.PreviewUpgradeDiffDetail(ctx, types.HelmUpgradeRequest{
		ClusterID:   "cl-1",
		ReleaseName: "demo-rel",
		Namespace:   "default",
		Chart:       chartDir,
		ValuesYAML:  "greeting: gamma\n",
	})
	if err != nil {
		t.Fatalf("PreviewUpgradeDiffDetail: %v", err)
	}
	if !strings.Contains(diffRes.BeforeManifest, `greeting: "beta"`) ||
		!strings.Contains(diffRes.AfterManifest, `greeting: "gamma"`) ||
		!strings.Contains(diffRes.UnifiedDiff, `+  greeting: "gamma"`) {
		t.Fatalf("unexpected HelmDiffResult: %+v", diffRes)
	}

	// 3. GetRevisionDetail for rev 1
	rev1, err := client.GetRevisionDetail(ctx, "cl-1", "default", "demo-rel", 1)
	if err != nil {
		t.Fatalf("GetRevisionDetail(1): %v", err)
	}
	if rev1.Revision != 1 ||
		!strings.Contains(rev1.ValuesYAML, "greeting: alpha") ||
		!strings.Contains(rev1.Manifest, `greeting: "alpha"`) ||
		!strings.Contains(rev1.Notes, "Installed demo-rel") {
		t.Fatalf("unexpected rev1 detail: %+v", rev1)
	}

	// 4. Helm Repo CRUD backed by local httptest repo server (never touches host ~/.config/helm)
	idx := repo.NewIndexFile()
	idx.Generated = time.Now().UTC()
	_ = idx.MustAdd(&chart.Metadata{
		Name:        "podinfo",
		Version:     "6.5.0",
		AppVersion:  "6.5.0",
		Description: "Podinfo test chart",
	}, "podinfo-6.5.0.tgz", "http://127.0.0.1/charts", "sha256:123")
	idxPath := filepath.Join(tmpDir, "served-index.yaml")
	if err := idx.WriteFile(idxPath, 0o644); err != nil {
		t.Fatalf("write served index: %v", err)
	}
	idxBytes, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatal(err)
	}

	var indexHits int
	repoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/index.yaml" {
			indexHits++
			w.Header().Set("Content-Type", "application/x-yaml")
			_, _ = w.Write(idxBytes)
			return
		}
		http.NotFound(w, r)
	}))
	defer repoSrv.Close()

	emptyRepos, err := client.ListRepos()
	if err != nil || len(emptyRepos) != 0 {
		t.Fatalf("expected empty repo list, got %+v err=%v", emptyRepos, err)
	}

	added, err := client.AddRepo(ctx, types.HelmAddRepoRequest{
		Name: "local-test",
		URL:  repoSrv.URL,
	})
	if err != nil {
		t.Fatalf("AddRepo: %v", err)
	}
	if added.Name != "local-test" || added.URL != repoSrv.URL {
		t.Fatalf("unexpected added repo: %+v", added)
	}

	repos, err := client.ListRepos()
	if err != nil || len(repos) != 1 || repos[0].Name != "local-test" {
		t.Fatalf("unexpected ListRepos: %+v err=%v", repos, err)
	}

	updRes, err := client.UpdateRepos(ctx)
	if err != nil || !updRes.OK || len(updRes.Updated) != 1 || updRes.Updated[0] != "local-test" || indexHits < 2 {
		t.Fatalf("unexpected UpdateRepos: %+v hits=%d err=%v", updRes, indexHits, err)
	}

	if err := client.RemoveRepo("local-test"); err != nil {
		t.Fatalf("RemoveRepo: %v", err)
	}
	afterRemove, err := client.ListRepos()
	if err != nil || len(afterRemove) != 0 {
		t.Fatalf("expected 0 repos after RemoveRepo, got %+v err=%v", afterRemove, err)
	}
}

func TestHelmSecuritySecretDiffRedactionRepoGuardsAndNonBlockingIO(t *testing.T) {
	// 1. RedactManifestSecrets & PreviewUpgradeDiffDetail Secret redaction
	secretManifest := `---
# Source: chart/templates/secret.yaml
apiVersion: v1
kind: Secret
metadata:
  name: db-creds
  annotations:
    kubectl.kubernetes.io/last-applied-configuration: '{"data":{"pass":"c2VjcmV0"}}'
data:
  pass: c3VwZXItc2VjcmV0
stringData:
  apiKey: raw-api-key
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-cfg
data:
  mode: prod
`
	redacted := RedactManifestSecrets(secretManifest)
	if strings.Contains(redacted, "c3VwZXItc2VjcmV0") || strings.Contains(redacted, "raw-api-key") || strings.Contains(redacted, "c2VjcmV0") {
		t.Fatalf("RedactManifestSecrets leaked secret data:\n%s", redacted)
	}
	if !strings.Contains(redacted, "<REDACTED>") || !strings.Contains(redacted, "mode: prod") {
		t.Fatalf("unexpected redacted manifest output:\n%s", redacted)
	}

	// 2. Repo name traversal rejected, userinfo stripped, 0o600 written, non-blocking network I/O
	tmpDir := t.TempDir()
	client := NewClient(nil)
	client.repoConfigPath = filepath.Join(tmpDir, "repositories.yaml")
	client.settings.RepositoryCache = filepath.Join(tmpDir, "cache")

	for _, badName := range []string{"../evil", "a/b", ".hidden", "bad\\name", ""} {
		if _, err := client.AddRepo(context.Background(), types.HelmAddRepoRequest{Name: badName, URL: "https://charts.example.com"}); err == nil {
			t.Fatalf("expected AddRepo to reject invalid repo name %q", badName)
		}
		if badName != "" {
			if err := client.RemoveRepo(badName); err == nil {
				t.Fatalf("expected RemoveRepo to reject invalid repo name %q", badName)
			}
		}
	}

	idx := repo.NewIndexFile()
	idx.Generated = time.Now().UTC()
	idxPath := filepath.Join(tmpDir, "idx.yaml")
	if err := idx.WriteFile(idxPath, 0o644); err != nil {
		t.Fatal(err)
	}
	idxBytes, _ := os.ReadFile(idxPath)

	gate := make(chan struct{})
	var listBlocking atomic.Bool
	repoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow/index.yaml" {
			<-gate
		}
		w.Header().Set("Content-Type", "application/x-yaml")
		_, _ = w.Write(idxBytes)
	}))
	defer repoSrv.Close()

	// Add repo with userinfo -> stripped in return value and ListRepos
	uWithCreds := strings.Replace(repoSrv.URL, "http://", "http://alice:s3cr3t@", 1) + "/fast"
	added, err := client.AddRepo(context.Background(), types.HelmAddRepoRequest{
		Name: "fast-repo",
		URL:  uWithCreds,
	})
	if err != nil {
		t.Fatalf("AddRepo: %v", err)
	}
	if strings.Contains(added.URL, "alice") || strings.Contains(added.URL, "s3cr3t") {
		t.Fatalf("AddRepo leaked userinfo in returned URL: %q", added.URL)
	}
	repos, err := client.ListRepos()
	if err != nil || len(repos) != 1 || strings.Contains(repos[0].URL, "alice") {
		t.Fatalf("ListRepos leaked userinfo or wrong count: %+v err=%v", repos, err)
	}
	if runtime.GOOS != "windows" {
		info, statErr := os.Stat(client.repoConfigPath)
		if statErr != nil {
			t.Fatal(statErr)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("expected repositories.yaml mode 0600, got %o", info.Mode().Perm())
		}
	}

	// Non-blocking DownloadIndexFile: ListRepos completes immediately while slow AddRepo is waiting on network
	slowDone := make(chan error, 1)
	go func() {
		_, aErr := client.AddRepo(context.Background(), types.HelmAddRepoRequest{
			Name: "slow-repo",
			URL:  repoSrv.URL + "/slow",
		})
		slowDone <- aErr
	}()
	time.Sleep(30 * time.Millisecond)
	listDone := make(chan error, 1)
	go func() {
		_, lErr := client.ListRepos()
		listBlocking.Store(true)
		listDone <- lErr
	}()
	select {
	case lErr := <-listDone:
		if lErr != nil {
			t.Fatalf("concurrent ListRepos failed: %v", lErr)
		}
	case <-time.After(500 * time.Millisecond):
		close(gate)
		t.Fatalf("ListRepos stalled behind AddRepo network I/O")
	}
	close(gate)
	if aErr := <-slowDone; aErr != nil {
		t.Fatalf("slow AddRepo failed: %v", aErr)
	}

	// 3. ValidateUntrustedHelmUpgradeInput rejects LFI & SSRF inputs
	for _, bad := range []types.HelmUpgradeRequest{
		{Chart: "/etc/passwd"},
		{Chart: "../../secret-chart"},
		{Chart: "./local-chart"},
		{Chart: `C:\charts\app`},
		{Chart: "file:///tmp/chart"},
		{Chart: "bitnami/nginx", RepoURL: "http://127.0.0.1:8080/charts"},
		{Chart: "bitnami/nginx", RepoURL: "http://localhost:8080/charts"},
		{Chart: "bitnami/nginx", RepoURL: "http://169.254.169.254/latest/meta-data"},
		{Chart: "bitnami/nginx", RepoURL: "http://10.0.0.1/charts"},
		{Chart: "bitnami/nginx", RepoURL: "http://192.168.1.1/charts"},
		{Chart: "bitnami/nginx", RepoURL: "ftp://charts.example.com/charts"},
	} {
		if err := ValidateUntrustedHelmUpgradeInput(bad); err == nil {
			t.Fatalf("expected ValidateUntrustedHelmUpgradeInput to reject %+v", bad)
		}
	}
	if err := ValidateUntrustedHelmUpgradeInput(types.HelmUpgradeRequest{
		Chart:   "bitnami/nginx",
		RepoURL: "https://charts.bitnami.com/bitnami",
	}); err != nil {
		t.Fatalf("expected valid remote chart ref to pass, got %v", err)
	}
}
