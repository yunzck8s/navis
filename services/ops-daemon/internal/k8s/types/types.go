// Package types defines shared JSON DTOs and decoupling interfaces for the
// Navis Kubernetes multi-cluster engine (internal/k8s/*).
// JSON field names align 1:1 with packages/ipc-contract/src/schemas.ts.
package types

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// ClusterStatus represents the lifecycle connection state of a cluster.
type ClusterStatus string

const (
	ClusterStatusDisconnected  ClusterStatus = "disconnected"
	ClusterStatusConnecting    ClusterStatus = "connecting"
	ClusterStatusAccessGranted ClusterStatus = "access_granted"
	ClusterStatusAccessDenied  ClusterStatus = "access_denied"
	ClusterStatusOffline       ClusterStatus = "offline"
	ClusterStatusError         ClusterStatus = "error"
)

// ClusterSummary is the credential-free cluster view returned to Electron/UI.
type ClusterSummary struct {
	ID                   string            `json:"id"`
	Name                 string            `json:"name"`
	Alias                string            `json:"alias,omitempty"`
	SourceID             string            `json:"sourceId,omitempty"`
	SourcePath           string            `json:"sourcePath"`
	SourceType           string            `json:"sourceType"` // default | custom | env
	ContextName          string            `json:"contextName"`
	ServerURL            string            `json:"serverUrl"`
	Status               ClusterStatus     `json:"status"`
	StatusMessage        string            `json:"statusMessage,omitempty"`
	K8sVersion           string            `json:"k8sVersion,omitempty"`
	Distribution         string            `json:"distribution,omitempty"`
	NodeCount            int               `json:"nodeCount,omitempty"`
	Pinned               bool              `json:"pinned"`
	KeepAlive            bool              `json:"keepAlive"`
	ColorAccent          string            `json:"colorAccent,omitempty"`
	DefaultNamespace     string            `json:"defaultNamespace,omitempty"`
	AccessibleNamespaces []string          `json:"accessibleNamespaces"`
	CustomLabels         map[string]string `json:"customLabels"`
	NodeShellImage       string            `json:"nodeShellImage,omitempty"`
	MetricsOverride      string            `json:"metricsOverride,omitempty"`
	SkipRulesReview      bool              `json:"skipRulesReview"`
	InsecureSkipVerify   bool              `json:"insecureSkipVerify"`
	ProxyURL             string            `json:"proxyUrl,omitempty"`
	LastConnectedAt      *time.Time        `json:"lastConnectedAt,omitempty"`
	CreatedAt            *time.Time        `json:"createdAt,omitempty"`
	UpdatedAt            *time.Time        `json:"updatedAt,omitempty"`
}

// ClusterPrefsUpdate carries partial user preference updates for a cluster.
type ClusterPrefsUpdate = store.K8sClusterPrefsUpdate

