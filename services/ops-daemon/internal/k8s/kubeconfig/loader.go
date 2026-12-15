// Package kubeconfig discovers, validates, watches, and incrementally syncs
// multi-source kubeconfig files into store.Store without persisting credentials.
package kubeconfig

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

const (
	// MaxDirFileSize caps kubeconfig files discovered via directory scanning (2 MiB).
	MaxDirFileSize int64 = 2 << 20
	// MaxExplicitFileSize caps explicitly referenced kubeconfig files (32 MiB).
	MaxExplicitFileSize int64 = 32 << 20

	// Source kinds aligned with store.K8sSource / types.KubeconfigSource.
	SourceKindDefault   = "default"
	SourceKindFile      = "file"
	SourceKindDirectory = "directory"
	SourceKindEnv       = "env"

	DefaultSourceID = "src-default"
	EnvSourceID     = "src-env"
)

// LoadedCluster holds validated, in-memory cluster metadata and its host-only
// rest.Config built from a single kubeconfig context.
type LoadedCluster struct {
	ID               string
	SourceID         string
	SourcePath       string
	SourceType       string
	ContextName      string
	Name             string
	ServerURL        string
	DefaultNamespace string
	ClientConfig     *rest.Config
}

// SanitizedChildEnv returns a copy of base with any KUBECONFIG environment
// variable removed (case-insensitive, matching /^KUBECONFIG$/i).
func SanitizedChildEnv(base []string) []string {
	out := make([]string, 0, len(base))
	for _, entry := range base {
		key, _, hasEq := strings.Cut(entry, "=")
		if !hasEq {
			key = entry
		}
		if strings.EqualFold(key, "KUBECONFIG") {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// ComputeClusterID returns the deterministic 16-hex-char cluster ID derived
// from "${sourcePath}:${contextName}".
func ComputeClusterID(sourcePath, contextName string) string {
	cleanPath := cleanSourcePath(sourcePath)
	sum := sha256.Sum256([]byte(cleanPath + ":" + contextName))
	return hex.EncodeToString(sum[:])[:16]
}

// ComputeSourceID returns a deterministic identifier for a user-added source.
func ComputeSourceID(kind, path string) string {
	cleanPath := cleanSourcePath(path)
	sum := sha256.Sum256([]byte(kind + ":" + cleanPath))
	return "src-" + hex.EncodeToString(sum[:])[:12]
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

// ShouldIgnoreFile reports whether a filename matches kubeconfig scan exclusions
// (*.lock, *.swp, .DS_Store, kubecache-*, kubectx, and common backup/temp files).
func ShouldIgnoreFile(name string) bool {
	base := filepath.Base(name)
	lower := strings.ToLower(base)
	if base == ".DS_Store" || base == "." || base == ".." || lower == "kubectx" {
		return true
	}
	if strings.HasPrefix(lower, "kubecache-") || strings.HasSuffix(lower, "~") {
		return true
	}
	for _, suffix := range []string{".lock", ".swp", ".bak", ".backup", ".replaced", ".old", ".orig", ".tmp"} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	for _, marker := range []string{".bak-", ".bak.", ".backup-", ".backup.", ".replaced-", ".replaced."} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func cleanSourcePath(p string) string {
	if p == "" {
		return ""
	}
	return filepath.Clean(p)
}

// LoadFile reads, validates (size cap, strict UTF-8, per-context clientcmd),
// and extracts LoadedCluster entries from a single kubeconfig file.
// Per-context validation errors are returned in warnings so valid contexts in the
// same file still load.
func LoadFile(sourceID, sourcePath, sourceType string, maxBytes int64) (clusters []LoadedCluster, warnings []string, err error) {
	if maxBytes <= 0 {
		maxBytes = MaxExplicitFileSize
	}
	cleanPath := cleanSourcePath(sourcePath)
	info, err := os.Stat(cleanPath)
	if err != nil {
		return nil, nil, err
	}
	if info.IsDir() {
		return nil, nil, fmt.Errorf("kubeconfig: %s is a directory", cleanPath)
	}
	if info.Size() > maxBytes {
		return nil, nil, fmt.Errorf("kubeconfig: %s exceeds size limit (%d > %d bytes)", cleanPath, info.Size(), maxBytes)
	}

	data, err := os.ReadFile(cleanPath)
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, nil, fmt.Errorf("kubeconfig: %s exceeds size limit (%d > %d bytes)", cleanPath, len(data), maxBytes)
	}
	if !utf8.Valid(data) {
		return nil, nil, fmt.Errorf("kubeconfig: %s is not valid UTF-8", cleanPath)
	}

	rawCfg, err := clientcmd.Load(data)
	if err != nil {
		return nil, nil, fmt.Errorf("kubeconfig: parse %s: %w", cleanPath, err)
	}
	if rawCfg == nil || len(rawCfg.Contexts) == 0 {
		return nil, nil, nil
	}

	ctxNames := make([]string, 0, len(rawCfg.Contexts))
	for name := range rawCfg.Contexts {
		ctxNames = append(ctxNames, name)
	}
	sort.Strings(ctxNames)

	for _, ctxName := range ctxNames {
		loaded, warn := buildLoadedContext(sourceID, cleanPath, sourceType, rawCfg, ctxName)
		if warn != "" {
			warnings = append(warnings, warn)
			continue
		}
		clusters = append(clusters, loaded)
	}
	return clusters, warnings, nil
}

func buildLoadedContext(
	sourceID, sourcePath, sourceType string,
	rawCfg *clientcmdapi.Config,
	ctxName string,
) (LoadedCluster, string) {
	ctxObj := rawCfg.Contexts[ctxName]
	if ctxObj == nil {
		return LoadedCluster{}, fmt.Sprintf("context %q: nil context", ctxName)
	}
	if ctxObj.Cluster == "" {
		return LoadedCluster{}, fmt.Sprintf("context %q: missing cluster reference", ctxName)
	}
	clusterObj, ok := rawCfg.Clusters[ctxObj.Cluster]
	if !ok || clusterObj == nil {
		return LoadedCluster{}, fmt.Sprintf("context %q: referenced cluster %q not found", ctxName, ctxObj.Cluster)
	}
	if strings.TrimSpace(clusterObj.Server) == "" {
		return LoadedCluster{}, fmt.Sprintf("context %q: cluster %q has empty server URL", ctxName, ctxObj.Cluster)
	}
	parsedURL, err := url.Parse(clusterObj.Server)
	if err != nil || parsedURL.Scheme == "" || parsedURL.Host == "" {
		return LoadedCluster{}, fmt.Sprintf("context %q: invalid server URL %q", ctxName, clusterObj.Server)
	}

	single := clientcmdapi.NewConfig()
	single.CurrentContext = ctxName

	cCopy := clusterObj.DeepCopy()
	cCopy.LocationOfOrigin = sourcePath
	single.Clusters[ctxObj.Cluster] = cCopy

	ctxCopy := ctxObj.DeepCopy()
	ctxCopy.LocationOfOrigin = sourcePath
	single.Contexts[ctxName] = ctxCopy

	if ctxObj.AuthInfo != "" {
		authObj, exists := rawCfg.AuthInfos[ctxObj.AuthInfo]
		if !exists || authObj == nil {
			return LoadedCluster{}, fmt.Sprintf("context %q: referenced user %q not found", ctxName, ctxObj.AuthInfo)
		}
		aCopy := authObj.DeepCopy()
		aCopy.LocationOfOrigin = sourcePath
		single.AuthInfos[ctxObj.AuthInfo] = aCopy
	}

	if err := clientcmd.Validate(*single); err != nil {
		return LoadedCluster{}, fmt.Sprintf("context %q: validation failed: %v", ctxName, err)
	}

	clientCfg := clientcmd.NewNonInteractiveClientConfig(*single, ctxName, &clientcmd.ConfigOverrides{}, nil)
	restCfg, err := clientCfg.ClientConfig()
	if err != nil {
		return LoadedCluster{}, fmt.Sprintf("context %q: build rest.Config: %v", ctxName, err)
	}

	return LoadedCluster{
		ID:               ComputeClusterID(sourcePath, ctxName),
		SourceID:         sourceID,
		SourcePath:       sourcePath,
		SourceType:       sourceType,
		ContextName:      ctxName,
		Name:             ctxName,
		ServerURL:        clusterObj.Server,
		DefaultNamespace: ctxObj.Namespace,
		ClientConfig:     restCfg,
	}, ""
}

// scanDirFiles lists eligible depth-1 kubeconfig files in dirPath.
func scanDirFiles(dirPath string) ([]string, error) {
	entries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil, err
	}
	files := make([]string, 0, len(entries))
	for _, ent := range entries {
		if ent.IsDir() {
			continue
		}
		name := ent.Name()
		if ShouldIgnoreFile(name) {
			continue
		}
		full := cleanSourcePath(filepath.Join(dirPath, name))
		// Skip symlinks pointing to directories.
		info, statErr := os.Stat(full)
		if statErr != nil || info.IsDir() {
			continue
		}
		files = append(files, full)
	}
	sort.Strings(files)
	return files, nil
}

// hashFileState computes a quick stat+sha256 fingerprint for polling comparison.
func hashFileState(path string, maxBytes int64) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", errors.New("is directory")
	}
	if info.Size() > maxBytes {
		return fmt.Sprintf("oversize:%d:%d", info.Size(), info.ModTime().UnixNano()), nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return fmt.Sprintf("%d:%d:%s", info.Size(), info.ModTime().UnixNano(), hex.EncodeToString(sum[:])), nil
}
