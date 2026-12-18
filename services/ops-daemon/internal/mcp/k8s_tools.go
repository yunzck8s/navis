package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/validation"
	sigsyaml "sigs.k8s.io/yaml"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// IsProdK8sClusterMeta mirrors UI opsTheme.isProdEnv using trusted cluster metadata
// (customLabels["env"|"environment"], alias, name, and contextName).
func IsProdK8sClusterMeta(customLabels map[string]string, alias, name, contextName string) bool {
	for k, v := range customLabels {
		lk := strings.ToLower(strings.TrimSpace(k))
		if lk == "env" || lk == "environment" {
			lv := strings.ToLower(strings.TrimSpace(v))
			if lv == "prod" || lv == "production" {
				return true
			}
		}
	}
	return prodHostNameRe.MatchString(alias) ||
		prodHostNameRe.MatchString(name) ||
		prodHostNameRe.MatchString(contextName)
}

// classifyK8sClusterProd resolves trusted cluster metadata from store and/or the
// live ClusterClientProvider. Returns an error on DB error or missing cluster record
// so ApprovalGate enforces fail-closed behavior (R02).
func (s *Server) classifyK8sClusterProd(ctx context.Context, clusterID string) (bool, error) {
	cid := strings.TrimSpace(clusterID)
	if cid == "" {
		return false, errors.New("mcp: k8s clusterId is empty")
	}

	var (
		foundStore   bool
		storeRec     store.K8sCluster
		foundSummary bool
		summaryRec   types.ClusterSummary
	)

	if s.store != nil {
		rec, err := s.store.GetK8sCluster(ctx, cid)
		if err != nil {
			if !errors.Is(err, store.ErrNotFound) {
				return false, fmt.Errorf("mcp: k8s cluster metadata lookup failed: %w", err)
			}
		} else {
			storeRec = rec
			foundStore = true
		}
	}

	if s.k8s != nil && s.k8s.Clusters != nil {
		for _, c := range s.k8s.Clusters.ListClusterSummaries() {
			if c.ID == cid {
				summaryRec = c
				foundSummary = true
				break
			}
		}
	}

	if !foundStore && !foundSummary {
		return false, fmt.Errorf("mcp: k8s cluster metadata not found for %s", cid)
	}

	isProd := (foundSummary && IsProdK8sClusterMeta(summaryRec.CustomLabels, summaryRec.Alias, summaryRec.Name, summaryRec.ContextName)) ||
		(foundStore && IsProdK8sClusterMeta(storeRec.CustomLabels, storeRec.Alias, storeRec.Name, storeRec.ContextName))
	return isProd, nil
}

func (s *Server) k8sApprovalMeta(ctx context.Context, clusterID, title, summary, diffPreview string) policy.ApprovalMeta {
	cid := strings.TrimSpace(clusterID)
	isProd, err := s.classifyK8sClusterProd(ctx, cid)
	return policy.ApprovalMeta{
		Title:         title,
		Summary:       summary,
		DiffPreview:   diffPreview,
		ClusterID:     cid,
		TargetScope:   "k8s:" + cid,
		IsProdTarget:  isProd,
		EnvUnverified: err != nil,
	}
}

// K8sServices bundles the Kubernetes multi-cluster engine dependencies used by
// the built-in Navis K8s MCP tool suite.
type K8sServices struct {
	Clusters types.ClusterClientProvider
	Watcher  types.WatchProvider
	CRDs     *watch.CRDRegistry
	Logs     *stream.LogStreamer
	Exec     *stream.ExecManager
	Mutator  *actions.Mutator
	Applier  *actions.Applier
	Helm     *helm.Client
	Metrics  *metrics.Provider
}

func (s *Server) registerK8sTools(srv *sdk.Server) {
	readOnlyTools := []string{
		"k8s_list_clusters",
		"k8s_list_resources",
		"k8s_get_resource",
		"k8s_get_pod_logs",
		"k8s_get_events",
		"k8s_explain_crd",
		"k8s_get_metrics",
	}
	for _, name := range readOnlyTools {
		s.gate.RegisterTool(name, policy.RiskReadOnly)
	}

	mutatingTools := []string{
		"k8s_read_secret_values",
		"k8s_apply_yaml_diff",
		"k8s_scale",
		"k8s_rollout_restart",
		"k8s_cordon",
		"k8s_helm_upgrade",
	}
	for _, name := range mutatingTools {
		s.gate.RegisterTool(name, policy.RiskMutating)
	}

	destructiveTools := []string{
		"k8s_delete_resource",
		"k8s_drain_node",
		"k8s_exec_command",
		"k8s_helm_uninstall",
	}
	for _, name := range destructiveTools {
		s.gate.RegisterTool(name, policy.RiskDestructive)
	}

	s.registerK8sReadOnlyTools(srv)
	s.registerK8sMutatingTools(srv)
	s.registerK8sDestructiveTools(srv)
}

