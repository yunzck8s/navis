package mcp

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"sort"
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
)

// listPage uses a unique, stable key rather than an index into a changing list.
// A deleted cursor item or insertions before it do not shift subsequent pages.
func listPage[T any](items []T, limit int, cursor string, key func(T) string) ([]T, string, error) {
	if limit == 0 {
		limit = 25
	}
	if limit < 1 || limit > 100 {
		return nil, "", errors.New("limit must be between 1 and 100")
	}
	after, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil || (cursor != "" && len(after) == 0) {
		return nil, "", errors.New("invalid cursor: copy nextCursor from the previous page")
	}
	slices.SortFunc(items, func(a, b T) int { return strings.Compare(key(a), key(b)) })
	start := sort.Search(len(items), func(i int) bool { return key(items[i]) > string(after) })
	items = items[start:]
	if len(items) <= limit {
		return items, "", nil
	}
	return items[:limit], base64.RawURLEncoding.EncodeToString([]byte(key(items[limit-1]))), nil
}

type clusterRow struct {
	ID          string              `json:"id"`
	Name        string              `json:"name"`
	Alias       string              `json:"alias,omitempty"`
	ContextName string              `json:"contextName"`
	ServerURL   string              `json:"serverUrl"`
	Status      types.ClusterStatus `json:"status"`
	K8sVersion  string              `json:"k8sVersion,omitempty"`
	NodeCount   int                 `json:"nodeCount,omitempty"`
}

type resourceListRequest struct {
	ClusterID     string   `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
	GVR           string   `json:"gvr" jsonschema:"Group/Version/Resource (v1/nodes, v1/pods, apps/v1/deployments)"`
	Namespaces    []string `json:"namespaces,omitempty" jsonschema:"Optional namespace filter list"`
	FieldSelector string   `json:"fieldSelector,omitempty" jsonschema:"Server-side field selector, e.g. spec.nodeName=worker-1 for pods"`
	LabelSelector string   `json:"labelSelector,omitempty" jsonschema:"Server-side label selector, e.g. app=api"`
	Detail        string   `json:"detail,omitempty" jsonschema:"summary (default) or full for the original list projection with labels, annotations and warnings"`
	Limit         int      `json:"limit,omitempty" jsonschema:"Page size 1-100 (default 25)"`
	Cursor        string   `json:"cursor,omitempty" jsonschema:"Copy nextCursor with the same filters for the next page"`
}

type resourceListResult struct {
	Total      int    `json:"total"`
	NextCursor string `json:"nextCursor,omitempty"`
	Items      []any  `json:"items"`
}

func (in resourceListRequest) list(ctx context.Context, watcher types.WatchProvider, gvr types.GVR) ([]types.CompactItem, error) {
	if in.Detail != "" && in.Detail != "summary" && in.Detail != "full" {
		return nil, errors.New("detail must be summary or full")
	}
	if in.FieldSelector == "" && in.LabelSelector == "" {
		return watcher.ListResources(ctx, in.ClusterID, gvr, in.Namespaces)
	}
	filtered, ok := watcher.(interface {
		ListResourcesWithOptions(context.Context, string, types.GVR, []string, string, string) ([]types.CompactItem, error)
	})
	if !ok {
		return nil, errors.New("watch provider does not support selectors")
	}
	return filtered.ListResourcesWithOptions(ctx, in.ClusterID, gvr, in.Namespaces, in.FieldSelector, in.LabelSelector)
}

func resourceRow(item types.CompactItem, gvr, detail string) any {
	if detail == "full" {
		item.Raw = nil
		if gvr == "v1/secrets" || strings.EqualFold(item.Kind, "Secret") {
			item.Annotations = watch.StripSensitiveSecretAnnotations(item.Annotations)
		}
		return item
	}
	row := map[string]any{"name": item.Name, "status": item.Status}
	if item.Namespace != "" {
		row["namespace"] = item.Namespace
	}
	keys := []string{"ready", "replicas", "available", "type", "clusterIP", "dataCount", "capacity", "reason"}
	switch gvr {
	case "discovery.k8s.io/v1/endpointslices":
		keys = []string{"endpointsCount", "readyCount", "ports"}
		if service := item.Labels["kubernetes.io/service-name"]; service != "" {
			row["service"] = service
		}
	case "v1/nodes":
		keys = []string{"roles", "version", "internalIP", "osImage", "arch", "cpu", "memory", "taintsCount"}
	case "v1/pods":
		keys = []string{"ready", "restarts", "nodeName", "podIp", "controlledBy"}
	}
	for _, k := range keys {
		if value, ok := item.Summary[k]; ok && value != nil && value != "" {
			row[k] = value
		}
	}
	if len(item.Warnings) > 0 {
		row["warningCount"] = len(item.Warnings)
	}
	return row
}