// KubeconfigSource describes a kubeconfig discovery source returned to UI.
type KubeconfigSource struct {
	ID            string     `json:"id"`
	Kind          string     `json:"kind"` // default | file | directory | env
	Path          string     `json:"path"`
	Label         string     `json:"label,omitempty"`
	Enabled       bool       `json:"enabled"`
	ClusterCount  int        `json:"clusterCount"`
	LastScannedAt *time.Time `json:"lastScannedAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
	CreatedAt     *time.Time `json:"createdAt,omitempty"`
}

// StreamLease holds a short-lived scoped token for direct Renderer -> ops-daemon WS streaming.
type StreamLease struct {
	WSURL       string `json:"wsUrl"`
	StreamToken string `json:"streamToken"`
	ExpiresAt   string `json:"expiresAt"`
	ClusterID   string `json:"clusterId,omitempty"`
}

// GVR identifies a Kubernetes GroupVersionResource.
type GVR struct {
	Group      string `json:"group"`
	Version    string `json:"version"`
	Resource   string `json:"resource"`
	Kind       string `json:"kind,omitempty"`
	Namespaced bool   `json:"namespaced"`
}

// GroupVersionResource converts GVR into client-go's schema.GroupVersionResource.
func (g GVR) GroupVersionResource() schema.GroupVersionResource {
	return schema.GroupVersionResource{
		Group:    g.Group,
		Version:  g.Version,
		Resource: g.Resource,
	}
}

// String returns the canonical slash-separated key ("group/version/resource" or "v1/pods").
func (g GVR) String() string {
	if g.Group == "" {
		return g.Version + "/" + g.Resource
	}
	return g.Group + "/" + g.Version + "/" + g.Resource
}

// ParseGVR parses "version/resource" (core) or "group/version/resource" into a GVR.
func ParseGVR(raw string) (GVR, error) {
	parts := strings.Split(strings.Trim(raw, "/"), "/")
	switch len(parts) {
	case 2:
		if parts[0] == "" || parts[1] == "" {
			return GVR{}, fmt.Errorf("invalid GVR %q", raw)
		}
		return GVR{Version: parts[0], Resource: parts[1]}, nil
	case 3:
		if parts[1] == "" || parts[2] == "" {
			return GVR{}, fmt.Errorf("invalid GVR %q", raw)
		}
		return GVR{Group: parts[0], Version: parts[1], Resource: parts[2]}, nil
	default:
		return GVR{}, fmt.Errorf("invalid GVR %q: expected version/resource or group/version/resource", raw)
	}
}

// PrinterColumn mirrors CRD additionalPrinterColumns metadata.
type PrinterColumn struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Description string `json:"description,omitempty"`
	JSONPath    string `json:"jsonPath"`
	Priority    *int32 `json:"priority,omitempty"`
	Format      string `json:"format,omitempty"`
}

// CrdDescriptor describes a discovered CustomResourceDefinition for dynamic UI navigation.
type CrdDescriptor struct {
	Name           string          `json:"name"`
	Group          string          `json:"group"`
	Version        string          `json:"version"`
	Plural         string          `json:"plural"`
	Singular       string          `json:"singular,omitempty"`
	Kind           string          `json:"kind"`
	Scope          string          `json:"scope"` // Namespaced | Cluster
	Categories     []string        `json:"categories"`
	ShortNames     []string        `json:"shortNames"`
	PrinterColumns []PrinterColumn `json:"printerColumns"`
}

// APIResourceInfo summarizes a discovered built-in or custom API resource.
type APIResourceInfo struct {
	GVR          GVR      `json:"gvr"`
	Verbs        []string `json:"verbs"`
	ShortNames   []string `json:"shortNames"`
	Categories   []string `json:"categories"`
	AllowedVerbs []string `json:"allowedVerbs,omitempty"`
}

// Capabilities describes discovered API resources, CRDs, and RBAC permissions for a cluster.
type Capabilities struct {
	ClusterID          string              `json:"clusterId"`
	ServerVersion      string              `json:"serverVersion,omitempty"`
	APIResources       []APIResourceInfo   `json:"apiResources"`
	CRDs               []CrdDescriptor     `json:"crds"`
	AllowedActions     map[string][]string `json:"allowedActions"`
	RulesReviewSkipped bool                `json:"rulesReviewSkipped"`
	DiscoveredAt       string              `json:"discoveredAt"`
}

// ClusterOverview aggregates cluster-wide node, pod, capacity, metrics, and warning event summaries.
type ClusterOverview struct {
	ClusterID              string         `json:"clusterId"`
	K8sVersion             string         `json:"k8sVersion"`
	Distribution           string         `json:"distribution,omitempty"`
	NodesReady             int            `json:"nodesReady"`
	NodesTotal             int            `json:"nodesTotal"`
	NodeRoles              map[string]int `json:"nodeRoles"`
	KubeletVersions        []string       `json:"kubeletVersions"`
	VersionSkewDetected    bool           `json:"versionSkewDetected"`
	PodCount               int            `json:"podCount"`
	PodsRunning            int            `json:"podsRunning"`
	PodsPending            int            `json:"podsPending"`
	PodsFailed             int            `json:"podsFailed"`
	NamespaceCount         int            `json:"namespaceCount"`
	CPUCapacityCores       *float64       `json:"cpuCapacityCores,omitempty"`
	CPUAllocatableCores    *float64       `json:"cpuAllocatableCores,omitempty"`
	CPUUsageCores          *float64       `json:"cpuUsageCores,omitempty"`
	CPURequestsCores       *float64       `json:"cpuRequestsCores,omitempty"`
	CPULimitsCores         *float64       `json:"cpuLimitsCores,omitempty"`
	MemoryCapacityBytes    *float64       `json:"memoryCapacityBytes,omitempty"`
	MemoryAllocatableBytes *float64       `json:"memoryAllocatableBytes,omitempty"`
	MemoryUsageBytes       *float64       `json:"memoryUsageBytes,omitempty"`
	MemoryRequestsBytes    *float64       `json:"memoryRequestsBytes,omitempty"`
	MemoryLimitsBytes      *float64       `json:"memoryLimitsBytes,omitempty"`
	MetricsSource          string         `json:"metricsSource"` // prometheus | metrics-server | none
	RecentWarnings         []CompactItem  `json:"recentWarnings"`
	UpdatedAt              string         `json:"updatedAt"`
}

// CompactItem is the lightweight projected representation of a K8s object for virtualized tables.
type CompactItem struct {
	UID               string            `json:"uid"`
	Name              string            `json:"name"`
	Namespace         string            `json:"namespace,omitempty"`
	Kind              string            `json:"kind"`
	APIVersion        string            `json:"apiVersion"`
	GVR               string            `json:"gvr"`
	ResourceVersion   string            `json:"resourceVersion,omitempty"`
	CreationTimestamp string            `json:"creationTimestamp"`
	Labels            map[string]string `json:"labels"`
	Annotations       map[string]string `json:"annotations"`
	Status            string            `json:"status"`
	Summary           map[string]any    `json:"summary"`
	Warnings          []string          `json:"warnings"`
	Raw               json.RawMessage   `json:"raw,omitempty"`
}

// WatchDelta batches informer add/modify/delete events for WS consumers.
type WatchDelta struct {
	Seq            int64         `json:"seq"`
	Added          []CompactItem `json:"added"`
	Modified       []CompactItem `json:"modified"`
	DeletedUIDs    []string      `json:"deletedUids"`
	RelistRequired bool          `json:"relistRequired,omitempty"`
	Reason         string        `json:"reason,omitempty"`
	WatchState     string        `json:"watchState,omitempty"`
	Attempt        int           `json:"attempt,omitempty"`
	LastEventAt    string        `json:"lastEventAt,omitempty"`
}

// SsaDiffRequest requests a Server-Side Apply Dry-Run comparison against live state.
type SsaDiffRequest struct {
	ClusterID            string `json:"clusterId"`
	YAML                 string `json:"yaml"`
	Namespace            string `json:"namespace,omitempty"`
	FieldManager         string `json:"fieldManager,omitempty"`
	Force                bool   `json:"force,omitempty"`
	IncludeManagedFields bool   `json:"includeManagedFields,omitempty"`
}

// SsaDiffResult returns normalized before/after YAML and conflict/warning details.
type SsaDiffResult struct {
	BeforeYAML    string   `json:"beforeYaml"`
	AfterYAML     string   `json:"afterYaml"`
	UnifiedDiff   string   `json:"unifiedDiff,omitempty"`
	Conflicts     []string `json:"conflicts"`
	Warnings      []string `json:"warnings"`
	IsNewResource bool     `json:"isNewResource"`
	Kind          string   `json:"kind,omitempty"`
	Name          string   `json:"name,omitempty"`
	Namespace     string   `json:"namespace,omitempty"`
}

// ApplyYamlRequest commits a YAML manifest via Server-Side Apply.
type ApplyYamlRequest struct {
	ClusterID    string `json:"clusterId"`
	YAML         string `json:"yaml"`
	Namespace    string `json:"namespace,omitempty"`
	FieldManager string `json:"fieldManager,omitempty"`
	Force        bool   `json:"force,omitempty"`
}

// ActionRequest invokes a unified resource lifecycle action.
// Supported actions: scale, restart, cordon, uncordon, drain, delete, force_delete, force_finalize,
// evict, cronjob_trigger, cronjob_suspend, cronjob_resume, rollout_pause, rollout_resume, rollout_undo.
type ActionRequest struct {
	ClusterID          string `json:"clusterId"`
	Action             string `json:"action"`
	GVR                string `json:"gvr"`
	Name               string `json:"name"`
	Namespace          string `json:"namespace,omitempty"`
	Replicas           *int32 `json:"replicas,omitempty"`
	GracePeriodSeconds *int64 `json:"gracePeriodSeconds,omitempty"`
	DeleteEmptyDirData bool   `json:"deleteEmptyDirData,omitempty"`
	IgnoreDaemonSets   bool   `json:"ignoreDaemonSets,omitempty"`
	Force              bool   `json:"force,omitempty"`
	Revision           int64  `json:"revision,omitempty"`
}

// RolloutRevision describes one historical revision of a Deployment, StatefulSet, or DaemonSet.
type RolloutRevision struct {
	Revision      int64    `json:"revision"`
	CreatedAt     string   `json:"createdAt"`
	ChangeCause   string   `json:"changeCause,omitempty"`
	Images        []string `json:"images"`
	Current       bool     `json:"current"`
	Replicas      int32    `json:"replicas,omitempty"`
	ReadyReplicas int32    `json:"readyReplicas,omitempty"`
}

// ActionResult reports the outcome of a resource lifecycle action.
type ActionResult struct {
	OK          bool     `json:"ok"`
	Message     string   `json:"message,omitempty"`
	EvictedPods *int     `json:"evictedPods,omitempty"`
	Warnings    []string `json:"warnings,omitempty"`
}

// PortForwardInfo describes an active or reconnecting local port-forward tunnel.
type PortForwardInfo struct {
	ID         string    `json:"id"`
	ClusterID  string    `json:"clusterId"`
	Namespace  string    `json:"namespace"`
	TargetType string    `json:"targetType"` // pod | service
	TargetName string    `json:"targetName"`
	RemotePort int       `json:"remotePort"`
	LocalPort  int       `json:"localPort"`
	LocalHost  string    `json:"localHost"`
	Status     string    `json:"status"` // starting | active | reconnecting | stopped | error
	Error      string    `json:"error,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
}

