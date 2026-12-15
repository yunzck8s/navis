// Package helm provides an embedded Helm v3 Go SDK client backed by
// rest.Config without invoking an external helm binary.
package helm

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chart/loader"
	"helm.sh/helm/v3/pkg/cli"
	"helm.sh/helm/v3/pkg/getter"
	"helm.sh/helm/v3/pkg/registry"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/repo"
	"helm.sh/helm/v3/pkg/storage"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
	sigsyaml "sigs.k8s.io/yaml"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const defaultHelmDriver = "secret"

var (
	validHelmRepoNameRe = regexp.MustCompile("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
	blockedCIDRs        = mustParseCIDRs([]string{
		"127.0.0.0/8",
		"10.0.0.0/8",
		"172.16.0.0/12",
		"192.168.0.0/16",
		"169.254.0.0/16",
		"0.0.0.0/8",
		"::1/128",
		"fc00::/7",
		"fe80::/10",
		"::/128",
	})
)

func mustParseCIDRs(cidrs []string) []*net.IPNet {
	out := make([]*net.IPNet, 0, len(cidrs))
	for _, s := range cidrs {
		_, ipNet, err := net.ParseCIDR(s)
		if err == nil && ipNet != nil {
			out = append(out, ipNet)
		}
	}
	return out
}

func validateHelmRepoName(name string) error {
	if !validHelmRepoNameRe.MatchString(name) {
		return fmt.Errorf("invalid helm repo name %q: must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$", name)
	}
	return nil
}

// StripURLUserinfo strips user:pass@ credentials from a URL string.
func StripURLUserinfo(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return raw
	}
	if u.User != nil {
		u.User = nil
		return u.String()
	}
	return raw
}

func sanitizeURLError(err error, rawURL, safeURL string) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if rawURL != "" && safeURL != "" && rawURL != safeURL {
		msg = strings.ReplaceAll(msg, rawURL, safeURL)
	}
	if u, pErr := url.Parse(rawURL); pErr == nil && u.User != nil {
		if pw, hasPW := u.User.Password(); hasPW && pw != "" {
			msg = strings.ReplaceAll(msg, pw, "<REDACTED>")
		}
	}
	return errors.New(msg)
}

// ValidateUntrustedHelmUpgradeInput rejects local filesystem paths in Chart and
// loopback/private/link-local or non-http/https/oci RepoURLs from untrusted callers (e.g. MCP).
func ValidateUntrustedHelmUpgradeInput(req types.HelmUpgradeRequest) error {
	chartRef := strings.TrimSpace(req.Chart)
	if chartRef == "" {
		return errors.New("invalid helm chart: chart is required")
	}
	lowChart := strings.ToLower(chartRef)
	if filepath.IsAbs(chartRef) ||
		strings.HasPrefix(chartRef, "/") ||
		filepath.VolumeName(chartRef) != "" ||
		strings.HasPrefix(chartRef, "./") ||
		strings.HasPrefix(chartRef, ".\\") ||
		strings.Contains(chartRef, "..") ||
		strings.Contains(chartRef, "\\") ||
		strings.HasPrefix(lowChart, "file://") {
		return fmt.Errorf("invalid helm chart %q: local filesystem paths are not allowed", chartRef)
	}
	if strings.HasPrefix(lowChart, "http://") || strings.HasPrefix(lowChart, "https://") || strings.HasPrefix(lowChart, "oci://") {
		if err := validateRemoteHelmURL(chartRef); err != nil {
			return fmt.Errorf("invalid helm chart %q: %w", StripURLUserinfo(chartRef), err)
		}
	}
	if repoURL := strings.TrimSpace(req.RepoURL); repoURL != "" {
		if err := validateRemoteHelmURL(repoURL); err != nil {
			return fmt.Errorf("invalid helm repoUrl %q: %w", StripURLUserinfo(repoURL), err)
		}
	}
	return nil
}

func validateRemoteHelmURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return err
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" && scheme != "oci" {
		return fmt.Errorf("unsupported scheme %q (expected http, https, or oci)", u.Scheme)
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return errors.New("missing host")
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || host == "metadata.google.internal" {
		return fmt.Errorf("disallowed host %q", host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return fmt.Errorf("disallowed private or loopback IP %q", host)
		}
		for _, cidr := range blockedCIDRs {
			if cidr.Contains(ip) {
				return fmt.Errorf("disallowed IP range %q", host)
			}
		}
	}
	return nil
}

// restClientGetter implements action.RESTClientGetter (and genericclioptions.RESTClientGetter)
// solely from an in-memory *rest.Config without touching kubeconfig files on disk.
type restClientGetter struct {
	restConfig *rest.Config
	discovery  discovery.DiscoveryInterface
	namespace  string
}

var _ action.RESTClientGetter = (*restClientGetter)(nil)

