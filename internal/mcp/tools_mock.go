package mcp

import (
	"context"
	"fmt"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type listPodsInput struct {
	Namespace string `json:"namespace,omitempty" jsonschema:"Kubernetes namespace; defaults to 'default'"`
}

// Pod is a minimal pod summary.
type Pod struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Restarts int    `json:"restarts"`
	Age      string `json:"age"`
}

type listPodsOutput struct {
	Namespace string `json:"namespace"`
	Pods      []Pod  `json:"pods"`
}

// registerMockTools adds Phase 0 placeholder tools used to prove the
// harness ↔ MCP loop before real Kubernetes tools land (#22).
func registerMockTools(s *sdk.Server) {
	sdk.AddTool(s, &sdk.Tool{
		Name:        "mock_list_pods",
		Description: "List pods in a namespace of the currently selected cluster (Phase 0 mock data).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(_ context.Context, _ *sdk.CallToolRequest, in listPodsInput) (*sdk.CallToolResult, listPodsOutput, error) {
		ns := in.Namespace
		if ns == "" {
			ns = "default"
		}
		return nil, listPodsOutput{Namespace: ns, Pods: mockPods(ns)}, nil
	})
}

func mockPods(ns string) []Pod {
	return []Pod{
		{Name: fmt.Sprintf("api-7f9c-%s-x2k4p", ns), Status: "Running", Restarts: 0, Age: "3d"},
		{Name: fmt.Sprintf("worker-5d8b-%s-q9w1z", ns), Status: "CrashLoopBackOff", Restarts: 17, Age: "52m"},
		{Name: fmt.Sprintf("redis-0-%s", ns), Status: "Running", Restarts: 1, Age: "12d"},
	}
}