// StartPortForwardRequest starts a 127.0.0.1 port-forward to a Pod or Service port.
type StartPortForwardRequest struct {
	ClusterID  string `json:"clusterId"`
	Namespace  string `json:"namespace"`
	TargetType string `json:"targetType"` // pod | service
	TargetName string `json:"targetName"`
	RemotePort int    `json:"remotePort"`
	LocalPort  int    `json:"localPort,omitempty"`
}

// HelmRelease summarizes a deployed Helm release.
type HelmRelease struct {
	Name         string `json:"name"`
	Namespace    string `json:"namespace"`
	ClusterID    string `json:"clusterId"`
	Revision     int    `json:"revision"`
	Status       string `json:"status"`
	Chart        string `json:"chart"`
	ChartVersion string `json:"chartVersion"`
	AppVersion   string `json:"appVersion,omitempty"`
	Updated      string `json:"updated"`
	Description  string `json:"description,omitempty"`
}

// HelmRevision describes one historical revision of a Helm release.
type HelmRevision struct {
	Revision     int    `json:"revision"`
	Status       string `json:"status"`
	Chart        string `json:"chart"`
	ChartVersion string `json:"chartVersion"`
	AppVersion   string `json:"appVersion,omitempty"`
	Updated      string `json:"updated"`
	Description  string `json:"description,omitempty"`
}

