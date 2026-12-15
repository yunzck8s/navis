package store

import (
	"context"
	"encoding/json"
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