func newRESTClientGetter(restConfig *rest.Config, clientset kubernetes.Interface, namespace string) *restClientGetter {
	var disc discovery.DiscoveryInterface
	if clientset != nil {
		disc = clientset.Discovery()
	}
	if strings.TrimSpace(namespace) == "" {
		namespace = "default"
	}
	return &restClientGetter{
		restConfig: restConfig,
		discovery:  disc,
		namespace:  namespace,
	}
}

func (g *restClientGetter) ToRESTConfig() (*rest.Config, error) {
	if g.restConfig == nil {
		return nil, errors.New("rest config is nil")
	}
	return rest.CopyConfig(g.restConfig), nil
}

func (g *restClientGetter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	if g.discovery != nil {
		return memory.NewMemCacheClient(g.discovery), nil
	}
	cfg, err := g.ToRESTConfig()
	if err != nil {
		return nil, err
	}
	dc, err := discovery.NewDiscoveryClientForConfig(cfg)
	if err != nil {
		return nil, err
	}
	return memory.NewMemCacheClient(dc), nil
}

func (g *restClientGetter) ToRESTMapper() (meta.RESTMapper, error) {
	dc, err := g.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}
	return restmapper.NewDeferredDiscoveryRESTMapper(dc), nil
}

func (g *restClientGetter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	cfg := clientcmdapi.NewConfig()
	cfg.Clusters["navis"] = &clientcmdapi.Cluster{
		Server:                g.restConfig.Host,
		InsecureSkipTLSVerify: g.restConfig.Insecure,
	}
	cfg.Contexts["navis"] = &clientcmdapi.Context{
		Cluster:   "navis",
		Namespace: g.namespace,
	}
	cfg.CurrentContext = "navis"
	return clientcmd.NewDefaultClientConfig(*cfg, &clientcmd.ConfigOverrides{})
}

// Client wraps the embedded Helm v3 Go SDK for Navis multi-cluster operations.
type Client struct {
	clients  types.ClusterClientProvider
	driver   string
	settings *cli.EnvSettings

	// Protects reads/writes to repositories.yaml and chart index cache files.
	repoMu         sync.RWMutex
	repoConfigPath string

	// Optional shared storage override (primarily for deterministic unit testing).
	storageOverride *storage.Storage
}

// NewClient creates an embedded Helm v3 Client backed by ClusterClientProvider.
func NewClient(clients types.ClusterClientProvider) *Client {
	driver := strings.TrimSpace(os.Getenv("HELM_DRIVER"))
	if driver == "" {
		driver = defaultHelmDriver
	}
	settings := cli.New()
	return &Client{
		clients:        clients,
		driver:         driver,
		settings:       settings,
		repoConfigPath: settings.RepositoryConfig,
	}
}

func (c *Client) effectiveRepoConfigPath() string {
	if c.settings != nil && c.settings.RepositoryConfig != "" && c.repoConfigPath == cli.New().RepositoryConfig {
		// Honor direct tests that override c.settings.RepositoryConfig without setting repoConfigPath.
		return c.settings.RepositoryConfig
	}
	if strings.TrimSpace(c.repoConfigPath) != "" {
		return c.repoConfigPath
	}
	if c.settings != nil && strings.TrimSpace(c.settings.RepositoryConfig) != "" {
		return c.settings.RepositoryConfig
	}
	return cli.New().RepositoryConfig
}

func (c *Client) effectiveRepoCachePath() string {
	if c.settings != nil && strings.TrimSpace(c.settings.RepositoryCache) != "" {
		return c.settings.RepositoryCache
	}
	return cli.New().RepositoryCache
}

// ListReleases lists deployed/failed/pending Helm releases in a cluster
// (or all namespaces when namespace is empty).
func (c *Client) ListReleases(ctx context.Context, clusterID, namespace string) ([]types.HelmRelease, error) {
	cfg, release, err := c.actionConfig(ctx, clusterID, namespace)
	if err != nil {
		return nil, err
	}
	defer release()

	listAction := action.NewList(cfg)
	listAction.All = true
	listAction.AllNamespaces = strings.TrimSpace(namespace) == ""
	listAction.SetStateMask()

	rels, err := listAction.Run()
	if err != nil {
		return nil, fmt.Errorf("helm list releases: %w", err)
	}

	out := make([]types.HelmRelease, 0, len(rels))
	for _, r := range rels {
		out = append(out, toHelmRelease(clusterID, r))
	}
	return out, nil
}