// HelmReleaseDetail returns full values, manifest, notes, and history for a release.
type HelmReleaseDetail struct {
	HelmRelease
	Values     map[string]any `json:"values"`
	ValuesYAML string         `json:"valuesYaml"`
	Manifest   string         `json:"manifest"`
	Notes      string         `json:"notes"`
	History    []HelmRevision `json:"history"`
}

// HelmChart describes an available Helm chart from configured repositories.
type HelmChart struct {
	Name        string   `json:"name"`
	Repo        string   `json:"repo"`
	Version     string   `json:"version"`
	AppVersion  string   `json:"appVersion,omitempty"`
	Description string   `json:"description,omitempty"`
	Icon        string   `json:"icon,omitempty"`
	Home        string   `json:"home,omitempty"`
	Keywords    []string `json:"keywords"`
	Versions    []string `json:"versions"`
}

// HelmInstallRequest installs a Helm chart into a target cluster and namespace.
type HelmInstallRequest struct {
	ClusterID       string `json:"clusterId"`
	ReleaseName     string `json:"releaseName"`
	Namespace       string `json:"namespace"`
	Chart           string `json:"chart"`
	Version         string `json:"version,omitempty"`
	RepoURL         string `json:"repoUrl,omitempty"`
	ValuesYAML      string `json:"valuesYaml,omitempty"`
	CreateNamespace bool   `json:"createNamespace,omitempty"`
	Wait            bool   `json:"wait,omitempty"`
}

// HelmUpgradeRequest upgrades an existing Helm release.
type HelmUpgradeRequest struct {
	ClusterID   string `json:"clusterId"`
	ReleaseName string `json:"releaseName"`
	Namespace   string `json:"namespace"`
	Chart       string `json:"chart"`
	Version     string `json:"version,omitempty"`
	RepoURL     string `json:"repoUrl,omitempty"`
	ValuesYAML  string `json:"valuesYaml,omitempty"`
	ReuseValues bool   `json:"reuseValues,omitempty"`
	Wait        bool   `json:"wait,omitempty"`
}

