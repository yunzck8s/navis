package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStoreWALAndAllTables(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "navis.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	mode, err := st.JournalMode(ctx)
	if err != nil {
		t.Fatalf("JournalMode: %v", err)
	}
	if !strings.EqualFold(mode, "wal") {
		t.Fatalf("journal_mode = %q, want wal", mode)
	}

	// 1. Model Profiles (and API key redaction in JSON)
	prof := ModelProfile{
		ID:          "deepseek",
		Name:        "DeepSeek",
		Track:       TrackCodingPlan,
		Provider:    "deepseek",
		Protocol:    ProtocolAnthropic,
		BaseURL:     "https://api.deepseek.com/anthropic",
		Model:       "deepseek-chat",
		AuthHeader:  AuthBearer,
		APIKey:      "sk-super-secret-value",
		FallbackIDs: []string{"anthropic-api"},
		Enabled:     true,
	}
	if err := st.UpsertProfile(ctx, prof); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}
	gotProf, err := st.GetProfile(ctx, "deepseek")
	if err != nil {
		t.Fatalf("GetProfile: %v", err)
	}
	if !gotProf.HasAPIKey || gotProf.APIKey != "sk-super-secret-value" {
		t.Fatalf("unexpected key state: has=%v", gotProf.HasAPIKey)
	}
	marshaled, _ := json.Marshal(gotProf)
	if strings.Contains(string(marshaled), "sk-super-secret-value") {
		t.Fatalf("API key leaked into JSON: %s", marshaled)
	}
	// Updating without specifying APIKey preserves existing key.
	gotProf.APIKey = ""
	gotProf.Model = "deepseek-reasoner"
	if err := st.UpsertProfile(ctx, gotProf); err != nil {
		t.Fatalf("UpsertProfile update: %v", err)
	}
	reloaded, _ := st.GetProfile(ctx, "deepseek")
	if reloaded.APIKey != "sk-super-secret-value" || reloaded.Model != "deepseek-reasoner" {
		t.Fatalf("expected preserved API key and updated model, got %+v", reloaded)
	}

	// 2. Sessions & Messages
	sess := Session{
		ID:           "sess-1",
		Title:        "Incident Triage",
		Harness:      "claude",
		ProfileID:    "deepseek",
		WorkspaceDir: "/tmp/ws",
	}
	if err := st.UpsertSession(ctx, sess); err != nil {
		t.Fatalf("UpsertSession: %v", err)
	}
	if err := st.AppendMessage(ctx, Message{
		ID:        "msg-1",
		SessionID: "sess-1",
		Role:      "user",
		Content:   "Check pods",
	}); err != nil {
		t.Fatalf("AppendMessage: %v", err)
	}
	msgs, err := st.ListMessages(ctx, "sess-1")
	if err != nil || len(msgs) != 1 || msgs[0].Content != "Check pods" {
		t.Fatalf("ListMessages: err=%v msgs=%+v", err, msgs)
	}

	// 3. Approvals
	if err := st.CreateApproval(ctx, Approval{
		ID:        "apr-1",
		SessionID: "sess-1",
		ToolName:  "ops_apply_manifest",
		RiskLevel: "mutating",
		Summary:   "Apply deployment",
		Status:    "pending",
	}); err != nil {
		t.Fatalf("CreateApproval: %v", err)
	}
	if err := st.UpdateApprovalDecision(ctx, "apr-1", "allow", "looks safe"); err != nil {
		t.Fatalf("UpdateApprovalDecision: %v", err)
	}
	apr, err := st.GetApproval(ctx, "apr-1")
	if err != nil || apr.Status != "allow" || apr.DecidedAt == nil {
		t.Fatalf("GetApproval: err=%v apr=%+v", err, apr)
	}

	// 4. Audit Logs
	if _, err := st.InsertAuditLog(ctx, AuditLog{
		SessionID: "sess-1",
		Actor:     "mcp-agent",
		Action:    "mcp.tool.call",
		ToolName:  "ops_apply_manifest",
		RiskLevel: "mutating",
		Decision:  "allow",
	}); err != nil {
		t.Fatalf("InsertAuditLog: %v", err)
	}
	logs, err := st.ListAuditLogs(ctx, "sess-1", 10)
	if err != nil || len(logs) != 1 {
		t.Fatalf("ListAuditLogs: err=%v len=%d", err, len(logs))
	}

	// 5. Token Usage
	if _, err := st.InsertTokenUsage(ctx, TokenUsage{
		SessionID:        "sess-1",
		ProfileID:        "deepseek",
		Provider:         "deepseek",
		Model:            "deepseek-chat",
		InputTokens:      1000,
		OutputTokens:     500,
		EstimatedCostUSD: 0.001,
		StatusCode:       200,
	}); err != nil {
		t.Fatalf("InsertTokenUsage: %v", err)
	}
	usage, err := st.GetUsageSummary(ctx)
	if err != nil || usage.TotalRequests != 1 || usage.TotalInputTokens != 1000 {
		t.Fatalf("GetUsageSummary: err=%v usage=%+v", err, usage)
	}

	// 6. Schedules (read-only enforced even if caller sets false)
	next := time.Now().UTC().Add(time.Hour)
	if err := st.UpsertSchedule(ctx, Schedule{
		ID:        "sched-1",
		Name:      "Morning health check",
		CronExpr:  "0 9 * * *",
		Prompt:    "Inspect cluster health",
		ReadOnly:  false, // store must force true
		Enabled:   true,
		NextRunAt: &next,
	}); err != nil {
		t.Fatalf("UpsertSchedule: %v", err)
	}
	sc, err := st.GetSchedule(ctx, "sched-1")
	if err != nil || !sc.ReadOnly {
		t.Fatalf("expected schedule ReadOnly=true, got err=%v sc=%+v", err, sc)
	}

	// 7. NormalizeSessionWorkspaceDirs after storage relocation
	newSessionsDir := filepath.Join(t.TempDir(), "sessions")
	relocatedSessDir := filepath.Join(newSessionsDir, "sess-1")
	if err := os.MkdirAll(relocatedSessDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := st.NormalizeSessionWorkspaceDirs(ctx, newSessionsDir); err != nil {
		t.Fatalf("NormalizeSessionWorkspaceDirs: %v", err)
	}
	gotSess, err := st.GetSession(ctx, "sess-1")
	if err != nil {
		t.Fatalf("GetSession: %v", err)
	}
	if gotSess.WorkspaceDir != relocatedSessDir {
		t.Fatalf("WorkspaceDir = %q, want %q", gotSess.WorkspaceDir, relocatedSessDir)
	}
}

