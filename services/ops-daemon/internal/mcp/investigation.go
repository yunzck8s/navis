package mcp

import (
	"context"
	"errors"
	"slices"
	"strings"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"k8s.io/apimachinery/pkg/util/validation"
)

// InvestigationScope is issued by the control plane, never by MCP arguments.
// An explicit empty tool list permits model inference without MCP access.
type InvestigationScope struct {
	ClusterID string   `json:"clusterId"`
	Namespace string   `json:"namespace"`
	Tools     []string `json:"tools"`
}

func (s InvestigationScope) Valid() bool {
	if s.ClusterID == "" || strings.TrimSpace(s.ClusterID) != s.ClusterID || strings.Contains(s.ClusterID, "*") ||
		len(validation.IsDNS1123Label(s.Namespace)) != 0 || s.Tools == nil || len(s.Tools) > 3 {
		return false
	}
	for i, tool := range s.Tools {
		if slices.Contains(s.Tools[:i], tool) {
			return false
		}
		switch tool {
		case "k8s_list_resources", "k8s_get_events", "k8s_get_pod_logs":
		default:
			return false
		}
	}
	return true
}

type investigationKey struct{}

func investigationFromContext(ctx context.Context) *InvestigationScope {
	scope, _ := ctx.Value(investigationKey{}).(*InvestigationScope)
	return scope
}

var errInvestigationDenied = errors.New("mcp: outside investigation scope")

// Check the tool name before dispatch. Target checks run on the exact typed
// values passed to Kubernetes, after the SDK has decoded the arguments.
func restrictInvestigation(next sdk.MethodHandler) sdk.MethodHandler {
	return func(ctx context.Context, method string, req sdk.Request) (sdk.Result, error) {
		scope := investigationFromContext(ctx)
		if scope == nil {
			return next(ctx, method, req)
		}
		switch method {
		case "tools/call":
			call, ok := req.(*sdk.CallToolRequest)
			if !ok || call.Params == nil || !slices.Contains(scope.Tools, call.Params.Name) {
				return nil, errInvestigationDenied
			}
		case "tools/list":
			result, err := next(ctx, method, req)
			if err != nil {
				return nil, err
			}
			page, ok := result.(*sdk.ListToolsResult)
			if !ok || page == nil {
				return nil, errInvestigationDenied
			}
			filtered := &sdk.ListToolsResult{NextCursor: page.NextCursor, Tools: []*sdk.Tool{}}
			for _, tool := range page.Tools {
				if slices.Contains(scope.Tools, tool.Name) {
					filtered.Tools = append(filtered.Tools, tool)
				}
			}
			return filtered, nil
		}
		return next(ctx, method, req)
	}
}

func (s InvestigationScope) allowsList(in resourceListRequest) bool {
	if s.ClusterID != in.ClusterID || len(in.Namespaces) != 1 || in.Namespaces[0] != s.Namespace ||
		(in.Detail != "" && in.Detail != "summary") {
		return false
	}
	switch in.GVR {
	case "v1/pods", "v1/services", "discovery.k8s.io/v1/endpointslices", "apps/v1/deployments", "apps/v1/replicasets",
		"apps/v1/statefulsets", "apps/v1/daemonsets", "batch/v1/jobs", "batch/v1/cronjobs":
		return true
	}
	return false
}