// HelmRollbackRequest rolls back a Helm release to a previous revision.
type HelmRollbackRequest struct {
	ClusterID   string `json:"clusterId"`
	ReleaseName string `json:"releaseName"`
	Namespace   string `json:"namespace"`
	Revision    int    `json:"revision"`
	Wait        bool   `json:"wait,omitempty"`
}

// HelmDiffResult holds before/after manifests and unified diff for a dry-run Helm upgrade.
type HelmDiffResult struct {
	BeforeManifest string `json:"beforeManifest"`
	AfterManifest  string `json:"afterManifest"`
	UnifiedDiff    string `json:"unifiedDiff"`
}

// HelmRevisionDetail returns detailed manifest, values, notes, and metadata for one release revision.
type HelmRevisionDetail struct {
	Revision    int    `json:"revision"`
	Status      string `json:"status"`
	Chart       string `json:"chart"`
	AppVersion  string `json:"appVersion,omitempty"`
	Description string `json:"description,omitempty"`
	Updated     string `json:"updated"`
	ValuesYAML  string `json:"valuesYaml"`
	Manifest    string `json:"manifest"`
	Notes       string `json:"notes"`
}

// HelmRepo represents a locally configured Helm chart repository.
type HelmRepo struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// HelmAddRepoRequest adds or updates a Helm chart repository.
type HelmAddRepoRequest struct {
	Name            string `json:"name"`
	URL             string `json:"url"`
	Username        string `json:"username,omitempty"`
	Password        string `json:"password,omitempty"`
	InsecureSkipTLS bool   `json:"insecureSkipTls,omitempty"`
}

// HelmRepoUpdateResult summarizes the outcome of updating configured Helm repositories.
type HelmRepoUpdateResult struct {
	OK      bool              `json:"ok"`
	Updated []string          `json:"updated"`
	Errors  map[string]string `json:"errors,omitempty"`
}

// K8sAuditEntry represents a unified UI or MCP Kubernetes audit record.
type K8sAuditEntry struct {
	ID            int64  `json:"id"`
	Actor         string `json:"actor"` // ui | mcp
	ClusterID     string `json:"clusterId,omitempty"`
	ToolName      string `json:"toolName"`
	RiskTier      string `json:"riskTier"`
	Decision      string `json:"decision"`
	ArgsSummary   string `json:"argsSummary"`
	ResultSummary string `json:"resultSummary"`
	ErrorText     string `json:"errorText,omitempty"`
	DurationMs    int64  `json:"durationMs"`
	CreatedAt     string `json:"createdAt"`
}

// MetricsQuery requests CPU/Memory time series for a cluster, node, or pod.
type MetricsQuery struct {
	ClusterID    string `json:"clusterId"`
	Scope        string `json:"scope"` // cluster | node | pod
	Namespace    string `json:"namespace,omitempty"`
	TargetName   string `json:"targetName,omitempty"`
	Container    string `json:"container,omitempty"`
	Metric       string `json:"metric,omitempty"` // cpu | memory | both
	RangeSeconds int    `json:"rangeSeconds,omitempty"`
	StepSeconds  int    `json:"stepSeconds,omitempty"`
}

// MetricsPoint is a single timestamped metric sample.
type MetricsPoint struct {
	TimestampMs int64   `json:"tsMs"`
	Value       float64 `json:"value"`
}

// MetricsSeries is a named time-series metric returned by metrics-server or Prometheus.
type MetricsSeries struct {
	Name   string         `json:"name"`
	Unit   string         `json:"unit"`   // cores | bytes | percent | count
	Source string         `json:"source"` // prometheus | metrics-server | none
	Points []MetricsPoint `json:"points"`
}

// MetricsSnapshotItem holds the latest CPU/Memory usage sample for a node or pod.
type MetricsSnapshotItem struct {
	CpuCores    float64 `json:"cpuCores"`
	MemoryBytes float64 `json:"memoryBytes"`
	TsMs        int64   `json:"tsMs"`
}

// MetricsSnapshotResult returns batch point-in-time metrics for nodes or pods.
type MetricsSnapshotResult struct {
	Source    string                         `json:"source"` // prometheus | metrics-server | none
	SampledAt string                         `json:"sampledAt"`
	Items     map[string]MetricsSnapshotItem `json:"items"`
}