// GetReleaseDetail retrieves values, manifest, notes, and revision history for a release.
func (c *Client) GetReleaseDetail(ctx context.Context, clusterID, namespace, name string) (types.HelmReleaseDetail, error) {
	if strings.TrimSpace(name) == "" {
		return types.HelmReleaseDetail{}, errors.New("release name is required")
	}
	cfg, releaseFn, err := c.actionConfig(ctx, clusterID, namespace)
	if err != nil {
		return types.HelmReleaseDetail{}, err
	}
	defer releaseFn()

	rel, err := action.NewGet(cfg).Run(name)
	if err != nil {
		return types.HelmReleaseDetail{}, fmt.Errorf("helm get release %s/%s: %w", namespace, name, err)
	}

	histRels, err := action.NewHistory(cfg).Run(name)
	if err != nil {
		histRels = []*release.Release{rel}
	}
	sort.Slice(histRels, func(i, j int) bool {
		return histRels[i].Version > histRels[j].Version
	})

	history := make([]types.HelmRevision, 0, len(histRels))
	for _, hr := range histRels {
		history = append(history, toHelmRevision(hr))
	}

	vals := rel.Config
	if vals == nil {
		vals = map[string]any{}
	}
	valsYAMLBytes, _ := sigsyaml.Marshal(vals)

	notes := ""
	if rel.Info != nil {
		notes = rel.Info.Notes
	}

	return types.HelmReleaseDetail{
		HelmRelease: toHelmRelease(clusterID, rel),
		Values:      vals,
		ValuesYAML:  strings.TrimSpace(string(valsYAMLBytes)),
		Manifest:    rel.Manifest,
		Notes:       notes,
		History:     history,
	}, nil
}

// InstallChart installs a Helm chart into the target cluster and namespace.
func (c *Client) InstallChart(ctx context.Context, req types.HelmInstallRequest) (types.HelmRelease, error) {
	if strings.TrimSpace(req.ReleaseName) == "" || strings.TrimSpace(req.Namespace) == "" || strings.TrimSpace(req.Chart) == "" {
		return types.HelmRelease{}, errors.New("releaseName, namespace, and chart are required")
	}
	vals, err := parseValuesYAML(req.ValuesYAML)
	if err != nil {
		return types.HelmRelease{}, err
	}

	cfg, releaseFn, err := c.actionConfig(ctx, req.ClusterID, req.Namespace)
	if err != nil {
		return types.HelmRelease{}, err
	}
	defer releaseFn()

	inst := action.NewInstall(cfg)
	inst.ReleaseName = req.ReleaseName
	inst.Namespace = req.Namespace
	inst.CreateNamespace = req.CreateNamespace
	inst.Wait = req.Wait
	inst.Timeout = 5 * time.Minute
	inst.ChartPathOptions.Version = req.Version
	inst.ChartPathOptions.RepoURL = req.RepoURL
	if cfg.RegistryClient != nil {
		inst.SetRegistryClient(cfg.RegistryClient)
	}

	chrt, err := c.loadChart(req.Chart, &inst.ChartPathOptions)
	if err != nil {
		return types.HelmRelease{}, err
	}

	rel, err := inst.RunWithContext(ctx, chrt, vals)
	if err != nil {
		return types.HelmRelease{}, fmt.Errorf("helm install %s: %w", req.ReleaseName, err)
	}
	return toHelmRelease(req.ClusterID, rel), nil
}

// UpgradeRelease upgrades an existing Helm release.
func (c *Client) UpgradeRelease(ctx context.Context, req types.HelmUpgradeRequest) (types.HelmRelease, error) {
	if strings.TrimSpace(req.ReleaseName) == "" || strings.TrimSpace(req.Namespace) == "" || strings.TrimSpace(req.Chart) == "" {
		return types.HelmRelease{}, errors.New("releaseName, namespace, and chart are required")
	}
	vals, err := parseValuesYAML(req.ValuesYAML)
	if err != nil {
		return types.HelmRelease{}, err
	}

	cfg, releaseFn, err := c.actionConfig(ctx, req.ClusterID, req.Namespace)
	if err != nil {
		return types.HelmRelease{}, err
	}
	defer releaseFn()

	upg := action.NewUpgrade(cfg)
	upg.Namespace = req.Namespace
	upg.ReuseValues = req.ReuseValues
	upg.Wait = req.Wait
	upg.Timeout = 5 * time.Minute
	upg.ChartPathOptions.Version = req.Version
	upg.ChartPathOptions.RepoURL = req.RepoURL
	if cfg.RegistryClient != nil {
		upg.SetRegistryClient(cfg.RegistryClient)
	}

	chrt, err := c.loadChart(req.Chart, &upg.ChartPathOptions)
	if err != nil {
		return types.HelmRelease{}, err
	}

	rel, err := upg.RunWithContext(ctx, req.ReleaseName, chrt, vals)
	if err != nil {
		return types.HelmRelease{}, fmt.Errorf("helm upgrade %s: %w", req.ReleaseName, err)
	}
	return toHelmRelease(req.ClusterID, rel), nil
}