func (s *Server) registerK8sReadOnlyTools(srv *sdk.Server) {
	// 1. k8s_list_clusters
	type listClustersIn struct {
		Status string `json:"status,omitempty" jsonschema:"Optional cluster status filter"`
		Limit  int    `json:"limit,omitempty" jsonschema:"Page size 1-100 (default 8)"`
		Cursor string `json:"cursor,omitempty" jsonschema:"Copy nextCursor with the same filters for the next page"`
	}
	type listClustersOut struct {
		Total      int          `json:"total"`
		NextCursor string       `json:"nextCursor,omitempty"`
		Clusters   []clusterRow `json:"clusters"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_list_clusters",
		Description: "List discovered Kubernetes clusters and their connection status without exposing kubeconfig credentials.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in listClustersIn) (*sdk.CallToolResult, listClustersOut, error) {
		var out listClustersOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_list_clusters", "List Kubernetes clusters", in, func(context.Context) (string, error) {
			if s.k8s == nil || s.k8s.Clusters == nil {
				return "", errors.New("kubernetes cluster provider not configured")
			}
			all := s.k8s.Clusters.ListClusterSummaries()
			filtered := make([]clusterRow, 0, len(all))
			statusFilter := strings.TrimSpace(in.Status)
			for _, c := range all {
				if statusFilter == "" || string(c.Status) == statusFilter {
					filtered = append(filtered, clusterRow{
						ID: c.ID, Name: c.Name, Alias: c.Alias, ContextName: c.ContextName,
						ServerURL: c.ServerURL, Status: c.Status, K8sVersion: c.K8sVersion, NodeCount: c.NodeCount,
					})
				}
			}
			if in.Limit == 0 {
				in.Limit = 8
			}
			page, next, err := listPage(filtered, in.Limit, in.Cursor, func(c clusterRow) string { return c.ID })
			if err != nil {
				return "", err
			}
			out = listClustersOut{Total: len(filtered), NextCursor: next, Clusters: page}
			return fmt.Sprintf("listed %d of %d clusters", len(page), len(filtered)), nil
		})
		return nil, out, err
	})

	// 2. k8s_list_resources
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_list_resources",
		Description: "List Kubernetes resource summaries by GVR. Follow nextCursor for more. Use detail=full for list metadata or k8s_get_resource for a single manifest. Secret values are always masked here.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in resourceListRequest) (*sdk.CallToolResult, resourceListResult, error) {
		var out resourceListResult
		if scope := investigationFromContext(ctx); scope != nil && !scope.allowsList(in) {
			return nil, out, errInvestigationDenied
		}
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_list_resources", fmt.Sprintf("List %s on cluster %s", in.GVR, in.ClusterID), in, func(ctx context.Context) (string, error) {
			if s.k8s == nil || s.k8s.Watcher == nil {
				return "", errors.New("kubernetes watch provider not configured")
			}
			if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.GVR) == "" {
				return "", errors.New("clusterId and gvr are required")
			}
			gvr, err := types.ParseGVR(in.GVR)
			if err != nil {
				return "", err
			}
			if len(in.Namespaces) > 0 {
				gvr.Namespaced = true
			}
			items, err := in.list(ctx, s.k8s.Watcher, gvr)
			if err != nil {
				return "", err
			}
			page, next, err := listPage(items, in.Limit, in.Cursor, func(item types.CompactItem) string {
				return item.Namespace + "/" + item.Name
			})
			if err != nil {
				return "", err
			}
			out.Total, out.NextCursor = len(items), next
			out.Items = make([]any, len(page))
			for i, item := range page {
				out.Items[i] = resourceRow(item, gvr.String(), in.Detail)
			}
			return fmt.Sprintf("listed %d of %d %s items", len(page), len(items), gvr.String()), nil
		})
		return nil, out, err
	})

	// 3. k8s_get_resource (Secret .data/.stringData masked by default)
	type getResourceIn struct {
		ClusterID           string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		GVR                 string `json:"gvr" jsonschema:"Group/Version/Resource key (e.g. v1/pods, v1/secrets)"`
		Name                string `json:"name" jsonschema:"Resource name"`
		Namespace           string `json:"namespace,omitempty" jsonschema:"Resource namespace (omit for cluster-scoped resources)"`
		IncludeSecretValues bool   `json:"includeSecretValues,omitempty" jsonschema:"Set true to return unmasked Secret data/stringData values (default false)"`
	}
	type getResourceOut struct {
		Item   types.CompactItem `json:"item"`
		Object map[string]any    `json:"object"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_get_resource",
		Description: "Fetch a single Kubernetes resource by GVR and name. Secret .data/.stringData values are masked by default unless includeSecretValues is true.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in getResourceIn) (*sdk.CallToolResult, getResourceOut, error) {
		var out getResourceOut
		if s.k8s == nil || s.k8s.Watcher == nil {
			return nil, out, errors.New("kubernetes watch provider not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.GVR) == "" || strings.TrimSpace(in.Name) == "" {
			return nil, out, errors.New("clusterId, gvr, and name are required")
		}
		gvr, err := types.ParseGVR(in.GVR)
		if err != nil {
			return nil, out, err
		}
		if in.Namespace != "" {
			gvr.Namespaced = true
		}

		revealSecret := gvr.String() == "v1/secrets" && in.IncludeSecretValues
		fetchFn := func(ctx context.Context) (string, error) {
			u, getErr := s.k8s.Watcher.GetResource(ctx, in.ClusterID, gvr, in.Namespace, in.Name)
			if getErr != nil {
				return "", getErr
			}
			var cols []types.PrinterColumn
			if s.k8s.CRDs != nil {
				cols = s.k8s.CRDs.LookupPrinterColumns(in.ClusterID, gvr)
			}
			out.Item = watch.ProjectCompactItem(u, gvr, cols)
			if (gvr.String() == "v1/secrets" || strings.EqualFold(u.GetKind(), "Secret")) && !revealSecret {
				out.Item.Annotations = watch.StripSensitiveSecretAnnotations(out.Item.Annotations)
			}
			sanitized := cloneSanitizedObject(u, gvr, revealSecret)
			out.Object = sanitized
			if gvr.String() != "v1/secrets" || revealSecret {
				if rawBytes, mErr := json.Marshal(sanitized); mErr == nil {
					out.Item.Raw = rawBytes
				}
			}
			return fmt.Sprintf("fetched %s %s", gvr.String(), formatTargetLabel(in.Namespace, in.Name)), nil
		}

		if revealSecret {
			target := formatTargetLabel(in.Namespace, in.Name)
			meta := s.k8sApprovalMeta(
				ctx,
				in.ClusterID,
				fmt.Sprintf("Reveal Secret %s/%s values", in.Namespace, in.Name),
				fmt.Sprintf("Reveal unmasked Secret %s data/stringData on cluster %s", target, in.ClusterID),
				"",
			)
			_, err = s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_read_secret_values", meta, in, fetchFn)
			return nil, out, err
		}

		_, err = s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_get_resource", fmt.Sprintf("Get %s %s on %s", in.GVR, formatTargetLabel(in.Namespace, in.Name), in.ClusterID), in, fetchFn)
		return nil, out, err
	})

	// 4. k8s_get_pod_logs
	type getPodLogsIn struct {
		ClusterID string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		Namespace string `json:"namespace" jsonschema:"Pod namespace"`
		Pod       string `json:"pod" jsonschema:"Pod name"`
		Container string `json:"container,omitempty" jsonschema:"Optional container name"`
		TailLines int64  `json:"tailLines,omitempty" jsonschema:"Merged tail line count (default 50, max 500)"`
		Previous  bool   `json:"previous,omitempty" jsonschema:"Read logs from previously terminated container"`
	}
	type getPodLogsOut struct {
		Entries   []types.LogEntry `json:"entries"`
		TailLines int64            `json:"tailLines"`
		Truncated bool             `json:"truncated"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_get_pod_logs",
		Description: "Fetch a merged Pod log tail (up to 24 KiB of entries). Narrow by container for detail. Use previous for the last terminated instance.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in getPodLogsIn) (*sdk.CallToolResult, getPodLogsOut, error) {
		var out getPodLogsOut
		if scope := investigationFromContext(ctx); scope != nil && (scope.ClusterID != in.ClusterID || scope.Namespace != in.Namespace ||
			len(validation.IsDNS1123Subdomain(in.Pod)) != 0 || (in.Container != "" && len(validation.IsDNS1123Label(in.Container)) != 0)) {
			return nil, out, errInvestigationDenied
		}
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_get_pod_logs", fmt.Sprintf("Get logs for pod %s/%s", in.Namespace, in.Pod), in, func(ctx context.Context) (string, error) {
			if s.k8s == nil || s.k8s.Logs == nil {
				return "", errors.New("kubernetes log streamer not configured")
			}
			out.TailLines = logTailLimit(in.TailLines)
			// One extra line distinguishes an exact fit from a clipped tail.
			entries, err := s.k8s.Logs.FetchRecentLogs(ctx, in.ClusterID, in.Namespace, in.Pod, in.Container, out.TailLines+1, in.Previous)
			if err != nil {
				return "", err
			}
			out.Entries, out.Truncated = compactLogTail(entries, out.TailLines)
			return fmt.Sprintf("fetched %d log lines from %s/%s", len(out.Entries), in.Namespace, in.Pod), nil
		})
		return nil, out, err
	})

	// 5. k8s_get_events
	type getEventsIn struct {
		ClusterID   string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		Namespace   string `json:"namespace,omitempty" jsonschema:"Optional namespace filter"`
		ObjectName  string `json:"objectName,omitempty" jsonschema:"Optional involvedObject name filter"`
		OnlyWarning bool   `json:"onlyWarning,omitempty" jsonschema:"Return only Warning events"`
		Limit       int    `json:"limit,omitempty" jsonschema:"Page size (default 25, max 100)"`
		Cursor      string `json:"cursor,omitempty" jsonschema:"Previous nextCursor with the same filters"`
	}
	type getEventsOut struct {
		Events     []eventSummary `json:"events"`
		Total      int            `json:"total"`
		NextCursor string         `json:"nextCursor,omitempty"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_get_events",
		Description: "List recent event summaries newest first. For full details, call k8s_get_resource with gvr v1/events, namespace and event name.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in getEventsIn) (*sdk.CallToolResult, getEventsOut, error) {
		var out getEventsOut
		if scope := investigationFromContext(ctx); scope != nil && (scope.ClusterID != in.ClusterID || scope.Namespace != in.Namespace) {
			return nil, out, errInvestigationDenied
		}
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_get_events", fmt.Sprintf("Get events on cluster %s", in.ClusterID), in, func(ctx context.Context) (string, error) {
			if s.k8s == nil || s.k8s.Watcher == nil {
				return "", errors.New("kubernetes watch provider not configured")
			}
			if strings.TrimSpace(in.ClusterID) == "" {
				return "", errors.New("clusterId is required")
			}
			var nss []string
			if strings.TrimSpace(in.Namespace) != "" {
				nss = []string{strings.TrimSpace(in.Namespace)}
			}
			all, err := s.k8s.Watcher.ListResources(ctx, in.ClusterID, types.GVR{
				Version:    "v1",
				Resource:   "events",
				Namespaced: true,
			}, nss)
			if err != nil {
				return "", err
			}
			objNeedle := strings.ToLower(strings.TrimSpace(in.ObjectName))
			filtered := make([]eventSummary, 0, len(all))
			for _, ev := range all {
				if in.OnlyWarning && ev.Status != "Warning" {
					continue
				}
				if objNeedle != "" {
					inv, _ := ev.Summary["involvedObject"].(string)
					if !strings.Contains(strings.ToLower(inv), objNeedle) &&
						!strings.Contains(strings.ToLower(ev.Name), objNeedle) {
						continue
					}
				}
				filtered = append(filtered, summarizeEvent(ev))
			}
			out.Total = len(filtered)
			out.Events, out.NextCursor, err = listPage(filtered, in.Limit, in.Cursor, eventSummaryKey)
			if err != nil {
				return "", err
			}
			return fmt.Sprintf("fetched %d of %d events", len(out.Events), out.Total), nil
		})
		return nil, out, err
	})

	// 6. k8s_explain_crd
	type explainCRDIn struct {
		ClusterID string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		GVR       string `json:"gvr,omitempty" jsonschema:"Optional GVR (group/version/resource) or CRD name"`
		Kind      string `json:"kind,omitempty" jsonschema:"Optional CRD Kind name"`
	}
	type explainCRDOut struct {
		CRDs []types.CrdDescriptor `json:"crds"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_explain_crd",
		Description: "Inspect discovered CustomResourceDefinitions (group, version, plural, scope, shortNames, additionalPrinterColumns) on a cluster.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in explainCRDIn) (*sdk.CallToolResult, explainCRDOut, error) {
		var out explainCRDOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_explain_crd", fmt.Sprintf("Explain CRDs on cluster %s", in.ClusterID), in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.ClusterID) == "" {
				return "", errors.New("clusterId is required")
			}
			if s.k8s == nil || s.k8s.CRDs == nil {
				return "", errors.New("kubernetes CRD registry not configured")
			}
			rel := s.k8s.CRDs.MarkClusterInUse(in.ClusterID)
			defer rel()

			if strings.TrimSpace(in.GVR) != "" && strings.TrimSpace(in.Kind) == "" {
				if parsed, parseErr := types.ParseGVR(in.GVR); parseErr == nil {
					if d, ok := s.k8s.CRDs.LookupCRD(in.ClusterID, parsed); ok {
						out.CRDs = []types.CrdDescriptor{d}
						return fmt.Sprintf("explained CRD %s", d.Name), nil
					}
				}
			}

			all, err := s.k8s.CRDs.ListCRDs(ctx, in.ClusterID)
			if err != nil {
				return "", err
			}
			gvrNeedle := strings.ToLower(strings.TrimSpace(in.GVR))
			kindNeedle := strings.ToLower(strings.TrimSpace(in.Kind))
			matched := make([]types.CrdDescriptor, 0, len(all))
			for _, d := range all {
				crdGVR := strings.ToLower(d.Group + "/" + d.Version + "/" + d.Plural)
				if gvrNeedle != "" &&
					strings.ToLower(d.Name) != gvrNeedle &&
					crdGVR != gvrNeedle &&
					strings.ToLower(d.Plural) != gvrNeedle {
					continue
				}
				if kindNeedle != "" && strings.ToLower(d.Kind) != kindNeedle {
					continue
				}
				matched = append(matched, d)
			}
			out.CRDs = matched
			return fmt.Sprintf("explained %d CRDs", len(matched)), nil
		})
		return nil, out, err
	})

	// 7. k8s_get_metrics
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_get_metrics",
		Description: "Query CPU/Memory metrics for a cluster, node, or pod from Prometheus or metrics-server.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in types.MetricsQuery) (*sdk.CallToolResult, metrics.MetricsResult, error) {
		var out metrics.MetricsResult
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "k8s_get_metrics", fmt.Sprintf("Query %s metrics on cluster %s", in.Scope, in.ClusterID), in, func(ctx context.Context) (string, error) {
			if s.k8s == nil || s.k8s.Metrics == nil {
				return "", errors.New("kubernetes metrics provider not configured")
			}
			res, err := s.k8s.Metrics.Query(ctx, in)
			if err != nil {
				return "", err
			}
			out = res
			return fmt.Sprintf("metrics source=%s series=%d", res.Source, len(res.Series)), nil
		})
		return nil, out, err
	})
}

func (s *Server) registerK8sMutatingTools(srv *sdk.Server) {
	// 8. k8s_apply_yaml_diff
	type applyYamlDiffIn struct {
		ClusterID    string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		YAML         string `json:"yaml" jsonschema:"Kubernetes YAML manifest(s) to apply"`
		Namespace    string `json:"namespace,omitempty" jsonschema:"Default namespace when omitted"`
		FieldManager string `json:"fieldManager,omitempty" jsonschema:"Server-Side Apply field manager (default navis)"`
		Force        bool   `json:"force,omitempty" jsonschema:"Force ownership on SSA conflicts"`
	}
	type applyYamlDiffOut struct {
		Diff   types.SsaDiffResult     `json:"diff"`
		Result actions.ApplyYamlResult `json:"result"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_apply_yaml_diff",
		Description: "Preview a Server-Side Apply Dry-Run diff against live state and apply YAML manifests after human approval.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in applyYamlDiffIn) (*sdk.CallToolResult, applyYamlDiffOut, error) {
		if s.k8s == nil || s.k8s.Applier == nil {
			return nil, applyYamlDiffOut{}, errors.New("kubernetes applier not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.YAML) == "" {
			return nil, applyYamlDiffOut{}, errors.New("clusterId and yaml are required")
		}
		if ReadOnlyFromContext(ctx) {
			meta := s.k8sApprovalMeta(ctx, in.ClusterID, "Apply YAML manifest", fmt.Sprintf("Server-Side Apply on cluster %s", in.ClusterID), "")
			_, execErr := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_apply_yaml_diff", meta, map[string]any{"clusterId": in.ClusterID, "namespace": in.Namespace}, func(context.Context) (string, error) {
				return "", policy.ErrReadOnlySessionBlocked
			})
			return nil, applyYamlDiffOut{}, execErr
		}
		diffRes, err := s.k8s.Applier.SsaDiff(ctx, types.SsaDiffRequest{
			ClusterID:    in.ClusterID,
			YAML:         in.YAML,
			Namespace:    in.Namespace,
			FieldManager: in.FieldManager,
			Force:        in.Force,
		})
		if err != nil {
			return nil, applyYamlDiffOut{}, err
		}

		diffPreview := diffRes.UnifiedDiff
		if strings.TrimSpace(diffPreview) == "" {
			diffPreview = diffRes.AfterYAML
		}
		if len(diffRes.Conflicts) > 0 {
			diffPreview = "# SSA Conflicts:\n# - " + strings.Join(diffRes.Conflicts, "\n# - ") + "\n\n" + diffPreview
		}
		target := formatTargetLabel(diffRes.Namespace, diffRes.Name)
		if target == "" {
			target = "manifest"
		}
		title := fmt.Sprintf("Apply %s %s", strings.TrimSpace(diffRes.Kind), target)
		summary := fmt.Sprintf("Server-Side Apply %s on cluster %s (isNew=%v, conflicts=%d)", strings.TrimSpace(title), in.ClusterID, diffRes.IsNewResource, len(diffRes.Conflicts))

		out := applyYamlDiffOut{Diff: diffRes}
		ns := diffRes.Namespace
		if ns == "" {
			ns = in.Namespace
		}
		containsSecret := strings.EqualFold(diffRes.Kind, "Secret") ||
			strings.Contains(strings.ToLower(in.YAML), "kind: secret")
		sanitizedInput := struct {
			ClusterID      string `json:"clusterId"`
			Namespace      string `json:"namespace,omitempty"`
			ReleaseName    string `json:"releaseName,omitempty"`
			Kind           string `json:"kind,omitempty"`
			Name           string `json:"name,omitempty"`
			FieldManager   string `json:"fieldManager,omitempty"`
			Force          bool   `json:"force,omitempty"`
			YAMLBytes      int    `json:"yamlBytes"`
			ContainsSecret bool   `json:"containsSecret"`
		}{
			ClusterID:      in.ClusterID,
			Namespace:      ns,
			Kind:           diffRes.Kind,
			Name:           diffRes.Name,
			FieldManager:   in.FieldManager,
			Force:          in.Force,
			YAMLBytes:      len(in.YAML),
			ContainsSecret: containsSecret,
		}
		meta := s.k8sApprovalMeta(ctx, in.ClusterID, strings.TrimSpace(title), summary, diffPreview)
		_, execErr := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_apply_yaml_diff", meta, sanitizedInput, func(ctx context.Context) (string, error) {
			res, applyErr := s.k8s.Applier.ApplyYAML(ctx, types.ApplyYamlRequest{
				ClusterID:    in.ClusterID,
				YAML:         in.YAML,
				Namespace:    in.Namespace,
				FieldManager: in.FieldManager,
				Force:        in.Force,
			})
			out.Result = res
			if applyErr != nil {
				return "", applyErr
			}
			b, _ := json.Marshal(res)
			return string(b), nil
		})
		return nil, out, execErr
	})

	// 9. k8s_scale
	type scaleIn struct {
		ClusterID string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		GVR       string `json:"gvr,omitempty" jsonschema:"Workload GVR (default apps/v1/deployments)"`
		Namespace string `json:"namespace" jsonschema:"Workload namespace"`
		Name      string `json:"name" jsonschema:"Workload name"`
		Replicas  int32  `json:"replicas" jsonschema:"Desired replica count"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_scale",
		Description: "Scale a Kubernetes workload's replica count via its /scale subresource (requires human approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in scaleIn) (*sdk.CallToolResult, types.ActionResult, error) {
		if s.k8s == nil || s.k8s.Mutator == nil {
			return nil, types.ActionResult{}, errors.New("kubernetes mutator not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.Name) == "" {
			return nil, types.ActionResult{}, errors.New("clusterId and name are required")
		}
		gvrStr := strings.TrimSpace(in.GVR)
		if gvrStr == "" {
			gvrStr = "apps/v1/deployments"
		}
		currentReplicas := "?"
		if s.k8s.Watcher != nil {
			if gvr, err := types.ParseGVR(gvrStr); err == nil {
				if u, getErr := s.k8s.Watcher.GetResource(ctx, in.ClusterID, gvr, in.Namespace, in.Name); getErr == nil && u != nil {
					if r, found, _ := unstructured.NestedInt64(u.Object, "spec", "replicas"); found {
						currentReplicas = fmt.Sprintf("%d", r)
					}
				}
			}
		}
		target := formatTargetLabel(in.Namespace, in.Name)
		diffPreview := fmt.Sprintf("--- %s/%s\n+++ %s/%s\n- spec.replicas: %s\n+ spec.replicas: %d\n", gvrStr, target, gvrStr, target, currentReplicas, in.Replicas)
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Scale %s to %d replicas", target, in.Replicas),
			fmt.Sprintf("Scale %s %s from %s to %d replicas on cluster %s", gvrStr, target, currentReplicas, in.Replicas, in.ClusterID),
			diffPreview,
		)
		var out types.ActionResult
		replicas := in.Replicas
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_scale", meta, in, func(ctx context.Context) (string, error) {
			res, execErr := s.k8s.Mutator.Scale(ctx, types.ActionRequest{
				ClusterID: in.ClusterID,
				Action:    "scale",
				GVR:       gvrStr,
				Namespace: in.Namespace,
				Name:      in.Name,
				Replicas:  &replicas,
			})
			out = res
			if execErr != nil {
				return "", execErr
			}
			return res.Message, nil
		})
		return nil, out, err
	})

	// 10. k8s_rollout_restart
	type rolloutRestartIn struct {
		ClusterID string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		GVR       string `json:"gvr,omitempty" jsonschema:"Workload GVR (default apps/v1/deployments)"`
		Namespace string `json:"namespace" jsonschema:"Workload namespace"`
		Name      string `json:"name" jsonschema:"Workload name"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_rollout_restart",
		Description: "Trigger a rolling restart on a Deployment, StatefulSet, or DaemonSet (requires human approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in rolloutRestartIn) (*sdk.CallToolResult, types.ActionResult, error) {
		if s.k8s == nil || s.k8s.Mutator == nil {
			return nil, types.ActionResult{}, errors.New("kubernetes mutator not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.Name) == "" {
			return nil, types.ActionResult{}, errors.New("clusterId and name are required")
		}
		gvrStr := strings.TrimSpace(in.GVR)
		if gvrStr == "" {
			gvrStr = "apps/v1/deployments"
		}
		target := formatTargetLabel(in.Namespace, in.Name)
		diffPreview := fmt.Sprintf("--- %s/%s\n+++ %s/%s\n+ spec.template.metadata.annotations[\"kubectl.kubernetes.io/restartedAt\"]: <now>\n", gvrStr, target, gvrStr, target)
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Rollout restart %s", target),
			fmt.Sprintf("Trigger rolling restart of %s %s on cluster %s", gvrStr, target, in.ClusterID),
			diffPreview,
		)
		var out types.ActionResult
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_rollout_restart", meta, in, func(ctx context.Context) (string, error) {
			res, execErr := s.k8s.Mutator.RolloutRestart(ctx, types.ActionRequest{
				ClusterID: in.ClusterID,
				Action:    "restart",
				GVR:       gvrStr,
				Namespace: in.Namespace,
				Name:      in.Name,
			})
			out = res
			if execErr != nil {
				return "", execErr
			}
			return res.Message, nil
		})
		return nil, out, err
	})

	// 11. k8s_cordon
	type cordonIn struct {
		ClusterID string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		NodeName  string `json:"nodeName" jsonschema:"Node name"`
		Uncordon  bool   `json:"uncordon,omitempty" jsonschema:"Set true to uncordon instead of cordon"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_cordon",
		Description: "Cordon (or uncordon) a Kubernetes Node to control pod scheduling (requires human approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in cordonIn) (*sdk.CallToolResult, types.ActionResult, error) {
		if s.k8s == nil || s.k8s.Mutator == nil {
			return nil, types.ActionResult{}, errors.New("kubernetes mutator not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.NodeName) == "" {
			return nil, types.ActionResult{}, errors.New("clusterId and nodeName are required")
		}
		action := "cordon"
		title := fmt.Sprintf("Cordon node %s", in.NodeName)
		diffPreview := fmt.Sprintf("--- v1/nodes/%s\n+++ v1/nodes/%s\n- spec.unschedulable: false\n+ spec.unschedulable: true\n", in.NodeName, in.NodeName)
		if in.Uncordon {
			action = "uncordon"
			title = fmt.Sprintf("Uncordon node %s", in.NodeName)
			diffPreview = fmt.Sprintf("--- v1/nodes/%s\n+++ v1/nodes/%s\n- spec.unschedulable: true\n+ spec.unschedulable: false\n", in.NodeName, in.NodeName)
		}
		meta := s.k8sApprovalMeta(ctx, in.ClusterID, title, fmt.Sprintf("%s on cluster %s", title, in.ClusterID), diffPreview)
		var out types.ActionResult
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_cordon", meta, in, func(ctx context.Context) (string, error) {
			res, execErr := s.k8s.Mutator.Execute(ctx, types.ActionRequest{
				ClusterID: in.ClusterID,
				Action:    action,
				GVR:       "v1/nodes",
				Name:      in.NodeName,
			})
			out = res
			if execErr != nil {
				return "", execErr
			}
			return res.Message, nil
		})
		return nil, out, err
	})

	// 12. k8s_helm_upgrade
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_helm_upgrade",
		Description: "Preview rendered manifest diff and upgrade a Helm release after human approval.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in types.HelmUpgradeRequest) (*sdk.CallToolResult, types.HelmRelease, error) {
		if s.k8s == nil || s.k8s.Helm == nil {
			return nil, types.HelmRelease{}, errors.New("kubernetes helm client not configured")
		}
		if err := helm.ValidateUntrustedHelmUpgradeInput(in); err != nil {
			return nil, types.HelmRelease{}, err
		}
		if ReadOnlyFromContext(ctx) {
			meta := s.k8sApprovalMeta(ctx, in.ClusterID, fmt.Sprintf("Helm upgrade %s/%s (%s)", in.Namespace, in.ReleaseName, in.Chart), fmt.Sprintf("Upgrade Helm release %s/%s on cluster %s", in.Namespace, in.ReleaseName, in.ClusterID), "")
			_, execErr := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_helm_upgrade", meta, map[string]any{"clusterId": in.ClusterID, "namespace": in.Namespace, "releaseName": in.ReleaseName}, func(context.Context) (string, error) {
				return "", policy.ErrReadOnlySessionBlocked
			})
			return nil, types.HelmRelease{}, execErr
		}
		diff, err := s.k8s.Helm.PreviewUpgradeDiff(ctx, in)
		if err != nil {
			return nil, types.HelmRelease{}, err
		}
		if strings.TrimSpace(diff) == "" {
			diff = fmt.Sprintf("Helm upgrade %s/%s -> chart=%s version=%s (valuesBytes=%d)", in.Namespace, in.ReleaseName, in.Chart, in.Version, len(in.ValuesYAML))
		}
		containsSecret := strings.Contains(diff, "<REDACTED>") ||
			strings.Contains(strings.ToLower(in.ValuesYAML), "secret") ||
			strings.Contains(strings.ToLower(in.ValuesYAML), "password")
		sanitizedInput := struct {
			ClusterID      string `json:"clusterId"`
			Namespace      string `json:"namespace"`
			ReleaseName    string `json:"releaseName"`
			Chart          string `json:"chart"`
			Version        string `json:"version,omitempty"`
			YAMLBytes      int    `json:"yamlBytes"`
			ContainsSecret bool   `json:"containsSecret"`
		}{
			ClusterID:      in.ClusterID,
			Namespace:      in.Namespace,
			ReleaseName:    in.ReleaseName,
			Chart:          in.Chart,
			Version:        in.Version,
			YAMLBytes:      len(in.ValuesYAML),
			ContainsSecret: containsSecret,
		}
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Helm upgrade %s/%s (%s)", in.Namespace, in.ReleaseName, in.Chart),
			fmt.Sprintf("Upgrade Helm release %s/%s to chart %s on cluster %s", in.Namespace, in.ReleaseName, in.Chart, in.ClusterID),
			diff,
		)
		var out types.HelmRelease
		_, execErr := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_helm_upgrade", meta, sanitizedInput, func(ctx context.Context) (string, error) {
			rel, upgErr := s.k8s.Helm.UpgradeRelease(ctx, in)
			if upgErr != nil {
				return "", upgErr
			}
			out = rel
			return fmt.Sprintf("upgraded helm release %s/%s rev=%d", rel.Namespace, rel.Name, rel.Revision), nil
		})
		return nil, out, execErr
	})
}

func (s *Server) registerK8sDestructiveTools(srv *sdk.Server) {
	// 13. k8s_delete_resource
	type deleteResourceIn struct {
		ClusterID          string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		GVR                string `json:"gvr" jsonschema:"Group/Version/Resource key"`
		Name               string `json:"name" jsonschema:"Resource name"`
		Namespace          string `json:"namespace,omitempty" jsonschema:"Resource namespace"`
		Force              bool   `json:"force,omitempty" jsonschema:"Force immediate deletion (gracePeriodSeconds=0)"`
		GracePeriodSeconds *int64 `json:"gracePeriodSeconds,omitempty" jsonschema:"Optional grace period in seconds"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_delete_resource",
		Description: "Delete a Kubernetes resource (destructive; requires explicit per-call approval; allow_always is forbidden).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true)},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in deleteResourceIn) (*sdk.CallToolResult, types.ActionResult, error) {
		if s.k8s == nil || s.k8s.Mutator == nil {
			return nil, types.ActionResult{}, errors.New("kubernetes mutator not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.GVR) == "" || strings.TrimSpace(in.Name) == "" {
			return nil, types.ActionResult{}, errors.New("clusterId, gvr, and name are required")
		}
		gvr, err := types.ParseGVR(in.GVR)
		if err != nil {
			return nil, types.ActionResult{}, err
		}
		if in.Namespace != "" {
			gvr.Namespaced = true
		}
		target := formatTargetLabel(in.Namespace, in.Name)
		diffPreview := fmt.Sprintf("--- %s/%s\n+++ /dev/null\n- delete %s %s (force=%v)\n", gvr.String(), target, gvr.String(), target, in.Force)
		if s.k8s.Watcher != nil {
			if u, getErr := s.k8s.Watcher.GetResource(ctx, in.ClusterID, gvr, in.Namespace, in.Name); getErr == nil && u != nil {
				sanitized := cloneSanitizedObject(u, gvr, false)
				if yBytes, yErr := sigsyaml.Marshal(sanitized); yErr == nil {
					diffPreview = actions.GenerateUnifiedDiff(strings.TrimSpace(string(yBytes)), "", gvr.String()+"/"+target)
				}
			}
		}
		action := "delete"
		if in.Force {
			action = "force_delete"
		}
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Delete %s %s", gvr.Resource, target),
			fmt.Sprintf("%s %s %s on cluster %s", strings.ToUpper(action), gvr.String(), target, in.ClusterID),
			diffPreview,
		)
		var out types.ActionResult
		_, execErr := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_delete_resource", meta, in, func(ctx context.Context) (string, error) {
			res, delErr := s.k8s.Mutator.Execute(ctx, types.ActionRequest{
				ClusterID:          in.ClusterID,
				Action:             action,
				GVR:                in.GVR,
				Namespace:          in.Namespace,
				Name:               in.Name,
				Force:              in.Force,
				GracePeriodSeconds: in.GracePeriodSeconds,
			})
			out = res
			if delErr != nil {
				return "", delErr
			}
			return res.Message, nil
		})
		return nil, out, execErr
	})

	// 14. k8s_drain_node
	type drainNodeIn struct {
		ClusterID          string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		NodeName           string `json:"nodeName" jsonschema:"Node name to drain"`
		IgnoreDaemonSets   bool   `json:"ignoreDaemonSets,omitempty" jsonschema:"Ignore DaemonSet pods"`
		DeleteEmptyDirData bool   `json:"deleteEmptyDirData,omitempty" jsonschema:"Evict pods with emptyDir volumes"`
		Force              bool   `json:"force,omitempty" jsonschema:"Force drain"`
		GracePeriodSeconds *int64 `json:"gracePeriodSeconds,omitempty" jsonschema:"Optional pod eviction grace period"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_drain_node",
		Description: "Cordon a Node and evict its Pods respecting PodDisruptionBudgets (destructive; requires explicit per-call approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true)},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in drainNodeIn) (*sdk.CallToolResult, types.ActionResult, error) {
		if s.k8s == nil || s.k8s.Mutator == nil {
			return nil, types.ActionResult{}, errors.New("kubernetes mutator not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.NodeName) == "" {
			return nil, types.ActionResult{}, errors.New("clusterId and nodeName are required")
		}
		var podLines []string
		if s.k8s.Clusters != nil {
			rel := s.k8s.Clusters.MarkClusterUsed(in.ClusterID)
			if _, cs, _, cfgErr := s.k8s.Clusters.GetClusterConfig(ctx, in.ClusterID); cfgErr == nil && cs != nil {
				if pods, pErr := cs.CoreV1().Pods("").List(ctx, metav1.ListOptions{FieldSelector: "spec.nodeName=" + in.NodeName}); pErr == nil {
					for _, p := range pods.Items {
						podLines = append(podLines, fmt.Sprintf("- evict pod %s/%s", p.Namespace, p.Name))
					}
				}
			}
			rel()
		}
		diffPreview := fmt.Sprintf("--- v1/nodes/%s\n+++ v1/nodes/%s\n+ spec.unschedulable: true\n", in.NodeName, in.NodeName)
		if len(podLines) > 0 {
			diffPreview += strings.Join(podLines, "\n") + "\n"
		}
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Drain node %s", in.NodeName),
			fmt.Sprintf("Cordon and drain node %s on cluster %s (ignoreDaemonSets=%v, deleteEmptyDirData=%v)", in.NodeName, in.ClusterID, in.IgnoreDaemonSets, in.DeleteEmptyDirData),
			diffPreview,
		)
		var out types.ActionResult
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_drain_node", meta, in, func(ctx context.Context) (string, error) {
			res, drainErr := s.k8s.Mutator.Drain(ctx, types.ActionRequest{
				ClusterID:          in.ClusterID,
				Action:             "drain",
				GVR:                "v1/nodes",
				Name:               in.NodeName,
				IgnoreDaemonSets:   in.IgnoreDaemonSets,
				DeleteEmptyDirData: in.DeleteEmptyDirData,
				Force:              in.Force,
				GracePeriodSeconds: in.GracePeriodSeconds,
			})
			out = res
			if drainErr != nil {
				return "", drainErr
			}
			return res.Message, nil
		})
		return nil, out, err
	})

	// 15. k8s_exec_command
	type execCommandIn struct {
		ClusterID string   `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		Namespace string   `json:"namespace" jsonschema:"Pod namespace"`
		Pod       string   `json:"pod" jsonschema:"Pod name"`
		Container string   `json:"container,omitempty" jsonschema:"Optional container name"`
		Command   []string `json:"command" jsonschema:"Command and arguments to execute inside the container"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_exec_command",
		Description: "Execute a non-interactive command inside a Pod container (destructive; requires explicit per-call approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true)},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in execCommandIn) (*sdk.CallToolResult, stream.ExecResult, error) {
		if s.k8s == nil || s.k8s.Exec == nil {
			return nil, stream.ExecResult{}, errors.New("kubernetes exec manager not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.Namespace) == "" || strings.TrimSpace(in.Pod) == "" || len(in.Command) == 0 {
			return nil, stream.ExecResult{}, errors.New("clusterId, namespace, pod, and command are required")
		}
		cmdPreview := fmt.Sprintf("$ kubectl exec -n %s %s", in.Namespace, in.Pod)
		if strings.TrimSpace(in.Container) != "" {
			cmdPreview += " -c " + strings.TrimSpace(in.Container)
		}
		cmdPreview += " -- " + strings.Join(in.Command, " ")

		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Exec in %s/%s", in.Namespace, in.Pod),
			fmt.Sprintf("Execute command in %s/%s on cluster %s", in.Namespace, in.Pod, in.ClusterID),
			cmdPreview,
		)
		var out stream.ExecResult
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_exec_command", meta, in, func(ctx context.Context) (string, error) {
			res, execErr := s.k8s.Exec.RunExecCommand(ctx, in.ClusterID, in.Namespace, in.Pod, in.Container, in.Command)
			out = res
			if execErr != nil {
				return "", execErr
			}
			return fmt.Sprintf("exitCode=%d stdoutBytes=%d stderrBytes=%d", res.ExitCode, len(res.Stdout), len(res.Stderr)), nil
		})
		return nil, out, err
	})

	// 16. k8s_helm_uninstall
	type helmUninstallIn struct {
		ClusterID   string `json:"clusterId" jsonschema:"Target Kubernetes cluster ID"`
		Namespace   string `json:"namespace" jsonschema:"Release namespace"`
		ReleaseName string `json:"releaseName" jsonschema:"Helm release name"`
	}
	type helmUninstallOut struct {
		OK   bool   `json:"ok"`
		Info string `json:"info,omitempty"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "k8s_helm_uninstall",
		Description: "Uninstall a Helm release from a cluster (destructive; requires explicit per-call approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false, DestructiveHint: boolPtr(true)},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in helmUninstallIn) (*sdk.CallToolResult, helmUninstallOut, error) {
		if s.k8s == nil || s.k8s.Helm == nil {
			return nil, helmUninstallOut{}, errors.New("kubernetes helm client not configured")
		}
		if strings.TrimSpace(in.ClusterID) == "" || strings.TrimSpace(in.Namespace) == "" || strings.TrimSpace(in.ReleaseName) == "" {
			return nil, helmUninstallOut{}, errors.New("clusterId, namespace, and releaseName are required")
		}
		diffPreview := fmt.Sprintf("--- helm/%s/%s\n+++ /dev/null\n- uninstall release %s/%s\n", in.Namespace, in.ReleaseName, in.Namespace, in.ReleaseName)
		var manifestBytes int
		var containsSecret bool
		if det, detErr := s.k8s.Helm.GetReleaseDetail(ctx, in.ClusterID, in.Namespace, in.ReleaseName); detErr == nil && strings.TrimSpace(det.Manifest) != "" {
			manifestBytes = len(det.Manifest)
			manifest := helm.RedactManifestSecrets(det.Manifest)
			containsSecret = strings.Contains(manifest, "<REDACTED>") || strings.Contains(strings.ToLower(det.Manifest), "kind: secret")
			if len(manifest) > 12*1024 {
				manifest = manifest[:12*1024] + "\n# ...(truncated)"
			}
			diffPreview = actions.GenerateUnifiedDiff(manifest, "", fmt.Sprintf("helm/%s/%s", in.Namespace, in.ReleaseName))
		}
		sanitizedInput := struct {
			ClusterID      string `json:"clusterId"`
			Namespace      string `json:"namespace"`
			ReleaseName    string `json:"releaseName"`
			YAMLBytes      int    `json:"yamlBytes"`
			ContainsSecret bool   `json:"containsSecret"`
		}{
			ClusterID:      in.ClusterID,
			Namespace:      in.Namespace,
			ReleaseName:    in.ReleaseName,
			YAMLBytes:      manifestBytes,
			ContainsSecret: containsSecret,
		}
		meta := s.k8sApprovalMeta(
			ctx,
			in.ClusterID,
			fmt.Sprintf("Helm uninstall %s/%s", in.Namespace, in.ReleaseName),
			fmt.Sprintf("Uninstall Helm release %s/%s on cluster %s", in.Namespace, in.ReleaseName, in.ClusterID),
			diffPreview,
		)
		var out helmUninstallOut
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "k8s_helm_uninstall", meta, sanitizedInput, func(ctx context.Context) (string, error) {
			info, unErr := s.k8s.Helm.UninstallRelease(ctx, in.ClusterID, in.Namespace, in.ReleaseName)
			if unErr != nil {
				return "", unErr
			}
			out = helmUninstallOut{OK: true, Info: info}
			return fmt.Sprintf("uninstalled helm release %s/%s", in.Namespace, in.ReleaseName), nil
		})
		return nil, out, err
	})
}