// WsClientFrame is the multiplexed Client -> ops-daemon WebSocket frame envelope (/ws/k8s).
type WsClientFrame struct {
	Op           string   `json:"op"`
	ReqID        string   `json:"reqId"`
	ClusterID    string   `json:"clusterId,omitempty"`
	GVR          string   `json:"gvr,omitempty"`
	Namespaces   []string `json:"namespaces,omitempty"`
	Namespace    string   `json:"namespace,omitempty"`
	Pod          string   `json:"pod,omitempty"`
	Containers   []string `json:"containers,omitempty"`
	Container    string   `json:"container,omitempty"`
	Follow       bool     `json:"follow,omitempty"`
	Previous     bool     `json:"previous,omitempty"`
	TailLines    *int64   `json:"tailLines,omitempty"`
	SinceSeconds *int64   `json:"sinceSeconds,omitempty"`
	Kind           string   `json:"kind,omitempty"` // pod_exec | node_shell
	NodeName       string   `json:"nodeName,omitempty"`
	NodeShellImage string   `json:"nodeShellImage,omitempty"`
	Shell          string   `json:"shell,omitempty"`
	Cols         uint16   `json:"cols,omitempty"`
	Rows         uint16   `json:"rows,omitempty"`
	DataBase64   string   `json:"dataBase64,omitempty"`
	StreamToken  string   `json:"streamToken,omitempty"`
}

// LogEntry represents a single timestamped container log line in log.chunk frames.
type LogEntry struct {
	TsMs      int64  `json:"tsMs"`
	Container string `json:"container"`
	Line      string `json:"line"`
}

// WsServerFrame is the multiplexed ops-daemon -> Client WebSocket frame envelope (/ws/k8s).
type WsServerFrame struct {
	Op              string        `json:"op"`
	ReqID           string        `json:"reqId"`
	ResourceVersion string        `json:"resourceVersion,omitempty"`
	Items           []CompactItem `json:"items,omitempty"`
	Seq             int64         `json:"seq,omitempty"`
	Added           []CompactItem `json:"added,omitempty"`
	Modified        []CompactItem `json:"modified,omitempty"`
	DeletedUIDs     []string      `json:"deletedUids,omitempty"`
	Reason          string        `json:"reason,omitempty"`
	Code            string        `json:"code,omitempty"`
	Message         string        `json:"message,omitempty"`
	Entries         []LogEntry    `json:"entries,omitempty"`
	DataBase64      string        `json:"dataBase64,omitempty"`
	ExitCode        *int          `json:"exitCode,omitempty"`
	DroppedCount    int           `json:"droppedCount,omitempty"`
	ExpiresAt       string        `json:"expiresAt,omitempty"`
	WatchState      string        `json:"watchState,omitempty"`
	Attempt         int           `json:"attempt,omitempty"`
	LastEventAt     string        `json:"lastEventAt,omitempty"`
}