func TestK8sSourcesAndClustersCRUD(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "k8s.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	// 1. K8sSource CRUD
	scannedAt := time.Now().UTC().Truncate(time.Millisecond)
	src := K8sSource{
		ID:            "src-default",
		Kind:          "default",
		Path:          "/home/user/.kube/config",
		Label:         "Default kubeconfig",
		Enabled:       true,
		ClusterCount:  2,
		LastScannedAt: &scannedAt,
	}
	if err := st.UpsertK8sSource(ctx, src); err != nil {
		t.Fatalf("UpsertK8sSource: %v", err)
	}
	sources, err := st.ListK8sSources(ctx)
	if err != nil || len(sources) != 1 {
		t.Fatalf("ListK8sSources: err=%v len=%d", err, len(sources))
	}
	if sources[0].Path != src.Path || sources[0].ClusterCount != 2 || sources[0].LastScannedAt == nil {
		t.Fatalf("unexpected source: %+v", sources[0])
	}

	src.ClusterCount = 3
	src.LastError = "transient read warning"
	if err := st.UpsertK8sSource(ctx, src); err != nil {
		t.Fatalf("UpsertK8sSource update: %v", err)
	}
	sources, _ = st.ListK8sSources(ctx)
	if sources[0].ClusterCount != 3 || sources[0].LastError != "transient read warning" {
		t.Fatalf("source not updated: %+v", sources[0])
	}

	// 2. K8sCluster CRUD & partial preferences
	c1 := K8sCluster{
		ID:          "cls-beta",
		SourceID:    "src-default",
		SourcePath:  "/home/user/.kube/config",
		ContextName: "beta-ctx",
		Name:        "beta",
		ServerURL:   "https://beta.example.com:6443",
	}
	c2 := K8sCluster{
		ID:          "cls-alpha",
		SourceID:    "src-default",
		SourcePath:  "/home/user/.kube/config",
		ContextName: "alpha-ctx",
		Name:        "alpha",
		ServerURL:   "https://alpha.example.com:6443",
	}
	if err := st.UpsertK8sCluster(ctx, c1); err != nil {
		t.Fatalf("UpsertK8sCluster c1: %v", err)
	}
	if err := st.UpsertK8sCluster(ctx, c2); err != nil {
		t.Fatalf("UpsertK8sCluster c2: %v", err)
	}

	pinnedTrue := true
	alias := "Prod Beta"
	accent := "#38bdf8"
	defNS := "payments"
	accNS := []string{"payments", "kube-system"}
	labels := map[string]string{"env": "prod", "tier": "core"}
	nodeImg := "ghcr.io/navis/node-shell:latest"
	metricsOv := "monitoring/prometheus-server:9090"
	skipRules := true
	insecure := true
	proxy := "http://127.0.0.1:8888"

	updated, err := st.UpdateK8sClusterPrefs(ctx, "cls-beta", K8sClusterPrefsUpdate{
		Alias:                &alias,
		Pinned:               &pinnedTrue,
		KeepAlive:            &pinnedTrue,
		ColorAccent:          &accent,
		DefaultNamespace:     &defNS,
		AccessibleNamespaces: &accNS,
		CustomLabels:         &labels,
		NodeShellImage:       &nodeImg,
		MetricsOverride:      &metricsOv,
		SkipRulesReview:      &skipRules,
		InsecureSkipVerify:   &insecure,
		ProxyURL:             &proxy,
	})
	if err != nil {
		t.Fatalf("UpdateK8sClusterPrefs: %v", err)
	}
	if updated.Alias != alias || !updated.Pinned || !updated.KeepAlive || updated.ProxyURL != proxy {
		t.Fatalf("unexpected updated prefs: %+v", updated)
	}

	// Pinned cluster (cls-beta) should sort before unpinned (cls-alpha)
	clusters, err := st.ListK8sClusters(ctx)
	if err != nil || len(clusters) != 2 {
		t.Fatalf("ListK8sClusters: err=%v len=%d", err, len(clusters))
	}
	if clusters[0].ID != "cls-beta" || clusters[1].ID != "cls-alpha" {
		t.Fatalf("unexpected cluster sort order: %+v", clusters)
	}

	// Partial pref update should not clear other prefs
	newAlias := "Prod Beta v2"
	if _, err := st.UpdateK8sClusterPrefs(ctx, "cls-beta", K8sClusterPrefsUpdate{Alias: &newAlias}); err != nil {
		t.Fatalf("partial UpdateK8sClusterPrefs: %v", err)
	}
	got, err := st.GetK8sCluster(ctx, "cls-beta")
	if err != nil {
		t.Fatalf("GetK8sCluster: %v", err)
	}
	if got.Alias != newAlias || !got.Pinned || got.ColorAccent != accent || len(got.AccessibleNamespaces) != 2 || got.CustomLabels["env"] != "prod" {
		t.Fatalf("partial update lost existing prefs: %+v", got)
	}

	// Re-syncing discovery metadata via UpsertK8sCluster preserves user prefs
	c1.ServerURL = "https://beta-new.example.com:6443"
	if err := st.UpsertK8sCluster(ctx, c1); err != nil {
		t.Fatalf("UpsertK8sCluster resync: %v", err)
	}
	got, _ = st.GetK8sCluster(ctx, "cls-beta")
	if got.ServerURL != "https://beta-new.example.com:6443" || got.Alias != newAlias || !got.Pinned {
		t.Fatalf("resync clobbered prefs or failed to update serverUrl: %+v", got)
	}

	// Soft-delete hides cluster from Get/List, and re-upsert restores it with prefs intact
	if err := st.SoftDeleteK8sCluster(ctx, "cls-beta"); err != nil {
		t.Fatalf("SoftDeleteK8sCluster: %v", err)
	}
	if _, err := st.GetK8sCluster(ctx, "cls-beta"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after soft delete, got %v", err)
	}
	clusters, _ = st.ListK8sClusters(ctx)
	if len(clusters) != 1 || clusters[0].ID != "cls-alpha" {
		t.Fatalf("expected only cls-alpha after soft delete, got %+v", clusters)
	}
	if err := st.SoftDeleteK8sCluster(ctx, "cls-beta"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound on double soft delete, got %v", err)
	}
	if err := st.UpsertK8sCluster(ctx, c1); err != nil {
		t.Fatalf("UpsertK8sCluster restore: %v", err)
	}
	restored, err := st.GetK8sCluster(ctx, "cls-beta")
	if err != nil || restored.Alias != newAlias || !restored.Pinned {
		t.Fatalf("restored cluster lost prefs: err=%v got=%+v", err, restored)
	}

	// DeleteK8sSource
	if err := st.DeleteK8sSource(ctx, "src-default"); err != nil {
		t.Fatalf("DeleteK8sSource: %v", err)
	}
	if err := st.DeleteK8sSource(ctx, "src-default"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound on DeleteK8sSource, got %v", err)
	}
}