// PreviewUpgradeDiff renders a dry-run upgrade manifest and returns a unified
// diff against the currently deployed release manifest (for HITL approval cards).
func (c *Client) PreviewUpgradeDiff(ctx context.Context, req types.HelmUpgradeRequest) (string, error) {
	before, after, label, err := c.previewUpgradeManifests(ctx, req)
	if err != nil {
		return "", err
	}
	return actions.GenerateUnifiedDiff(before, after, label), nil
}

// PreviewUpgradeDiffDetail renders a dry-run upgrade manifest and returns both
// before/after manifests and a unified diff against the live release.
func (c *Client) PreviewUpgradeDiffDetail(ctx context.Context, req types.HelmUpgradeRequest) (types.HelmDiffResult, error) {
	before, after, label, err := c.previewUpgradeManifests(ctx, req)
	if err != nil {
		return types.HelmDiffResult{}, err
	}
	return types.HelmDiffResult{
		BeforeManifest: before,
		AfterManifest:  after,
		UnifiedDiff:    actions.GenerateUnifiedDiff(before, after, label),
	}, nil
}

func (c *Client) previewUpgradeManifests(ctx context.Context, req types.HelmUpgradeRequest) (string, string, string, error) {
	if strings.TrimSpace(req.ReleaseName) == "" || strings.TrimSpace(req.Namespace) == "" || strings.TrimSpace(req.Chart) == "" {
		return "", "", "", errors.New("releaseName, namespace, and chart are required")
	}
	vals, err := parseValuesYAML(req.ValuesYAML)
	if err != nil {
		return "", "", "", err
	}

	cfg, releaseFn, err := c.actionConfig(ctx, req.ClusterID, req.Namespace)
	if err != nil {
		return "", "", "", err
	}
	defer releaseFn()

	var currentManifest string
	if curRel, getErr := action.NewGet(cfg).Run(req.ReleaseName); getErr == nil && curRel != nil {
		currentManifest = curRel.Manifest
	}

	upg := action.NewUpgrade(cfg)
	upg.Namespace = req.Namespace
	upg.ReuseValues = req.ReuseValues
	upg.DryRun = true
	upg.DryRunOption = "client"
	upg.ChartPathOptions.Version = req.Version
	upg.ChartPathOptions.RepoURL = req.RepoURL
	if cfg.RegistryClient != nil {
		upg.SetRegistryClient(cfg.RegistryClient)
	}

	chrt, err := c.loadChart(req.Chart, &upg.ChartPathOptions)
	if err != nil {
		return "", "", "", err
	}

	dryRel, err := upg.RunWithContext(ctx, req.ReleaseName, chrt, vals)
	if err != nil {
		return "", "", "", fmt.Errorf("helm upgrade dry-run %s: %w", req.ReleaseName, err)
	}

	label := req.Namespace + "/" + req.ReleaseName
	return RedactManifestSecrets(currentManifest), RedactManifestSecrets(dryRel.Manifest), label, nil
}

// RedactManifestSecrets masks .data and .stringData values and strips sensitive
// annotations on any kind: Secret YAML documents inside a multi-doc Helm manifest.
func RedactManifestSecrets(manifest string) string {
	if strings.TrimSpace(manifest) == "" {
		return manifest
	}
	lines := strings.Split(strings.ReplaceAll(manifest, "\r\n", "\n"), "\n")
	var docs []string
	var cur []string
	leadingSep := false
	seenContent := false
	for _, line := range lines {
		if strings.TrimSpace(line) == "---" {
			if !seenContent && len(cur) == 0 {
				leadingSep = true
				continue
			}
			docs = append(docs, strings.Join(cur, "\n"))
			cur = nil
			seenContent = true
			continue
		}
		if strings.TrimSpace(line) != "" {
			seenContent = true
		}
		cur = append(cur, line)
	}
	if len(cur) > 0 {
		docs = append(docs, strings.Join(cur, "\n"))
	}

	changed := false
	for i, docStr := range docs {
		if strings.TrimSpace(docStr) == "" {
			continue
		}
		var obj map[string]any
		if err := sigsyaml.Unmarshal([]byte(docStr), &obj); err != nil || obj == nil {
			continue
		}
		kind, _ := obj["kind"].(string)
		if !strings.EqualFold(kind, "Secret") {
			continue
		}
		changed = true
		if dataMap, ok := obj["data"].(map[string]any); ok {
			for k := range dataMap {
				dataMap[k] = "<REDACTED>"
			}
		}
		if strMap, ok := obj["stringData"].(map[string]any); ok {
			for k := range strMap {
				strMap[k] = "<REDACTED>"
			}
		}
		if metaMap, ok := obj["metadata"].(map[string]any); ok {
			if annMap, ok := metaMap["annotations"].(map[string]any); ok {
				for k := range annMap {
					low := strings.ToLower(k)
					if k == "kubectl.kubernetes.io/last-applied-configuration" ||
						strings.Contains(low, "last-applied") ||
						strings.Contains(low, "token-secret") {
						delete(annMap, k)
					}
				}
			}
		}
		if marshaled, mErr := sigsyaml.Marshal(obj); mErr == nil {
			docs[i] = strings.TrimRight(string(marshaled), "\n")
		}
	}
	if !changed {
		return manifest
	}
	joined := strings.Join(docs, "\n---\n")
	if leadingSep {
		return "---\n" + joined
	}
	return joined
}