// MarshalJSON ensures op-specific required fields and slices (such as items,
// added, modified, deletedUids, entries, seq, exitCode, droppedCount) are
// always emitted in JSON and never omitted or serialized as null.
func (f WsServerFrame) MarshalJSON() ([]byte, error) {
	switch f.Op {
	case "watch.snapshot":
		items := f.Items
		if items == nil {
			items = []CompactItem{}
		}
		return json.Marshal(struct {
			Op              string        `json:"op"`
			ReqID           string        `json:"reqId"`
			ResourceVersion string        `json:"resourceVersion"`
			Items           []CompactItem `json:"items"`
		}{
			Op:              f.Op,
			ReqID:           f.ReqID,
			ResourceVersion: f.ResourceVersion,
			Items:           items,
		})
	case "watch.delta":
		added := f.Added
		if added == nil {
			added = []CompactItem{}
		}
		modified := f.Modified
		if modified == nil {
			modified = []CompactItem{}
		}
		deletedUIDs := f.DeletedUIDs
		if deletedUIDs == nil {
			deletedUIDs = []string{}
		}
		return json.Marshal(struct {
			Op          string        `json:"op"`
			ReqID       string        `json:"reqId"`
			Seq         int64         `json:"seq"`
			Added       []CompactItem `json:"added"`
			Modified    []CompactItem `json:"modified"`
			DeletedUIDs []string      `json:"deletedUids"`
		}{
			Op:          f.Op,
			ReqID:       f.ReqID,
			Seq:         f.Seq,
			Added:       added,
			Modified:    modified,
			DeletedUIDs: deletedUIDs,
		})
	case "watch.relist_required":
		return json.Marshal(struct {
			Op     string `json:"op"`
			ReqID  string `json:"reqId"`
			Reason string `json:"reason"`
		}{
			Op:     f.Op,
			ReqID:  f.ReqID,
			Reason: f.Reason,
		})
	case "watch.error":
		return json.Marshal(struct {
			Op      string `json:"op"`
			ReqID   string `json:"reqId"`
			Code    string `json:"code"`
			Message string `json:"message"`
		}{
			Op:      f.Op,
			ReqID:   f.ReqID,
			Code:    f.Code,
			Message: f.Message,
		})
	case "log.chunk":
		entries := f.Entries
		if entries == nil {
			entries = []LogEntry{}
		}
		return json.Marshal(struct {
			Op      string     `json:"op"`
			ReqID   string     `json:"reqId"`
			Entries []LogEntry `json:"entries"`
		}{
			Op:      f.Op,
			ReqID:   f.ReqID,
			Entries: entries,
		})
	case "pty.out":
		return json.Marshal(struct {
			Op         string `json:"op"`
			ReqID      string `json:"reqId"`
			DataBase64 string `json:"dataBase64"`
		}{
			Op:         f.Op,
			ReqID:      f.ReqID,
			DataBase64: f.DataBase64,
		})
	case "pty.exit":
		exitCode := 0
		if f.ExitCode != nil {
			exitCode = *f.ExitCode
		}
		return json.Marshal(struct {
			Op       string `json:"op"`
			ReqID    string `json:"reqId"`
			ExitCode int    `json:"exitCode"`
			Reason   string `json:"reason,omitempty"`
		}{
			Op:       f.Op,
			ReqID:    f.ReqID,
			ExitCode: exitCode,
			Reason:   f.Reason,
		})
	case "backpressure":
		return json.Marshal(struct {
			Op           string `json:"op"`
			ReqID        string `json:"reqId"`
			DroppedCount int    `json:"droppedCount"`
		}{
			Op:           f.Op,
			ReqID:        f.ReqID,
			DroppedCount: f.DroppedCount,
		})
	case "auth.refreshed":
		return json.Marshal(struct {
			Op        string `json:"op"`
			ReqID     string `json:"reqId"`
			ExpiresAt string `json:"expiresAt"`
		}{
			Op:        f.Op,
			ReqID:     f.ReqID,
			ExpiresAt: f.ExpiresAt,
		})
	case "watch.status":
		return json.Marshal(struct {
			Op          string `json:"op"`
			ReqID       string `json:"reqId"`
			WatchState  string `json:"watchState"`
			Attempt     int    `json:"attempt,omitempty"`
			Reason      string `json:"reason,omitempty"`
			LastEventAt string `json:"lastEventAt,omitempty"`
		}{
			Op:          f.Op,
			ReqID:       f.ReqID,
			WatchState:  f.WatchState,
			Attempt:     f.Attempt,
			Reason:      f.Reason,
			LastEventAt: f.LastEventAt,
		})
	default:
		type wsServerFrameAlias WsServerFrame
		return json.Marshal(wsServerFrameAlias(f))
	}
}

// ClusterClientProvider decouples cluster lifecycle/credential management from
// watch, streaming, actions, helm, and metrics consumers.
type ClusterClientProvider interface {
	GetClusterConfig(ctx context.Context, clusterID string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error)
	GetClusterSummary(clusterID string) (ClusterSummary, bool)
	ListClusterSummaries() []ClusterSummary
	MarkClusterUsed(clusterID string) (release func())
	GetClusterPrefs(clusterID string) (store.K8sCluster, bool)
}

// WatchProvider decouples the DynamicSharedInformer multiplexer from WS streaming
// and read-only MCP/HTTP consumers.
type WatchProvider interface {
	Subscribe(ctx context.Context, clusterID string, gvr GVR, namespaces []string) (subID string, snapshot []CompactItem, rv string, deltaCh <-chan WatchDelta, unsub func(), err error)
	ListResources(ctx context.Context, clusterID string, gvr GVR, namespaces []string) ([]CompactItem, error)
	GetResource(ctx context.Context, clusterID string, gvr GVR, namespace, name string) (*unstructured.Unstructured, error)
}
