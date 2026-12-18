package mcp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func invokeMCPWithToken(
	t *testing.T,
	handler http.Handler,
	bearerToken string,
	sessionHeader string,
	protocolVersion string,
	method string,
	params map[string]any,
) (int, map[string]any, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  method,
		"params":  params,
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(body))
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if sessionHeader != "" {
		req.Header.Set(mcp.SessionIDHeader, sessionHeader)
	}
	if protocolVersion != "" {
		req.Header.Set("MCP-Protocol-Version", protocolVersion)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var out map[string]any
	_ = decodeMCPHTTPResponse(rec.Header().Get("Content-Type"), rec.Body.Bytes(), &out)
	return rec.Code, out, rec.Body.String()
}

func TestR02K8sProdIsolationAndMetadataLookupFailure(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	st, err := store.Open(filepath.Join(tmp, "k8s-r02.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()

	wsDir := filepath.Join(tmp, "ws-r02")
	_ = os.MkdirAll(wsDir, 0o755)
	if err := st.RegisterSessionIdentity(ctx, "sess-k8s-r02", wsDir, false); err != nil {
		t.Fatal(err)
	}

	bus := eventbus.New()
	state := &mockK8sState{cmData: map[string]any{"k": "v"}, replicas: 2}
	apiSrv := startMockK8sAPIServer(t, state)

	homeDir := filepath.Join(tmp, "home")
	kubeDir := filepath.Join(homeDir, ".kube")
	_ = os.MkdirAll(kubeDir, 0o755)
	cfgPath := filepath.Join(kubeDir, "config")
	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: dev-a-c
  cluster:
    server: %s
- name: dev-b-c
  cluster:
    server: %s
- name: prod-c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: dev-cluster-a
  context:
    cluster: dev-a-c
    user: u
- name: dev-cluster-b
  context:
    cluster: dev-b-c
    user: u
- name: prod-cluster
  context:
    cluster: prod-c
    user: u
current-context: dev-cluster-a
`, apiSrv.URL, apiSrv.URL, apiSrv.URL)
	if err := os.WriteFile(cfgPath, []byte(kubeYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	kc := kubeconfig.NewManager(st, bus, kubeconfig.Options{HomeDir: homeDir, DisableEnvDiscovery: true})
	if err := kc.Rescan(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = kc.Close() })

	clMgr := cluster.NewManager(st, kc, bus, cluster.Options{})
	if err := clMgr.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = clMgr.Close() })

	devA := kubeconfig.ComputeClusterID(cfgPath, "dev-cluster-a")
	devB := kubeconfig.ComputeClusterID(cfgPath, "dev-cluster-b")
	prodID := kubeconfig.ComputeClusterID(cfgPath, "prod-cluster")
	for _, id := range []string{devA, devB, prodID} {
		if _, err := clMgr.Connect(ctx, id); err != nil {
			t.Fatalf("Connect(%s): %v", id, err)
		}
	}
	// Also tag prodID with explicit customLabels["env"]="prod".
	prodLabels := map[string]string{"env": "prod"}
	if _, err := st.UpdateK8sClusterPrefs(ctx, prodID, store.K8sClusterPrefsUpdate{CustomLabels: &prodLabels}); err != nil {
		t.Fatal(err)
	}

	crdReg := watch.NewCRDRegistry(clMgr, watch.CRDOptions{})
	t.Cleanup(func() { _ = crdReg.Close() })
	mux := watch.NewMultiplexer(clMgr, crdReg, watch.Options{})
	t.Cleanup(func() { _ = mux.Close() })

	gate := policy.NewApprovalGate(st, bus, 5*time.Second)
	mcpSrv := mcp.New("0.2.0", "mcp-secret", tmp, st, gate, mcp.WithK8s(mcp.K8sServices{
		Clusters: clMgr,
		Watcher:  mux,
		CRDs:     crdReg,
		Logs:     stream.NewLogStreamer(clMgr),
		Exec:     stream.NewExecManager(clMgr),
		Mutator:  actions.NewMutator(clMgr),
		Applier:  actions.NewApplier(clMgr),
		Helm:     helm.NewClient(clMgr),
		Metrics:  metrics.NewProvider(clMgr),
	}))
	handler := mcpSrv.Handler()

	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	callScale := func(clusterID string, replicas int) map[string]any {
		_, body, _ := invokeMCPWithToken(t, handler, "mcp-secret", "sess-k8s-r02", "", "tools/call", map[string]any{
			"name": "k8s_scale",
			"arguments": map[string]any{
				"clusterId": clusterID,
				"namespace": "default",
				"name":      "web",
				"replicas":  replicas,
			},
		})
		return body
	}

	// 1. Dev-A: approve with allow_always.
	doneA1 := make(chan map[string]any, 1)
	go func() { doneA1 <- callScale(devA, 3) }()
	aprA1 := waitApprovalEvent(t, evCh)
	if aprA1.TargetScope != "k8s:"+devA || aprA1.IsProdTarget || aprA1.RiskLevel != policy.RiskMutating {
		t.Fatalf("unexpected Dev-A approval: %+v", aprA1)
	}
	if _, err := gate.Decide(ctx, aprA1.ID, policy.DecisionAllowAlways, "allow dev-a"); err != nil {
		t.Fatalf("Decide allow_always Dev-A: %v", err)
	}
	<-doneA1

	// 2. Dev-A #2: auto-allowed from cache without prompt.
	resA2 := callScale(devA, 4)
	if raw, _ := json.Marshal(resA2); !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("expected Dev-A #2 auto-allow, got %s", raw)
	}

	// 3. Dev-B (same session!): MUST prompt!
	doneB := make(chan map[string]any, 1)
	go func() { doneB <- callScale(devB, 2) }()
	aprB := waitApprovalEvent(t, evCh)
	if aprB.TargetScope != "k8s:"+devB {
		t.Fatalf("expected prompt for Dev-B, got %+v", aprB)
	}
	_, _ = gate.Decide(ctx, aprB.ID, policy.DecisionAllow, "allow once dev-b")
	<-doneB

	// 4. PROD #1: MUST prompt, elevated to RiskDestructive, REJECT allow_always!
	doneP1 := make(chan map[string]any, 1)
	go func() { doneP1 <- callScale(prodID, 5) }()
	aprP1 := waitApprovalEvent(t, evCh)
	if !aprP1.IsProdTarget || aprP1.RiskLevel != policy.RiskDestructive {
		t.Fatalf("PROD k8s_scale must be IsProdTarget=true & RiskDestructive, got %+v", aprP1)
	}
	if _, err := gate.Decide(ctx, aprP1.ID, policy.DecisionAllowAlways, "try prod always"); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on PROD k8s_scale, got %v", err)
	}
	_, _ = gate.Decide(ctx, aprP1.ID, policy.DecisionAllow, "allow prod #1")
	<-doneP1

	// 5. PROD #2: MUST prompt again!
	doneP2 := make(chan map[string]any, 1)
	go func() { doneP2 <- callScale(prodID, 6) }()
	aprP2 := waitApprovalEvent(t, evCh)
	_, _ = gate.Decide(ctx, aprP2.ID, policy.DecisionDeny, "reject prod #2")
	respP2 := <-doneP2
	if raw, _ := json.Marshal(respP2); !strings.Contains(string(raw), "denied") {
		t.Fatalf("expected PROD #2 denied, got %s", raw)
	}

	// 6. Unknown/missing cluster ID (metadata lookup failure): MUST fail-closed (EnvUnverified=true, allow_always rejected)!
	doneUnk := make(chan map[string]any, 1)
	go func() { doneUnk <- callScale("nonexistent-cluster-id", 1) }()
	aprUnk := waitApprovalEvent(t, evCh)
	if !aprUnk.EnvUnverified {
		t.Fatalf("expected EnvUnverified=true when cluster metadata is missing, got %+v", aprUnk)
	}
	if _, err := gate.Decide(ctx, aprUnk.ID, policy.DecisionAllowAlways, "try always on unknown"); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on unverified cluster, got %v", err)
	}
	_, _ = gate.Decide(ctx, aprUnk.ID, policy.DecisionDeny, "deny unknown")
	<-doneUnk
}

func TestR02SSHProdIsolationAndMetadataLookupFailure(t *testing.T) {
	srv, st, gate, bus, _, _, _ := setupSSHMCPTestEnv(t)
	ctx := context.Background()

	// Seed a second dev host "dev-2" alongside "dev-1" and "prod-1".
	if err := st.UpsertSSHHost(ctx, store.SSHHost{
		ID: "dev-2", Title: "dev-worker", Host: "10.0.1.11", Port: 22, Username: "ops",
		AuthType: "password", EnvTag: "dev",
	}, false); err != nil {
		t.Fatal(err)
	}

	handler := srv.Handler()
	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	callRestart := func(hostID string) map[string]any {
		_, body, _ := invokeMCPWithToken(t, handler, "mcp-secret", "sess-ssh", "", "tools/call", map[string]any{
			"name": "ssh_systemd_reload_or_restart",
			"arguments": map[string]any{
				"hostId": hostID,
				"unit":   "nginx.service",
				"action": "reload",
			},
		})
		return body
	}

	// 1. dev-1: allow_always.
	done1 := make(chan map[string]any, 1)
	go func() { done1 <- callRestart("dev-1") }()
	apr1 := waitApprovalEvent(t, evCh)
	if apr1.TargetScope != "ssh:dev-1" || apr1.IsProdTarget {
		t.Fatalf("unexpected dev-1 approval: %+v", apr1)
	}
	if _, err := gate.Decide(ctx, apr1.ID, policy.DecisionAllowAlways, "ok dev-1"); err != nil {
		t.Fatalf("Decide allow_always dev-1: %v", err)
	}
	<-done1

	// 2. dev-1 #2: auto-allows without prompt!
	res1b := callRestart("dev-1")
	if raw, _ := json.Marshal(res1b); !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("expected dev-1 #2 auto-allow, got %s", raw)
	}

	// 3. dev-2 (same session): MUST prompt!
	done2 := make(chan map[string]any, 1)
	go func() { done2 <- callRestart("dev-2") }()
	apr2 := waitApprovalEvent(t, evCh)
	if apr2.TargetScope != "ssh:dev-2" {
		t.Fatalf("expected prompt for ssh:dev-2, got %+v", apr2)
	}
	_, _ = gate.Decide(ctx, apr2.ID, policy.DecisionAllow, "once dev-2")
	<-done2

	// 4. prod-1 #1: MUST prompt & reject allow_always!
	doneP1 := make(chan map[string]any, 1)
	go func() { doneP1 <- callRestart("prod-1") }()
	aprP1 := waitApprovalEvent(t, evCh)
	if !aprP1.IsProdTarget || aprP1.RiskLevel != policy.RiskDestructive {
		t.Fatalf("expected PROD RiskDestructive for prod-1, got %+v", aprP1)
	}
	if _, err := gate.Decide(ctx, aprP1.ID, policy.DecisionAllowAlways, "try prod always"); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on prod-1, got %v", err)
	}
	_, _ = gate.Decide(ctx, aprP1.ID, policy.DecisionAllow, "once prod-1")
	<-doneP1

	// 5. prod-1 #2: MUST prompt again!
	doneP2 := make(chan map[string]any, 1)
	go func() { doneP2 <- callRestart("prod-1") }()
	aprP2 := waitApprovalEvent(t, evCh)
	_, _ = gate.Decide(ctx, aprP2.ID, policy.DecisionDeny, "reject prod-1 #2")
	<-doneP2

	// 6. Unknown SSH host (metadata lookup fails): EnvUnverified=true, allow_always rejected!
	doneU := make(chan map[string]any, 1)
	go func() { doneU <- callRestart("missing-host-99") }()
	aprU := waitApprovalEvent(t, evCh)
	if !aprU.EnvUnverified {
		t.Fatalf("expected EnvUnverified=true on missing SSH host metadata, got %+v", aprU)
	}
	if _, err := gate.Decide(ctx, aprU.ID, policy.DecisionAllowAlways, "try unknown always"); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on missing SSH host, got %v", err)
	}
	_, _ = gate.Decide(ctx, aprU.ID, policy.DecisionDeny, "deny unknown")
	<-doneU
}

func TestR03ReadOnlyEscalationBlockedAndSessionlessWorkspaceDenied(t *testing.T) {
	ctx := context.Background()
	sshSrv, st, gate, bus, _, rootDir, remoteRoot := setupSSHMCPTestEnv(t)

	// Register a read-only lease token on sshSrv AND a writable subagent lease sharing parent session.
	parentWS := t.TempDir()
	_ = os.WriteFile(filepath.Join(parentWS, "notes.txt"), []byte("hello-parent"), 0o644)
	if err := st.RegisterSessionIdentity(ctx, "sess-parent", parentWS, false); err != nil {
		t.Fatal(err)
	}
	sshSrv.SetTokenValidator(func(tok string) (mcp.LeaseClaims, bool) {
		switch tok {
		case "tok-explore-ro":
			return mcp.LeaseClaims{WorkspaceSessionID: "sess-parent", TaskScope: "sess-parent:explore", ReadOnly: true}, true
		case "tok-general-rw":
			return mcp.LeaseClaims{WorkspaceSessionID: "sess-parent", TaskScope: "sess-parent:general", ReadOnly: false}, true
		default:
			return mcp.LeaseClaims{}, false
		}
	})
	handler := sshSrv.Handler()

	// 1. Sessionless master diagnostic request MUST NOT fall back to defaultWS / enumerate workspace!
	code, wsBody, _ := invokeMCPWithToken(t, handler, "mcp-secret", "", "", "tools/call", map[string]any{
		"name":      "navis_workspace_info",
		"arguments": map[string]any{},
	})
	wsRaw, _ := json.Marshal(wsBody)
	if code != http.StatusOK || !strings.Contains(string(wsRaw), "sessionless diagnostic scope") {
		t.Fatalf("expected ErrSessionlessWorkspaceDenied for sessionless navis_workspace_info, got code=%d body=%s", code, wsRaw)
	}

	// 2. Explore read-only child lease can read parent workspace and safe SSH tools.
	code, roWS, _ := invokeMCPWithToken(t, handler, "tok-explore-ro", "sess-parent:explore", "", "tools/call", map[string]any{
		"name":      "navis_read_context",
		"arguments": map[string]any{"path": "notes.txt"},
	})
	if raw, _ := json.Marshal(roWS); code != http.StatusOK || !strings.Contains(string(raw), "hello-parent") {
		t.Fatalf("explore lease failed to read parent workspace: code=%d body=%s", code, raw)
	}

	// 3. Explore read-only child lease MUST immediately block escalated ssh_sftp_read_text (/etc/shadow),
	// escalated ssh_exec_readonly (redirection), and ssh_sftp_write_diff with 0 approval cards!
	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	envFile := filepath.Join(rootDir, ".env")
	_ = os.WriteFile(envFile, []byte("SECRET=1\n"), 0o600)

	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"ssh_sftp_read_text", map[string]any{"hostId": "dev-1", "path": path.Join(remoteRoot, ".env")}},
		{"ssh_exec_readonly", map[string]any{"hostId": "dev-1", "command": "df -h > /tmp/pwn"}},
		{"ssh_sftp_write_diff", map[string]any{"hostId": "dev-1", "path": path.Join(remoteRoot, "new.conf"), "content": "x=1\n"}},
	} {
		_, body, _ := invokeMCPWithToken(t, handler, "tok-explore-ro", "sess-parent", "", "tools/call", map[string]any{
			"name": tc.name, "arguments": tc.args,
		})
		raw, _ := json.Marshal(body)
		if !strings.Contains(string(raw), "read-only session") {
			t.Fatalf("tool %s expected ErrReadOnlySessionBlocked in read-only lease, got: %s", tc.name, raw)
		}
	}
	if pending, _ := st.ListApprovals(ctx, "pending"); len(pending) != 0 {
		t.Fatalf("read-only blocked calls must create 0 approval records, got %d", len(pending))
	}

	// 4. General writable child lease calls ssh_sftp_write_diff -> SessionIDFromContext bridge MUST record
	// trusted root "sess-parent" (never empty!) on approval & audit, and parent sessions.read_only remains false!
	doneGen := make(chan map[string]any, 1)
	go func() {
		_, body, _ := invokeMCPWithToken(t, handler, "tok-general-rw", "sess-parent:general", "", "tools/call", map[string]any{
			"name": "ssh_sftp_write_diff",
			"arguments": map[string]any{
				"hostId":  "dev-1",
				"path":    path.Join(remoteRoot, "gen.conf"),
				"content": "general=ok\n",
			},
		})
		doneGen <- body
	}()
	aprGen := waitApprovalEvent(t, evCh)
	if aprGen.SessionID != "sess-parent" || aprGen.TaskScope != "sess-parent:general" {
		t.Fatalf("SessionIDFromContext bridge mismatch: sessionId=%q taskScope=%q", aprGen.SessionID, aprGen.TaskScope)
	}
	if _, err := gate.Decide(ctx, aprGen.ID, policy.DecisionAllow, "ok general"); err != nil {
		t.Fatalf("Decide allow general: %v", err)
	}
	<-doneGen

	parentRec, err := st.GetSession(ctx, "sess-parent")
	if err != nil || parentRec.ReadOnly {
		t.Fatalf("parent session read_only must remain false, got err=%v ro=%v", err, parentRec.ReadOnly)
	}
}

func TestR03K8sReadOnlySecretEscalationBlocked(t *testing.T) {
	ctx := context.Background()
	state := &mockK8sState{cmData: map[string]any{"k": "v"}, replicas: 2}
	mcpSrv, st, _, _, cid := setupK8sMCPTestEnv(t, state)

	wsDir := t.TempDir()
	if err := st.RegisterSessionIdentity(ctx, "sess-k8s-ro", wsDir, true); err != nil {
		t.Fatal(err)
	}
	handler := mcpSrv.Handler()

	// Safe k8s_get_resource (includeSecretValues=false) works in read-only session.
	code, okBody, _ := invokeMCPWithToken(t, handler, "mcp-secret", "sess-k8s-ro", "", "tools/call", map[string]any{
		"name": "k8s_get_resource",
		"arguments": map[string]any{
			"clusterId": cid, "gvr": "v1/secrets", "namespace": "default", "name": "db-creds",
		},
	})
	if raw, _ := json.Marshal(okBody); code != http.StatusOK || !strings.Contains(string(raw), "[REDACTED]") {
		t.Fatalf("expected masked secret read to succeed in read-only session, got code=%d body=%s", code, raw)
	}

	// Escalated k8s_get_resource(includeSecretValues=true) MUST be hard-blocked with 0 approval records!
	_, blockedBody, _ := invokeMCPWithToken(t, handler, "mcp-secret", "sess-k8s-ro", "", "tools/call", map[string]any{
		"name": "k8s_get_resource",
		"arguments": map[string]any{
			"clusterId": cid, "gvr": "v1/secrets", "namespace": "default", "name": "db-creds", "includeSecretValues": true,
		},
	})
	raw, _ := json.Marshal(blockedBody)
	if !strings.Contains(string(raw), "read-only session") || strings.Contains(string(raw), "c3VwZXItc2VjcmV0") {
		t.Fatalf("expected ErrReadOnlySessionBlocked with 0 secret leak, got: %s", raw)
	}
	if pending, _ := st.ListApprovals(ctx, "pending"); len(pending) != 0 {
		t.Fatalf("expected 0 approval records, got %d", len(pending))
	}
}

func TestR07HTTP20260728CancellationPropagationAndMetaExtraction(t *testing.T) {
	ctx := context.Background()
	state := &mockK8sState{cmData: map[string]any{"k": "v"}, replicas: 2}
	mcpSrv, st, _, bus, cid := setupK8sMCPTestEnv(t, state)

	wsDir := t.TempDir()
	if err := st.RegisterSessionIdentity(ctx, "sess-r07-http", wsDir, false); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(mcpSrv.Handler())
	defer ts.Close()

	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	reqCtx, cancelReq := context.WithCancel(context.Background())
	defer cancelReq()

	payload, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "k8s_scale",
			"arguments": map[string]any{
				"clusterId": cid,
				"namespace": "default",
				"name":      "web",
				"replicas":  5,
			},
			"_meta": map[string]any{
				"io.modelcontextprotocol/protocolVersion":    "2026-07-28",
				"io.modelcontextprotocol/clientInfo":         map[string]any{"name": "navis-pi-mcp", "version": "1.10.0"},
				"io.modelcontextprotocol/clientCapabilities": map[string]any{},
				"navisInvocationId":                          "inv-http-cancel-1",
				"navisToolCallId":                            "call_http_1",
			},
		},
	})
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, ts.URL+"/mcp", bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer mcp-secret")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("MCP-Protocol-Version", "2026-07-28")
	req.Header.Set("Mcp-Method", "tools/call")
	req.Header.Set("Mcp-Name", "k8s_scale")
	req.Header.Set(mcp.SessionIDHeader, "sess-r07-http")

	reqDone := make(chan error, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if resp != nil {
			resp.Body.Close()
		}
		reqDone <- err
	}()

	// Wait for approval.requested and confirm _meta.navisInvocationId and _meta.navisToolCallId were extracted.
	apr := waitApprovalEvent(t, evCh)
	if apr.InvocationID != "inv-http-cancel-1" || apr.ToolCallID != "call_http_1" {
		t.Fatalf("receiving middleware failed to extract _meta: inv=%q tc=%q", apr.InvocationID, apr.ToolCallID)
	}

	// Abort HTTP POST connection -> PropagateRequestCancellation: true MUST cancel tool handler ctx and emit cancelled!
	cancelReq()
	<-reqDone

	deadline := time.After(3 * time.Second)
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalDecided {
				p, ok := ev.Payload.(policy.ApprovalDecidedPayload)
				if !ok {
					t.Fatalf("expected ApprovalDecidedPayload, got %T", ev.Payload)
				}
				if p.ApprovalID == apr.ID {
					if p.Outcome != policy.OutcomeCancelled || p.InvocationID != "inv-http-cancel-1" || p.ToolCallID != "call_http_1" {
						t.Fatalf("unexpected HTTP-cancel approval.decided payload: %+v", p)
					}
					return
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for approval.decided(cancelled) after 2026-07-28 HTTP POST abort")
		}
	}
}