func TestApprovalsMigrationFromLegacySchema(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "legacy.db")

	// Create a legacy approvals table without title, diff_preview, or cluster_id.
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	legacyDDL := `
CREATE TABLE approvals (
	id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	tool_name TEXT NOT NULL,
	risk_level TEXT NOT NULL,
	summary TEXT NOT NULL,
	input_json TEXT NOT NULL DEFAULT '{}',
	status TEXT NOT NULL DEFAULT 'pending',
	decision_note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	decided_at TEXT
);
INSERT INTO approvals (id, session_id, tool_name, risk_level, summary, input_json, status, created_at)
VALUES ('apr-legacy', 'sess-legacy', 'legacy_tool', 'mutating', 'Legacy summary', '{}', 'pending', '2026-01-01T00:00:00Z');
`
	if _, err := rawDB.Exec(legacyDDL); err != nil {
		rawDB.Close()
		t.Fatalf("seed legacy schema: %v", err)
	}
	rawDB.Close()

	// Opening via store.Open must idempotently add missing columns.
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open legacy db: %v", err)
	}
	defer st.Close()

	// Re-running migrate() must remain idempotent.
	if err := st.migrate(); err != nil {
		t.Fatalf("second migrate: %v", err)
	}

	legacyApr, err := st.GetApproval(ctx, "apr-legacy")
	if err != nil {
		t.Fatalf("GetApproval legacy: %v", err)
	}
	if legacyApr.Summary != "Legacy summary" || legacyApr.Title != "" || legacyApr.DiffPreview != "" || legacyApr.ClusterID != "" {
		t.Fatalf("unexpected legacy approval: %+v", legacyApr)
	}

	// Creating and reading a new approval with Title, DiffPreview, ClusterID.
	if err := st.CreateApproval(ctx, Approval{
		ID:          "apr-k8s",
		SessionID:   "sess-1",
		ToolName:    "k8s_apply_yaml_diff",
		RiskLevel:   "mutating",
		Title:       "Apply Deployment web",
		Summary:     "Update replicas 2 -> 4",
		DiffPreview: "--- a\n+++ b\n-replicas: 2\n+replicas: 4",
		ClusterID:   "cls-prod",
		InputJSON:   json.RawMessage(`{"namespace":"default"}`),
	}); err != nil {
		t.Fatalf("CreateApproval k8s: %v", err)
	}

	got, err := st.GetApproval(ctx, "apr-k8s")
	if err != nil {
		t.Fatalf("GetApproval k8s: %v", err)
	}
	if got.Title != "Apply Deployment web" || !strings.Contains(got.DiffPreview, "+replicas: 4") || got.ClusterID != "cls-prod" {
		t.Fatalf("unexpected k8s approval: %+v", got)
	}

	list, err := st.ListApprovals(ctx, "pending")
	if err != nil || len(list) != 2 {
		t.Fatalf("ListApprovals: err=%v len=%d", err, len(list))
	}
}