func cloneSanitizedObject(u *unstructured.Unstructured, gvr types.GVR, includeSecretValues bool) map[string]any {
	if u == nil {
		return map[string]any{}
	}
	cp := u.DeepCopy().Object
	isSecret := strings.EqualFold(u.GetKind(), "Secret") || gvr.String() == "v1/secrets"
	if metaMap, ok := cp["metadata"].(map[string]any); ok {
		delete(metaMap, "managedFields")
		if annMap, ok := metaMap["annotations"].(map[string]any); ok {
			delete(annMap, "kubectl.kubernetes.io/last-applied-configuration")
			if isSecret && !includeSecretValues {
				for k := range annMap {
					if watch.IsSensitiveSecretAnnotation(k) {
						delete(annMap, k)
					}
				}
			}
		}
	}
	if isSecret && !includeSecretValues {
		for _, field := range []string{"data", "stringData"} {
			if secMap, ok := cp[field].(map[string]any); ok {
				masked := make(map[string]any, len(secMap))
				for k := range secMap {
					masked[k] = "[REDACTED]"
				}
				cp[field] = masked
			}
		}
	}
	return cp
}

func formatTargetLabel(namespace, name string) string {
	ns := strings.TrimSpace(namespace)
	n := strings.TrimSpace(name)
	if ns == "" {
		return n
	}
	if n == "" {
		return ns
	}
	return ns + "/" + n
}

func boolPtr(b bool) *bool {
	return &b
}