// GetRevisionDetail retrieves values, manifest, notes, and metadata for one specific revision.
func (c *Client) GetRevisionDetail(ctx context.Context, clusterID, namespace, name string, revision int) (types.HelmRevisionDetail, error) {
	if strings.TrimSpace(name) == "" {
		return types.HelmRevisionDetail{}, errors.New("release name is required")
	}
	if revision <= 0 {
		return types.HelmRevisionDetail{}, errors.New("revision must be >= 1")
	}
	cfg, releaseFn, err := c.actionConfig(ctx, clusterID, namespace)
	if err != nil {
		return types.HelmRevisionDetail{}, err
	}
	defer releaseFn()

	getAction := action.NewGet(cfg)
	getAction.Version = revision
	rel, err := getAction.Run(name)
	if err != nil {
		return types.HelmRevisionDetail{}, fmt.Errorf("helm get release %s/%s rev %d: %w", namespace, name, revision, err)
	}

	vals := rel.Config
	if vals == nil {
		vals = map[string]any{}
	}
	valsYAMLBytes, _ := sigsyaml.Marshal(vals)

	det := types.HelmRevisionDetail{
		Revision:   rel.Version,
		ValuesYAML: strings.TrimSpace(string(valsYAMLBytes)),
		Manifest:   rel.Manifest,
	}
	if rel.Info != nil {
		det.Status = rel.Info.Status.String()
		det.Description = rel.Info.Description
		det.Notes = rel.Info.Notes
		if !rel.Info.LastDeployed.IsZero() {
			det.Updated = rel.Info.LastDeployed.Time.UTC().Format(time.RFC3339)
		}
	}
	if rel.Chart != nil && rel.Chart.Metadata != nil {
		det.Chart = rel.Chart.Metadata.Name
		if rel.Chart.Metadata.Version != "" {
			det.Chart = rel.Chart.Metadata.Name + "-" + rel.Chart.Metadata.Version
		}
		det.AppVersion = rel.Chart.Metadata.AppVersion
	}
	return det, nil
}

// RollbackRelease rolls back a Helm release to the requested revision number.
func (c *Client) RollbackRelease(ctx context.Context, req types.HelmRollbackRequest) error {
	if strings.TrimSpace(req.ReleaseName) == "" || strings.TrimSpace(req.Namespace) == "" {
		return errors.New("releaseName and namespace are required")
	}
	cfg, releaseFn, err := c.actionConfig(ctx, req.ClusterID, req.Namespace)
	if err != nil {
		return err
	}
	defer releaseFn()

	rb := action.NewRollback(cfg)
	rb.Version = req.Revision
	rb.Wait = req.Wait
	rb.Timeout = 5 * time.Minute

	if err := rb.Run(req.ReleaseName); err != nil {
		return fmt.Errorf("helm rollback %s to %d: %w", req.ReleaseName, req.Revision, err)
	}
	return nil
}

// UninstallRelease uninstalls a Helm release from the cluster and returns any status info.
func (c *Client) UninstallRelease(ctx context.Context, clusterID, namespace, name string) (string, error) {
	if strings.TrimSpace(namespace) == "" || strings.TrimSpace(name) == "" {
		return "", errors.New("namespace and release name are required")
	}
	cfg, releaseFn, err := c.actionConfig(ctx, clusterID, namespace)
	if err != nil {
		return "", err
	}
	defer releaseFn()

	un := action.NewUninstall(cfg)
	un.Timeout = 5 * time.Minute
	resp, err := un.Run(name)
	if err != nil {
		return "", fmt.Errorf("helm uninstall %s/%s: %w", namespace, name, err)
	}
	if resp != nil {
		return resp.Info, nil
	}
	return "", nil
}

func loadRepoFileOrNew(repoFilePath string) (*repo.File, bool, error) {
	if _, err := os.Stat(repoFilePath); err != nil {
		if os.IsNotExist(err) {
			return repo.NewFile(), false, nil
		}
		return nil, false, fmt.Errorf("stat helm repositories config: %w", err)
	}
	rf, err := repo.LoadFile(repoFilePath)
	if err != nil {
		return nil, false, fmt.Errorf("load helm repositories config: %w", err)
	}
	return rf, true, nil
}