func TestLegacySubscriptionMigrationAndAISDKDefaults(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "legacy-subs.db")

	// Seed a database resembling a pre-migration install with active Track 1
	// subscription profiles and historical token_usage rows.
	st1, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open initial: %v", err)
	}
	for _, p := range []ModelProfile{
		{
			ID:         "claude-subscription",
			Name:       "Claude Subscription",
			Track:      TrackSubscription,
			Provider:   "anthropic",
			Protocol:   ProtocolNativeCLI,
			AuthHeader: AuthNone,
			Enabled:    true,
			IsDefault:  true,
		},
		{
			ID:         "chatgpt-codex-subscription",
			Name:       "ChatGPT / Codex Subscription",
			Track:      TrackSubscription,
			Provider:   "openai",
			Protocol:   ProtocolNativeCLI,
			AuthHeader: AuthNone,
			Enabled:    true,
		},
		{
			ID:         "anthropic-api",
			Name:       "Anthropic API",
			Track:      TrackAPIKey,
			Provider:   "anthropic",
			Protocol:   ProtocolAnthropic,
			BaseURL:    "https://api.anthropic.com",
			AuthHeader: AuthXAPIKey,
			Enabled:    true,
		},
	} {
		if err := st1.UpsertProfile(ctx, p); err != nil {
			t.Fatalf("seed profile %s: %v", p.ID, err)
		}
	}
	if _, err := st1.InsertTokenUsage(ctx, TokenUsage{
		SessionID:        "sess-legacy",
		ProfileID:        "claude-subscription",
		Provider:         "anthropic",
		Model:            "claude-sonnet-4",
		InputTokens:      100,
		OutputTokens:     50,
		EstimatedCostUSD: 0.001,
		StatusCode:       200,
	}); err != nil {
		t.Fatalf("InsertTokenUsage: %v", err)
	}
	_ = st1.Close()

	// Re-open triggers startup migration: legacy subscription rows must be
	// silently disabled and demoted from default while remaining readable.
	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open migrated: %v", err)
	}
	defer st2.Close()

	for _, id := range []string{"claude-subscription", "chatgpt-codex-subscription"} {
		prof, err := st2.GetProfile(ctx, id)
		if err != nil {
			t.Fatalf("GetProfile(%s): %v", id, err)
		}
		if prof.Enabled || prof.IsDefault {
			t.Fatalf("legacy subscription profile %s should be disabled & non-default, got enabled=%v isDefault=%v", id, prof.Enabled, prof.IsDefault)
		}
	}
	anth, err := st2.GetProfile(ctx, "anthropic-api")
	if err != nil || !anth.Enabled {
		t.Fatalf("anthropic-api should remain enabled, got err=%v enabled=%v", err, anth.Enabled)
	}

	// Historical token_usage ledger must stay intact.
	summary, err := st2.GetUsageSummary(ctx)
	if err != nil || summary.TotalRequests != 1 || summary.TotalInputTokens != 100 {
		t.Fatalf("legacy token_usage lost: err=%v summary=%+v", err, summary)
	}

	// New sessions default harness to "ai-sdk".
	if err := st2.UpsertSession(ctx, Session{
		ID:    "sess-new",
		Title: "AI SDK Session",
	}); err != nil {
		t.Fatalf("UpsertSession: %v", err)
	}
	gotSess, err := st2.GetSession(ctx, "sess-new")
	if err != nil {
		t.Fatalf("GetSession: %v", err)
	}
	if gotSess.Harness != "ai-sdk" {
		t.Fatalf("default session harness = %q, want %q", gotSess.Harness, "ai-sdk")
	}

	// ProtocolGoogle profiles default auth header to x-goog-api-key when omitted.
	if err := st2.UpsertProfile(ctx, ModelProfile{
		ID:       "google-custom",
		Name:     "Google Custom",
		Track:    TrackAPIKey,
		Provider: "google",
		Protocol: ProtocolGoogle,
		BaseURL:  "https://generativelanguage.googleapis.com/v1beta",
		Model:    "gemini-2.5-pro",
		Enabled:  true,
	}); err != nil {
		t.Fatalf("UpsertProfile(google): %v", err)
	}
	gotGoogle, err := st2.GetProfile(ctx, "google-custom")
	if err != nil {
		t.Fatalf("GetProfile(google-custom): %v", err)
	}
	if gotGoogle.AuthHeader != AuthXGoogAPIKey {
		t.Fatalf("google default AuthHeader = %q, want %q", gotGoogle.AuthHeader, AuthXGoogAPIKey)
	}
}

func TestSessionReadOnlyAndRegisterSessionIdentityFreshAndLegacyMigration(t *testing.T) {
	ctx := context.Background()

	// Helper to assert that RegisterSessionIdentity updates ONLY workspace_dir/read_only/updated_at
	// while preserving all rich metadata across double-registration and DB close/reopen.
	assertDoubleRegisterPreservesMetadata := func(t *testing.T, dbPath string, sessID string, orig Session) {
		t.Helper()
		st, err := Open(dbPath)
		if err != nil {
			t.Fatalf("Open(%s): %v", dbPath, err)
		}

		// Idempotent second migrate() must succeed cleanly.
		if err := st.migrate(); err != nil {
			st.Close()
			t.Fatalf("second migrate: %v", err)
		}

		// Invalid identity inputs rejected.
		if err := st.RegisterSessionIdentity(ctx, "", "/tmp/ws", false); !errors.Is(err, ErrInvalidSessionIdentity) {
			st.Close()
			t.Fatalf("expected ErrInvalidSessionIdentity for empty id, got %v", err)
		}
		if err := st.RegisterSessionIdentity(ctx, sessID, "   ", false); !errors.Is(err, ErrInvalidSessionIdentity) {
			st.Close()
			t.Fatalf("expected ErrInvalidSessionIdentity for empty workspaceDir, got %v", err)
		}

		// First registration: move workspace and set readOnly=true.
		ws1 := filepath.Join(t.TempDir(), "ws-step-1")
		if err := st.RegisterSessionIdentity(ctx, sessID, ws1, true); err != nil {
			st.Close()
			t.Fatalf("first RegisterSessionIdentity: %v", err)
		}
		got1, err := st.GetSession(ctx, sessID)
		if err != nil {
			st.Close()
			t.Fatalf("GetSession after 1st register: %v", err)
		}
		if got1.WorkspaceDir != ws1 || !got1.ReadOnly {
			st.Close()
			t.Fatalf("1st register mismatch: ws=%q ro=%v", got1.WorkspaceDir, got1.ReadOnly)
		}

		// Second registration: update workspace and toggle readOnly=false.
		ws2 := filepath.Join(t.TempDir(), "ws-step-2")
		if err := st.RegisterSessionIdentity(ctx, sessID, ws2, false); err != nil {
			st.Close()
			t.Fatalf("second RegisterSessionIdentity: %v", err)
		}

		// Register brand-new read-only session too.
		wsNew := filepath.Join(t.TempDir(), "ws-brand-new")
		if err := st.RegisterSessionIdentity(ctx, "sess-cron-ro", wsNew, true); err != nil {
			st.Close()
			t.Fatalf("brand-new RegisterSessionIdentity: %v", err)
		}

		if err := st.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}

		// Reopen DB from disk and verify via BOTH GetSession and ListSessions!
		reopened, err := Open(dbPath)
		if err != nil {
			t.Fatalf("reopen Open(%s): %v", dbPath, err)
		}
		defer reopened.Close()

		got, err := reopened.GetSession(ctx, sessID)
		if err != nil {
			t.Fatalf("reopened GetSession: %v", err)
		}
		if got.WorkspaceDir != ws2 || got.ReadOnly != false {
			t.Fatalf("reopened identity mismatch: ws=%q (want %q) ro=%v (want false)", got.WorkspaceDir, ws2, got.ReadOnly)
		}
		if got.Title != orig.Title ||
			got.Harness != orig.Harness ||
			got.ProfileID != orig.ProfileID ||
			got.Model != orig.Model ||
			got.SandboxMode != orig.SandboxMode ||
			got.PermissionMode != orig.PermissionMode ||
			got.Status != orig.Status ||
			string(got.MountsJSON) != string(orig.MountsJSON) ||
			!got.CreatedAt.Equal(orig.CreatedAt) {
			t.Fatalf("existing session metadata was clobbered!\ngot:  %+v (mounts=%s created=%v)\nwant: %+v (mounts=%s created=%v)",
				got, string(got.MountsJSON), got.CreatedAt, orig, string(orig.MountsJSON), orig.CreatedAt)
		}

		cronSess, err := reopened.GetSession(ctx, "sess-cron-ro")
		if err != nil || cronSess.WorkspaceDir != wsNew || !cronSess.ReadOnly {
			t.Fatalf("reopened cron readOnly session mismatch: err=%v got=%+v", err, cronSess)
		}

		listed, err := reopened.ListSessions(ctx)
		if err != nil {
			t.Fatalf("reopened ListSessions: %v", err)
		}
		foundOrig, foundCron := false, false
		for _, item := range listed {
			if item.ID == sessID {
				foundOrig = true
				if item.Title != orig.Title || item.Model != orig.Model || item.ReadOnly != false || item.WorkspaceDir != ws2 {
					t.Fatalf("ListSessions returned wrong orig session: %+v", item)
				}
			}
			if item.ID == "sess-cron-ro" {
				foundCron = true
				if !item.ReadOnly || item.WorkspaceDir != wsNew {
					t.Fatalf("ListSessions returned wrong cron session: %+v", item)
				}
			}
		}
		if !foundOrig || !foundCron {
			t.Fatalf("ListSessions missing expected rows: foundOrig=%v foundCron=%v", foundOrig, foundCron)
		}
	}

	// --- Case A: Fresh DB ---
	t.Run("FreshDB", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "fresh.db")
		st, err := Open(dbPath)
		if err != nil {
			t.Fatalf("Open fresh: %v", err)
		}
		createdAt := time.Date(2026, 12, 17, 8, 30, 0, 0, time.UTC)
		orig := Session{
			ID:             "sess-fresh-rich",
			Title:          "Production K8s Triage",
			Harness:        "pi",
			ProfileID:      "anthropic-prod",
			Model:          "claude-sonnet-4-6",
			WorkspaceDir:   filepath.Join(t.TempDir(), "orig-ws"),
			SandboxMode:    "local",
			PermissionMode: "ask",
			Status:         "running",
			MountsJSON:     json.RawMessage(`[{"hostPath":"/repo","mode":"rw"}]`),
			ReadOnly:       false,
			CreatedAt:      createdAt,
		}
		if err := st.UpsertSession(ctx, orig); err != nil {
			st.Close()
			t.Fatalf("UpsertSession: %v", err)
		}
		if err := st.Close(); err != nil {
			t.Fatalf("Close fresh: %v", err)
		}
		assertDoubleRegisterPreservesMetadata(t, dbPath, orig.ID, orig)
	})

	// --- Case B: Legacy DB (sessions table created WITHOUT read_only column!) ---
	t.Run("LegacyDBMigration", func(t *testing.T) {
		dbPath := filepath.Join(t.TempDir(), "legacy-no-readonly.db")
		rawDB, err := sql.Open("sqlite", dbPath)
		if err != nil {
			t.Fatalf("sql.Open legacy: %v", err)
		}
		createdAt := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
		legacyDDL := `
CREATE TABLE sessions (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	harness TEXT NOT NULL DEFAULT 'ai-sdk',
	profile_id TEXT NOT NULL DEFAULT '',
	model TEXT NOT NULL DEFAULT '',
	workspace_dir TEXT NOT NULL DEFAULT '',
	sandbox_mode TEXT NOT NULL DEFAULT 'vm',
	permission_mode TEXT NOT NULL DEFAULT 'ask',
	status TEXT NOT NULL DEFAULT 'idle',
	mounts_json TEXT NOT NULL DEFAULT '[]',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);`
		if _, err := rawDB.Exec(legacyDDL); err != nil {
			rawDB.Close()
			t.Fatalf("create legacy sessions table: %v", err)
		}
		mounts := `[{"hostPath":"/srv/app","mode":"ro"}]`
		if _, err := rawDB.Exec(`
INSERT INTO sessions (
	id, title, harness, profile_id, model, workspace_dir, sandbox_mode,
	permission_mode, status, mounts_json, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			"sess-legacy-rich", "Legacy Incident", "ai-sdk", "deepseek", "deepseek-reasoner",
			"/legacy/ws", "vm", "bypass", "waiting_approval", mounts,
			formatTime(createdAt), formatTime(createdAt),
		); err != nil {
			rawDB.Close()
			t.Fatalf("seed legacy session: %v", err)
		}
		if err := rawDB.Close(); err != nil {
			t.Fatalf("close raw legacy db: %v", err)
		}

		orig := Session{
			ID:             "sess-legacy-rich",
			Title:          "Legacy Incident",
			Harness:        "ai-sdk",
			ProfileID:      "deepseek",
			Model:          "deepseek-reasoner",
			SandboxMode:    "vm",
			PermissionMode: "bypass",
			Status:         "waiting_approval",
			MountsJSON:     json.RawMessage(mounts),
			CreatedAt:      createdAt,
		}
		assertDoubleRegisterPreservesMetadata(t, dbPath, orig.ID, orig)
	})
}

func TestUpdateApprovalDecisionIfPendingAtomicCAS(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "cas.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	rec := Approval{
		ID:            "apr-cas-1",
		SessionID:     "sess-1",
		TaskScope:     "sess-1:sub-a",
		ToolName:      "k8s_scale",
		RiskLevel:     "destructive",
		Summary:       "scale prod",
		TargetScope:   "k8s:prod-1",
		IsProdTarget:  true,
		EnvUnverified: false,
		InvocationID:  "inv-1",
		ToolCallID:    "call_1",
		Status:        "pending",
	}
	if err := st.CreateApproval(ctx, rec); err != nil {
		t.Fatalf("CreateApproval: %v", err)
	}
	got, err := st.GetApproval(ctx, rec.ID)
	if err != nil {
		t.Fatalf("GetApproval: %v", err)
	}
	if got.TaskScope != rec.TaskScope || got.TargetScope != rec.TargetScope || !got.IsProdTarget || got.InvocationID != rec.InvocationID || got.ToolCallID != rec.ToolCallID {
		t.Fatalf("approval extended fields round-trip mismatch: %+v", got)
	}

	won1, err := st.UpdateApprovalDecisionIfPending(ctx, rec.ID, "cancelled", "stop")
	if err != nil || !won1 {
		t.Fatalf("first CAS expected (true, nil), got (%v, %v)", won1, err)
	}
	won2, err := st.UpdateApprovalDecisionIfPending(ctx, rec.ID, "allow", "late approve")
	if err != nil || won2 {
		t.Fatalf("second CAS expected (false, nil), got (%v, %v)", won2, err)
	}
	after, _ := st.GetApproval(ctx, rec.ID)
	if after.Status != "cancelled" {
		t.Fatalf("expected status to remain cancelled, got %q", after.Status)
	}
}