func writeRepoFileAtomic(repoFilePath string, rf *repo.File) error {
	data, err := sigsyaml.Marshal(rf)
	if err != nil {
		return err
	}
	dir := filepath.Dir(repoFilePath)
	tmp, err := os.CreateTemp(dir, ".repositories-*.yaml.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, repoFilePath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// ListRepos lists locally configured Helm chart repositories.
func (c *Client) ListRepos() ([]types.HelmRepo, error) {
	c.repoMu.RLock()
	defer c.repoMu.RUnlock()

	repoFilePath := c.effectiveRepoConfigPath()
	if repoFilePath == "" {
		return []types.HelmRepo{}, nil
	}
	rf, exists, err := loadRepoFileOrNew(repoFilePath)
	if err != nil {
		return nil, err
	}
	if !exists {
		return []types.HelmRepo{}, nil
	}

	out := make([]types.HelmRepo, 0, len(rf.Repositories))
	for _, entry := range rf.Repositories {
		out = append(out, types.HelmRepo{
			Name: entry.Name,
			URL:  StripURLUserinfo(entry.URL),
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// AddRepo adds or updates a Helm chart repository and downloads its chart index.
func (c *Client) AddRepo(ctx context.Context, req types.HelmAddRepoRequest) (types.HelmRepo, error) {
	if err := ctx.Err(); err != nil {
		return types.HelmRepo{}, err
	}
	name := strings.TrimSpace(req.Name)
	rawURL := strings.TrimSpace(req.URL)
	if name == "" || rawURL == "" {
		return types.HelmRepo{}, errors.New("name and url are required")
	}
	if err := validateHelmRepoName(name); err != nil {
		return types.HelmRepo{}, err
	}
	safeURL := StripURLUserinfo(rawURL)
	parsedURL, err := url.Parse(rawURL)
	if err != nil || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") || parsedURL.Host == "" {
		return types.HelmRepo{}, fmt.Errorf("invalid helm repo url %q: must be http or https", safeURL)
	}

	c.repoMu.RLock()
	repoFilePath := c.effectiveRepoConfigPath()
	cachePath := c.effectiveRepoCachePath()
	c.repoMu.RUnlock()
	if repoFilePath == "" {
		return types.HelmRepo{}, errors.New("helm repository config path is not configured")
	}
	if err := os.MkdirAll(filepath.Dir(repoFilePath), 0o755); err != nil {
		return types.HelmRepo{}, fmt.Errorf("create helm repo config dir: %w", err)
	}
	if cachePath != "" {
		if err := os.MkdirAll(cachePath, 0o755); err != nil {
			return types.HelmRepo{}, fmt.Errorf("create helm repo cache dir: %w", err)
		}
	}

	entry := &repo.Entry{
		Name:                  name,
		URL:                   rawURL,
		Username:              req.Username,
		Password:              req.Password,
		InsecureSkipTLSverify: req.InsecureSkipTLS,
	}

	chartRepo, err := repo.NewChartRepository(entry, getter.All(c.settings, getter.WithTimeout(15*time.Second)))
	if err != nil {
		return types.HelmRepo{}, fmt.Errorf("init helm chart repository %q: %w", name, sanitizeURLError(err, rawURL, safeURL))
	}
	if cachePath != "" {
		chartRepo.CachePath = cachePath
	}

	// Run network I/O outside c.repoMu so concurrent reads/listings do not stall.
	dlDone := make(chan error, 1)
	go func() {
		_, dlErr := chartRepo.DownloadIndexFile()
		dlDone <- dlErr
	}()
	select {
	case <-ctx.Done():
		return types.HelmRepo{}, ctx.Err()
	case dlErr := <-dlDone:
		if dlErr != nil {
			return types.HelmRepo{}, fmt.Errorf("download helm repo index %q: %w", safeURL, sanitizeURLError(dlErr, rawURL, safeURL))
		}
	}

	c.repoMu.Lock()
	defer c.repoMu.Unlock()
	rf, _, err := loadRepoFileOrNew(repoFilePath)
	if err != nil {
		return types.HelmRepo{}, err
	}
	rf.Update(entry)
	if err := writeRepoFileAtomic(repoFilePath, rf); err != nil {
		return types.HelmRepo{}, fmt.Errorf("write helm repositories config: %w", err)
	}

	return types.HelmRepo{Name: name, URL: safeURL}, nil
}

// RemoveRepo removes a configured Helm chart repository and its cached index.
func (c *Client) RemoveRepo(name string) error {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return errors.New("repo name is required")
	}
	if err := validateHelmRepoName(trimmed); err != nil {
		return err
	}

	c.repoMu.Lock()
	defer c.repoMu.Unlock()

	repoFilePath := c.effectiveRepoConfigPath()
	if repoFilePath == "" {
		return fmt.Errorf("helm repo %q not found", trimmed)
	}
	rf, exists, err := loadRepoFileOrNew(repoFilePath)
	if err != nil {
		return err
	}
	if !exists || !rf.Remove(trimmed) {
		return fmt.Errorf("helm repo %q not found", trimmed)
	}
	if err := writeRepoFileAtomic(repoFilePath, rf); err != nil {
		return fmt.Errorf("write helm repositories config: %w", err)
	}

	if cachePath := c.effectiveRepoCachePath(); cachePath != "" {
		_ = os.Remove(filepath.Join(cachePath, trimmed+"-index.yaml"))
		_ = os.Remove(filepath.Join(cachePath, trimmed+"-charts.txt"))
	}
	return nil
}

// UpdateRepos refreshes the local chart index cache for all configured repositories.
func (c *Client) UpdateRepos(ctx context.Context) (types.HelmRepoUpdateResult, error) {
	if err := ctx.Err(); err != nil {
		return types.HelmRepoUpdateResult{}, err
	}

	c.repoMu.RLock()
	repoFilePath := c.effectiveRepoConfigPath()
	cachePath := c.effectiveRepoCachePath()
	if repoFilePath == "" {
		c.repoMu.RUnlock()
		return types.HelmRepoUpdateResult{OK: true, Updated: []string{}}, nil
	}
	rf, exists, err := loadRepoFileOrNew(repoFilePath)
	c.repoMu.RUnlock()
	if err != nil {
		return types.HelmRepoUpdateResult{}, err
	}
	if !exists {
		return types.HelmRepoUpdateResult{OK: true, Updated: []string{}}, nil
	}
	if cachePath != "" {
		_ = os.MkdirAll(cachePath, 0o755)
	}

	updated := make([]string, 0, len(rf.Repositories))
	var repoErrors map[string]string
	getters := getter.All(c.settings, getter.WithTimeout(15*time.Second))

	for _, entry := range rf.Repositories {
		if err := ctx.Err(); err != nil {
			return types.HelmRepoUpdateResult{}, err
		}
		if err := validateHelmRepoName(entry.Name); err != nil {
			if repoErrors == nil {
				repoErrors = make(map[string]string)
			}
			repoErrors[entry.Name] = err.Error()
			continue
		}
		safeURL := StripURLUserinfo(entry.URL)
		chartRepo, err := repo.NewChartRepository(entry, getters)
		if err != nil {
			if repoErrors == nil {
				repoErrors = make(map[string]string)
			}
			repoErrors[entry.Name] = sanitizeURLError(err, entry.URL, safeURL).Error()
			continue
		}
		if cachePath != "" {
			chartRepo.CachePath = cachePath
		}
		dlDone := make(chan error, 1)
		go func() {
			_, dlErr := chartRepo.DownloadIndexFile()
			dlDone <- dlErr
		}()
		select {
		case <-ctx.Done():
			return types.HelmRepoUpdateResult{}, ctx.Err()
		case dlErr := <-dlDone:
			if dlErr != nil {
				if repoErrors == nil {
					repoErrors = make(map[string]string)
				}
				repoErrors[entry.Name] = sanitizeURLError(dlErr, entry.URL, safeURL).Error()
				continue
			}
		}
		updated = append(updated, entry.Name)
	}

	return types.HelmRepoUpdateResult{
		OK:      len(repoErrors) == 0,
		Updated: updated,
		Errors:  repoErrors,
	}, nil
}

// ListCharts lists available charts from locally configured Helm repositories.
func (c *Client) ListCharts(_ context.Context, _ string, query string) ([]types.HelmChart, error) {
	c.repoMu.RLock()
	defer c.repoMu.RUnlock()

	repoFilePath := c.effectiveRepoConfigPath()
	cachePath := c.effectiveRepoCachePath()
	if repoFilePath == "" {
		return []types.HelmChart{}, nil
	}
	rf, exists, err := loadRepoFileOrNew(repoFilePath)
	if err != nil {
		return nil, err
	}
	if !exists {
		return []types.HelmChart{}, nil
	}

	needle := strings.ToLower(strings.TrimSpace(query))
	var charts []types.HelmChart

	for _, entry := range rf.Repositories {
		if err := validateHelmRepoName(entry.Name); err != nil {
			continue
		}
		idxPath := filepath.Join(cachePath, entry.Name+"-index.yaml")
		idx, err := repo.LoadIndexFile(idxPath)
		if err != nil {
			continue
		}
		idx.SortEntries()

		for chartName, versions := range idx.Entries {
			if len(versions) == 0 {
				continue
			}
			latest := versions[0]
			if needle != "" && !chartMatchesQuery(chartName, entry.Name, latest, needle) {
				continue
			}

			verList := make([]string, 0, len(versions))
			for _, v := range versions {
				verList = append(verList, v.Version)
			}
			keywords := append([]string(nil), latest.Keywords...)
			if keywords == nil {
				keywords = []string{}
			}
			charts = append(charts, types.HelmChart{
				Name:        chartName,
				Repo:        entry.Name,
				Version:     latest.Version,
				AppVersion:  latest.AppVersion,
				Description: latest.Description,
				Icon:        latest.Icon,
				Home:        latest.Home,
				Keywords:    keywords,
				Versions:    verList,
			})
		}
	}

	sort.Slice(charts, func(i, j int) bool {
		if charts[i].Repo != charts[j].Repo {
			return charts[i].Repo < charts[j].Repo
		}
		return charts[i].Name < charts[j].Name
	})
	return charts, nil
}

func (c *Client) actionConfig(ctx context.Context, clusterID, namespace string) (*action.Configuration, func(), error) {
	if c.clients == nil {
		return nil, nil, errors.New("cluster client provider is nil")
	}
	if strings.TrimSpace(clusterID) == "" {
		return nil, nil, errors.New("clusterId is required")
	}

	release := c.clients.MarkClusterUsed(clusterID)
	restCfg, clientset, _, err := c.clients.GetClusterConfig(ctx, clusterID)
	if err != nil {
		release()
		return nil, nil, fmt.Errorf("get cluster client: %w", err)
	}

	ns := strings.TrimSpace(namespace)
	getterNS := ns
	if getterNS == "" {
		getterNS = "default"
	}

	getter := newRESTClientGetter(restCfg, clientset, getterNS)
	cfg := new(action.Configuration)
	if err := cfg.Init(getter, ns, c.driver, func(string, ...any) {}); err != nil {
		release()
		return nil, nil, fmt.Errorf("init helm action config: %w", err)
	}
	if c.storageOverride != nil {
		cfg.Releases = c.storageOverride
	}
	if regClient, regErr := registry.NewClient(); regErr == nil {
		cfg.RegistryClient = regClient
	}
	return cfg, release, nil
}

func (c *Client) loadChart(chartRef string, pathOpts *action.ChartPathOptions) (*chart.Chart, error) {
	c.repoMu.RLock()
	defer c.repoMu.RUnlock()

	chartPath, err := pathOpts.LocateChart(chartRef, c.settings)
	if err != nil {
		return nil, fmt.Errorf("locate chart %q: %w", chartRef, err)
	}
	chrt, err := loader.Load(chartPath)
	if err != nil {
		return nil, fmt.Errorf("load chart %q: %w", chartPath, err)
	}
	return chrt, nil
}

func parseValuesYAML(raw string) (map[string]any, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return map[string]any{}, nil
	}
	var vals map[string]any
	if err := sigsyaml.Unmarshal([]byte(trimmed), &vals); err != nil {
		return nil, fmt.Errorf("parse valuesYaml: %w", err)
	}
	if vals == nil {
		vals = map[string]any{}
	}
	return vals, nil
}

func toHelmRelease(clusterID string, rel *release.Release) types.HelmRelease {
	if rel == nil {
		return types.HelmRelease{ClusterID: clusterID}
	}
	out := types.HelmRelease{
		Name:      rel.Name,
		Namespace: rel.Namespace,
		ClusterID: clusterID,
		Revision:  rel.Version,
	}
	if rel.Info != nil {
		out.Status = rel.Info.Status.String()
		out.Description = rel.Info.Description
		if !rel.Info.LastDeployed.IsZero() {
			out.Updated = rel.Info.LastDeployed.Time.UTC().Format(time.RFC3339)
		}
	}
	if rel.Chart != nil && rel.Chart.Metadata != nil {
		out.Chart = rel.Chart.Metadata.Name
		out.ChartVersion = rel.Chart.Metadata.Version
		out.AppVersion = rel.Chart.Metadata.AppVersion
	}
	return out
}

func toHelmRevision(rel *release.Release) types.HelmRevision {
	r := types.HelmRevision{Revision: rel.Version}
	if rel.Info != nil {
		r.Status = rel.Info.Status.String()
		r.Description = rel.Info.Description
		if !rel.Info.LastDeployed.IsZero() {
			r.Updated = rel.Info.LastDeployed.Time.UTC().Format(time.RFC3339)
		}
	}
	if rel.Chart != nil && rel.Chart.Metadata != nil {
		r.Chart = rel.Chart.Metadata.Name
		r.ChartVersion = rel.Chart.Metadata.Version
		r.AppVersion = rel.Chart.Metadata.AppVersion
	}
	return r
}

func chartMatchesQuery(name, repoName string, cv *repo.ChartVersion, needle string) bool {
	if strings.Contains(strings.ToLower(name), needle) ||
		strings.Contains(strings.ToLower(repoName), needle) ||
		strings.Contains(strings.ToLower(cv.Description), needle) {
		return true
	}
	for _, kw := range cv.Keywords {
		if strings.Contains(strings.ToLower(kw), needle) {
			return true
		}
	}
	return false
}
