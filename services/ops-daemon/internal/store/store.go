// Package store implements the pure-Go SQLite (WAL mode) persistence layer for
// navis-ops-daemon, storing model profiles, Cowork sessions, messages, HITL
// approvals, audit logs, token usage, and scheduled tasks.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound               = errors.New("store: record not found")
	ErrInvalidSessionIdentity = errors.New("store: session id and workspaceDir are required")
)

// Track values for Model Profiles.
// TrackSubscription is retained strictly for read-only compatibility with legacy SQLite databases.
const (
	TrackSubscription    = "subscription" // legacy read-only compatibility
	TrackAPIKey          = "api-key"
	TrackCodingPlan      = "coding-plan"
	TrackExternalGateway = "external-gateway"
)

// Upstream protocol kinds.
// ProtocolNativeCLI is retained strictly for read-only compatibility with legacy SQLite databases.
const (
	ProtocolAnthropic       = "anthropic"
	ProtocolOpenAIChat      = "openai-chat"
	ProtocolOpenAIResponses = "openai-responses"
	ProtocolGoogle          = "google"
	ProtocolNativeCLI       = "native-cli" // legacy read-only compatibility
)

// Auth header kinds.
const (
	AuthBearer      = "bearer"
	AuthXAPIKey     = "x-api-key"
	AuthXGoogAPIKey = "x-goog-api-key"
	AuthNone        = "none"
)

// ModelProfile describes a configured model route.
// APIKey is excluded from JSON serialization so credentials never leak to API responses.
type ModelProfile struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Track       string            `json:"track"`    // api-key | coding-plan | external-gateway (legacy: subscription)
	Provider    string            `json:"provider"` // anthropic | openai | google | deepseek | kimi | zhipu | qwen | minimax | openrouter | ollama | custom
	Protocol    string            `json:"protocol"` // anthropic | openai-chat | openai-responses | google (legacy: native-cli)
	BaseURL     string            `json:"baseUrl"`
	Model       string            `json:"model"`
	AuthHeader  string            `json:"authHeader"`
	APIKey      string            `json:"-"`
	HasAPIKey   bool              `json:"hasApiKey"`
	FallbackIDs []string          `json:"fallbackIds,omitempty"`
	Enabled     bool              `json:"enabled"`
	IsDefault   bool              `json:"isDefault"`
	Metadata    map[string]string `json:"metadata,omitempty"`
	CreatedAt   time.Time         `json:"createdAt"`
	UpdatedAt   time.Time         `json:"updatedAt"`
}

// Session represents a persisted Cowork session.
type Session struct {
	ID             string          `json:"id"`
	Title          string          `json:"title"`
	Harness        string          `json:"harness"` // ai-sdk (legacy: claude | codex)
	ProfileID      string          `json:"profileId"`
	Model          string          `json:"model"`
	WorkspaceDir   string          `json:"workspaceDir"`
	SandboxMode    string          `json:"sandboxMode"`    // vm | local
	PermissionMode string          `json:"permissionMode"` // ask | auto | bypass
	Status         string          `json:"status"`         // idle | running | waiting_approval | completed | error
	MountsJSON     json.RawMessage `json:"mounts,omitempty"`
	ReadOnly       bool            `json:"readOnly"`
	CreatedAt      time.Time       `json:"createdAt"`
	UpdatedAt      time.Time       `json:"updatedAt"`
}

// Message represents a single persisted chat/tool message inside a Session.
type Message struct {
	ID            string          `json:"id"`
	SessionID     string          `json:"sessionId"`
	Role          string          `json:"role"` // user | assistant | tool | system
	Content       string          `json:"content"`
	ToolCallsJSON json.RawMessage `json:"toolCalls,omitempty"`
	MetadataJSON  json.RawMessage `json:"metadata,omitempty"`
	CreatedAt     time.Time       `json:"createdAt"`
}

// Approval represents an HITL approval record.
type Approval struct {
	ID            string          `json:"id"`
	SessionID     string          `json:"sessionId"`
	TaskScope     string          `json:"taskScope,omitempty"`
	ToolName      string          `json:"toolName"`
	RiskLevel     string          `json:"riskLevel"` // read_only | mutating | destructive
	Title         string          `json:"title,omitempty"`
	Summary       string          `json:"summary"`
	InputJSON     json.RawMessage `json:"input,omitempty"`
	DiffPreview   string          `json:"diffPreview,omitempty"`
	ClusterID     string          `json:"clusterId,omitempty"`
	TargetScope   string          `json:"targetScope,omitempty"`
	IsProdTarget  bool            `json:"isProdTarget,omitempty"`
	EnvUnverified bool            `json:"envUnverified,omitempty"`
	InvocationID  string          `json:"invocationId,omitempty"`
	ToolCallID    string          `json:"toolCallId,omitempty"`
	Status        string          `json:"status"` // pending | allow | allow_always | deny | timeout | cancelled
	DecisionNote  string          `json:"decisionNote,omitempty"`
	CreatedAt     time.Time       `json:"createdAt"`
	DecidedAt     *time.Time      `json:"decidedAt,omitempty"`
}

// AuditLog records every policy-gated MCP tool invocation.
type AuditLog struct {
	ID            int64     `json:"id"`
	SessionID     string    `json:"sessionId"`
	Actor         string    `json:"actor"`
	Action        string    `json:"action"`
	ToolName      string    `json:"toolName"`
	RiskLevel     string    `json:"riskLevel"`
	Decision      string    `json:"decision"`
	InputSummary  string    `json:"inputSummary"`
	OutputSummary string    `json:"outputSummary"`
	DurationMs    int64     `json:"durationMs"`
	ErrorText     string    `json:"errorText,omitempty"`
	CreatedAt     time.Time `json:"createdAt"`
}

// TokenUsage records token counts and estimated USD cost per LLM request.
type TokenUsage struct {
	ID               int64     `json:"id"`
	SessionID        string    `json:"sessionId"`
	ProfileID        string    `json:"profileId"`
	Provider         string    `json:"provider"`
	Model            string    `json:"model"`
	InputTokens      int64     `json:"inputTokens"`
	OutputTokens     int64     `json:"outputTokens"`
	CacheReadTokens  int64     `json:"cacheReadTokens"`
	EstimatedCostUSD float64   `json:"estimatedCostUsd"`
	LatencyMs        int64     `json:"latencyMs"`
	StatusCode       int       `json:"statusCode"`
	CreatedAt        time.Time `json:"createdAt"`
}

// UsageByProfile summarizes usage aggregated per profile & model.
type UsageByProfile struct {
	ProfileID        string  `json:"profileId"`
	Provider         string  `json:"provider"`
	Model            string  `json:"model"`
	RequestCount     int64   `json:"requestCount"`
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	EstimatedCostUSD float64 `json:"estimatedCostUsd"`
}

// UsageSummary contains aggregate totals and per-profile breakdown.
type UsageSummary struct {
	TotalRequests    int64            `json:"totalRequests"`
	TotalInputTokens int64            `json:"totalInputTokens"`
	TotalOutputToken int64            `json:"totalOutputTokens"`
	TotalCostUSD     float64          `json:"totalCostUsd"`
	ByProfile        []UsageByProfile `json:"byProfile"`
}

// Schedule represents a recurring read-only scheduled Cowork task.
type Schedule struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	CronExpr     string     `json:"cronExpr"`
	Prompt       string     `json:"prompt"`
	ProfileID    string     `json:"profileId"`
	WorkspaceDir string     `json:"workspaceDir"`
	ReadOnly     bool       `json:"readOnly"`
	Enabled      bool       `json:"enabled"`
	LastRunAt    *time.Time `json:"lastRunAt,omitempty"`
	NextRunAt    *time.Time `json:"nextRunAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
	UpdatedAt    time.Time  `json:"updatedAt"`
}

// Store wraps the SQLite database connection.
type Store struct {
	db *sql.DB
}

// Open opens (or creates) the SQLite database at dbPath in WAL mode and runs migrations.
func Open(dbPath string) (*Store, error) {
	if dbPath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
			return nil, fmt.Errorf("store: mkdir %s: %w", filepath.Dir(dbPath), err)
		}
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, fmt.Errorf("store: open sqlite: %w", err)
	}
	// Single writer pool avoids SQLITE_BUSY under concurrent goroutines while WAL allows concurrent readers.
	db.SetMaxOpenConns(1)

	pragmas := []string{
		"PRAGMA journal_mode=WAL;",
		"PRAGMA synchronous=NORMAL;",
		"PRAGMA busy_timeout=5000;",
		"PRAGMA foreign_keys=ON;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("store: %s: %w", p, err)
		}
	}

	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

// Close closes the underlying database.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// JournalMode returns the active SQLite journal_mode (used by tests to verify WAL).
func (s *Store) JournalMode(ctx context.Context) (string, error) {
	var mode string
	err := s.db.QueryRowContext(ctx, "PRAGMA journal_mode;").Scan(&mode)
	return mode, err
}

func (s *Store) migrate() error {
	const schema = `
CREATE TABLE IF NOT EXISTS model_profiles (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	track TEXT NOT NULL,
	provider TEXT NOT NULL,
	protocol TEXT NOT NULL,
	base_url TEXT NOT NULL DEFAULT '',
	model TEXT NOT NULL DEFAULT '',
	auth_header TEXT NOT NULL DEFAULT 'bearer',
	api_key TEXT NOT NULL DEFAULT '',
	fallback_ids TEXT NOT NULL DEFAULT '[]',
	enabled INTEGER NOT NULL DEFAULT 1,
	is_default INTEGER NOT NULL DEFAULT 0,
	metadata TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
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
	read_only INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
	id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	role TEXT NOT NULL,
	content TEXT NOT NULL,
	tool_calls_json TEXT NOT NULL DEFAULT '[]',
	metadata_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL,
	FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS approvals (
	id TEXT PRIMARY KEY,
	session_id TEXT NOT NULL,
	task_scope TEXT NOT NULL DEFAULT '',
	tool_name TEXT NOT NULL,
	risk_level TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	summary TEXT NOT NULL,
	input_json TEXT NOT NULL DEFAULT '{}',
	diff_preview TEXT NOT NULL DEFAULT '',
	cluster_id TEXT NOT NULL DEFAULT '',
	target_scope TEXT NOT NULL DEFAULT '',
	is_prod_target INTEGER NOT NULL DEFAULT 0,
	env_unverified INTEGER NOT NULL DEFAULT 0,
	invocation_id TEXT NOT NULL DEFAULT '',
	tool_call_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'pending',
	decision_note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);

CREATE TABLE IF NOT EXISTS k8s_sources (
	id TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	path TEXT NOT NULL,
	label TEXT NOT NULL DEFAULT '',
	enabled INTEGER NOT NULL DEFAULT 1,
	last_scanned_at TEXT,
	last_error TEXT NOT NULL DEFAULT '',
	cluster_count INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_k8s_sources_path ON k8s_sources(path);

CREATE TABLE IF NOT EXISTS k8s_clusters (
	id TEXT PRIMARY KEY,
	source_id TEXT NOT NULL DEFAULT '',
	source_path TEXT NOT NULL DEFAULT '',
	context_name TEXT NOT NULL DEFAULT '',
	name TEXT NOT NULL,
	alias TEXT NOT NULL DEFAULT '',
	server_url TEXT NOT NULL DEFAULT '',
	pinned INTEGER NOT NULL DEFAULT 0,
	keep_alive INTEGER NOT NULL DEFAULT 0,
	color_accent TEXT NOT NULL DEFAULT '',
	default_namespace TEXT NOT NULL DEFAULT '',
	accessible_namespaces TEXT NOT NULL DEFAULT '[]',
	custom_labels TEXT NOT NULL DEFAULT '{}',
	node_shell_image TEXT NOT NULL DEFAULT '',
	metrics_override TEXT NOT NULL DEFAULT '',
	skip_rules_review INTEGER NOT NULL DEFAULT 0,
	insecure_skip_verify INTEGER NOT NULL DEFAULT 0,
	proxy_url TEXT NOT NULL DEFAULT '',
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_k8s_clusters_source ON k8s_clusters(source_id, deleted_at);

CREATE TABLE IF NOT EXISTS audit_logs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL,
	actor TEXT NOT NULL,
	action TEXT NOT NULL,
	tool_name TEXT NOT NULL,
	risk_level TEXT NOT NULL,
	decision TEXT NOT NULL,
	input_summary TEXT NOT NULL DEFAULT '',
	output_summary TEXT NOT NULL DEFAULT '',
	duration_ms INTEGER NOT NULL DEFAULT 0,
	error_text TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_session ON audit_logs(session_id, created_at);

CREATE TABLE IF NOT EXISTS token_usage (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id TEXT NOT NULL DEFAULT '',
	profile_id TEXT NOT NULL,
	provider TEXT NOT NULL,
	model TEXT NOT NULL,
	input_tokens INTEGER NOT NULL DEFAULT 0,
	output_tokens INTEGER NOT NULL DEFAULT 0,
	cache_read_tokens INTEGER NOT NULL DEFAULT 0,
	estimated_cost_usd REAL NOT NULL DEFAULT 0,
	latency_ms INTEGER NOT NULL DEFAULT 0,
	status_code INTEGER NOT NULL DEFAULT 200,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_token_usage_profile ON token_usage(profile_id, created_at);

CREATE TABLE IF NOT EXISTS schedules (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	cron_expr TEXT NOT NULL,
	prompt TEXT NOT NULL,
	profile_id TEXT NOT NULL DEFAULT '',
	workspace_dir TEXT NOT NULL DEFAULT '',
	read_only INTEGER NOT NULL DEFAULT 1,
	enabled INTEGER NOT NULL DEFAULT 1,
	last_run_at TEXT,
	next_run_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`
	_, err := s.db.Exec(schema)
	if err != nil {
		return fmt.Errorf("store: migrate: %w", err)
	}
	if err := s.ensureSessionColumns(); err != nil {
		return fmt.Errorf("store: migrate sessions: %w", err)
	}
	if err := s.ensureApprovalColumns(); err != nil {
		return fmt.Errorf("store: migrate approvals: %w", err)
	}
	if err := s.disableLegacySubscriptionPresets(); err != nil {
		return fmt.Errorf("store: disable legacy subscription presets: %w", err)
	}
	if err := s.migrateSSH(); err != nil {
		return fmt.Errorf("store: migrate ssh: %w", err)
	}
	return nil
}

// disableLegacySubscriptionPresets silently deactivates retired Track 1
// official CLI subscription rows in pre-existing databases while preserving
// the rows and historical token_usage ledger untouched.
func (s *Store) disableLegacySubscriptionPresets() error {
	_, err := s.db.Exec(`
UPDATE model_profiles
SET enabled = 0, is_default = 0
WHERE (id IN ('claude-subscription', 'chatgpt-codex-subscription')
       OR track = ? OR protocol = ?)
  AND (enabled != 0 OR is_default != 0);`,
		TrackSubscription, ProtocolNativeCLI,
	)
	return err
}

func (s *Store) ensureSessionColumns() error {
	rows, err := s.db.Query("PRAGMA table_info(sessions);")
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var (
			cid        int
			name       string
			colType    string
			notNull    int
			dfltValue  sql.NullString
			primaryKey int
		)
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &primaryKey); err != nil {
			rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	if !existing["read_only"] {
		if _, err := s.db.Exec("ALTER TABLE sessions ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0;"); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) ensureApprovalColumns() error {
	rows, err := s.db.Query("PRAGMA table_info(approvals);")
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var (
			cid        int
			name       string
			colType    string
			notNull    int
			dfltValue  sql.NullString
			primaryKey int
		)
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &primaryKey); err != nil {
			rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	additions := []struct {
		col string
		ddl string
	}{
		{"title", "ALTER TABLE approvals ADD COLUMN title TEXT NOT NULL DEFAULT '';"},
		{"diff_preview", "ALTER TABLE approvals ADD COLUMN diff_preview TEXT NOT NULL DEFAULT '';"},
		{"cluster_id", "ALTER TABLE approvals ADD COLUMN cluster_id TEXT NOT NULL DEFAULT '';"},
		{"task_scope", "ALTER TABLE approvals ADD COLUMN task_scope TEXT NOT NULL DEFAULT '';"},
		{"target_scope", "ALTER TABLE approvals ADD COLUMN target_scope TEXT NOT NULL DEFAULT '';"},
		{"is_prod_target", "ALTER TABLE approvals ADD COLUMN is_prod_target INTEGER NOT NULL DEFAULT 0;"},
		{"env_unverified", "ALTER TABLE approvals ADD COLUMN env_unverified INTEGER NOT NULL DEFAULT 0;"},
		{"invocation_id", "ALTER TABLE approvals ADD COLUMN invocation_id TEXT NOT NULL DEFAULT '';"},
		{"tool_call_id", "ALTER TABLE approvals ADD COLUMN tool_call_id TEXT NOT NULL DEFAULT '';"},
	}
	for _, add := range additions {
		if existing[add.col] {
			continue
		}
		if _, err := s.db.Exec(add.ddl); err != nil {
			return err
		}
	}
	return nil
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func parseTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		t, _ = time.Parse(time.RFC3339, s)
	}
	return t
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// --- Model Profiles ---

func (s *Store) UpsertProfile(ctx context.Context, p ModelProfile) error {
	now := time.Now().UTC()
	if p.CreatedAt.IsZero() {
		p.CreatedAt = now
	}
	p.UpdatedAt = now
	if p.AuthHeader == "" {
		if p.Protocol == ProtocolGoogle {
			p.AuthHeader = AuthXGoogAPIKey
		} else {
			p.AuthHeader = AuthBearer
		}
	}
	fallbacks, _ := json.Marshal(p.FallbackIDs)
	if p.FallbackIDs == nil {
		fallbacks = []byte("[]")
	}
	meta, _ := json.Marshal(p.Metadata)
	if p.Metadata == nil {
		meta = []byte("{}")
	}

	// Preserve existing API key if caller leaves APIKey empty on update.
	existing, err := s.GetProfile(ctx, p.ID)
	if err == nil && p.APIKey == "" {
		p.APIKey = existing.APIKey
		p.CreatedAt = existing.CreatedAt
	}

	_, err = s.db.ExecContext(ctx, `
INSERT INTO model_profiles (
	id, name, track, provider, protocol, base_url, model, auth_header, api_key,
	fallback_ids, enabled, is_default, metadata, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	name=excluded.name,
	track=excluded.track,
	provider=excluded.provider,
	protocol=excluded.protocol,
	base_url=excluded.base_url,
	model=excluded.model,
	auth_header=excluded.auth_header,
	api_key=excluded.api_key,
	fallback_ids=excluded.fallback_ids,
	enabled=excluded.enabled,
	is_default=excluded.is_default,
	metadata=excluded.metadata,
	updated_at=excluded.updated_at
`,
		p.ID, p.Name, p.Track, p.Provider, p.Protocol, p.BaseURL, p.Model, p.AuthHeader, p.APIKey,
		string(fallbacks), boolToInt(p.Enabled), boolToInt(p.IsDefault), string(meta),
		formatTime(p.CreatedAt), formatTime(p.UpdatedAt),
	)
	return err
}

// SeedProfile inserts a default profile only if its ID does not yet exist.
func (s *Store) SeedProfile(ctx context.Context, p ModelProfile) error {
	_, err := s.GetProfile(ctx, p.ID)
	if err == nil {
		return nil
	}
	if !errors.Is(err, ErrNotFound) {
		return err
	}
	return s.UpsertProfile(ctx, p)
}

func (s *Store) GetProfile(ctx context.Context, id string) (ModelProfile, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, name, track, provider, protocol, base_url, model, auth_header, api_key,
       fallback_ids, enabled, is_default, metadata, created_at, updated_at
FROM model_profiles WHERE id = ?`, id)
	return scanProfile(row)
}

func (s *Store) ListProfiles(ctx context.Context) ([]ModelProfile, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, name, track, provider, protocol, base_url, model, auth_header, api_key,
       fallback_ids, enabled, is_default, metadata, created_at, updated_at
FROM model_profiles ORDER BY is_default DESC, created_at ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]ModelProfile, 0)
	for rows.Next() {
		p, err := scanProfile(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) DeleteProfile(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM model_profiles WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

type scanner interface {
	Scan(dest ...any) error
}

func scanProfile(sc scanner) (ModelProfile, error) {
	var p ModelProfile
	var fbStr, metaStr, createdStr, updatedStr string
	var enabled, isDefault int
	err := sc.Scan(
		&p.ID, &p.Name, &p.Track, &p.Provider, &p.Protocol, &p.BaseURL, &p.Model,
		&p.AuthHeader, &p.APIKey, &fbStr, &enabled, &isDefault, &metaStr,
		&createdStr, &updatedStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ModelProfile{}, ErrNotFound
	}
	if err != nil {
		return ModelProfile{}, err
	}
	p.Enabled = enabled != 0
	p.IsDefault = isDefault != 0
	p.HasAPIKey = p.APIKey != ""
	_ = json.Unmarshal([]byte(fbStr), &p.FallbackIDs)
	_ = json.Unmarshal([]byte(metaStr), &p.Metadata)
	p.CreatedAt = parseTime(createdStr)
	p.UpdatedAt = parseTime(updatedStr)
	return p, nil
}

// --- Sessions & Messages ---

func (s *Store) UpsertSession(ctx context.Context, sess Session) error {
	now := time.Now().UTC()
	if sess.CreatedAt.IsZero() {
		sess.CreatedAt = now
	}
	sess.UpdatedAt = now
	if sess.Harness == "" {
		sess.Harness = "ai-sdk"
	}
	if sess.SandboxMode == "" {
		sess.SandboxMode = "vm"
	}
	if sess.PermissionMode == "" {
		sess.PermissionMode = "auto"
	}
	if sess.Status == "" {
		sess.Status = "idle"
	}
	mounts := "[]"
	if len(sess.MountsJSON) > 0 {
		mounts = string(sess.MountsJSON)
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO sessions (
	id, title, harness, profile_id, model, workspace_dir, sandbox_mode,
	permission_mode, status, mounts_json, read_only, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	title=excluded.title,
	harness=excluded.harness,
	profile_id=excluded.profile_id,
	model=excluded.model,
	workspace_dir=excluded.workspace_dir,
	sandbox_mode=excluded.sandbox_mode,
	permission_mode=excluded.permission_mode,
	status=excluded.status,
	mounts_json=excluded.mounts_json,
	read_only=excluded.read_only,
	updated_at=excluded.updated_at
`,
		sess.ID, sess.Title, sess.Harness, sess.ProfileID, sess.Model, sess.WorkspaceDir,
		sess.SandboxMode, sess.PermissionMode, sess.Status, mounts, boolToInt(sess.ReadOnly),
		formatTime(sess.CreatedAt), formatTime(sess.UpdatedAt),
	)
	return err
}

// RegisterSessionIdentity non-destructively registers or updates a root session's
// trusted identity columns (id, workspace_dir, read_only, updated_at) while preserving
// any existing title, harness, profile_id, model, sandbox_mode, permission_mode, status,
// mounts_json, and created_at metadata.
func (s *Store) RegisterSessionIdentity(ctx context.Context, id, workspaceDir string, readOnly bool) error {
	id = strings.TrimSpace(id)
	workspaceDir = strings.TrimSpace(workspaceDir)
	if id == "" || workspaceDir == "" {
		return ErrInvalidSessionIdentity
	}
	now := formatTime(time.Now().UTC())
	_, err := s.db.ExecContext(ctx, `
INSERT INTO sessions (
	id, title, harness, workspace_dir, read_only, status, created_at, updated_at
) VALUES (?, '', 'cowork', ?, ?, 'active', ?, ?)
ON CONFLICT(id) DO UPDATE SET
	workspace_dir = excluded.workspace_dir,
	read_only = excluded.read_only,
	updated_at = excluded.updated_at
`, id, workspaceDir, boolToInt(readOnly), now, now)
	return err
}

func (s *Store) GetSession(ctx context.Context, id string) (Session, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, title, harness, profile_id, model, workspace_dir, sandbox_mode,
       permission_mode, status, mounts_json, read_only, created_at, updated_at
FROM sessions WHERE id = ?`, id)
	return scanSession(row)
}

func (s *Store) ListSessions(ctx context.Context) ([]Session, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, title, harness, profile_id, model, workspace_dir, sandbox_mode,
       permission_mode, status, mounts_json, read_only, created_at, updated_at
FROM sessions ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Session, 0)
	for rows.Next() {
		sess, err := scanSession(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

func (s *Store) DeleteSession(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM sessions WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanSession(sc scanner) (Session, error) {
	var sess Session
	var mountsStr, createdStr, updatedStr string
	var readOnly int
	err := sc.Scan(
		&sess.ID, &sess.Title, &sess.Harness, &sess.ProfileID, &sess.Model,
		&sess.WorkspaceDir, &sess.SandboxMode, &sess.PermissionMode, &sess.Status,
		&mountsStr, &readOnly, &createdStr, &updatedStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, ErrNotFound
	}
	if err != nil {
		return Session{}, err
	}
	sess.MountsJSON = json.RawMessage(mountsStr)
	sess.ReadOnly = readOnly != 0
	sess.CreatedAt = parseTime(createdStr)
	sess.UpdatedAt = parseTime(updatedStr)
	return sess, nil
}

func (s *Store) AppendMessage(ctx context.Context, msg Message) error {
	if msg.CreatedAt.IsZero() {
		msg.CreatedAt = time.Now().UTC()
	}
	tc := "[]"
	if len(msg.ToolCallsJSON) > 0 {
		tc = string(msg.ToolCallsJSON)
	}
	meta := "{}"
	if len(msg.MetadataJSON) > 0 {
		meta = string(msg.MetadataJSON)
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO messages (id, session_id, role, content, tool_calls_json, metadata_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?)`,
		msg.ID, msg.SessionID, msg.Role, msg.Content, tc, meta, formatTime(msg.CreatedAt),
	)
	return err
}

func (s *Store) ListMessages(ctx context.Context, sessionID string) ([]Message, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, session_id, role, content, tool_calls_json, metadata_json, created_at
FROM messages WHERE session_id = ? ORDER BY created_at ASC`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Message, 0)
	for rows.Next() {
		var m Message
		var tc, meta, created string
		if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &tc, &meta, &created); err != nil {
			return nil, err
		}
		m.ToolCallsJSON = json.RawMessage(tc)
		m.MetadataJSON = json.RawMessage(meta)
		m.CreatedAt = parseTime(created)
		out = append(out, m)
	}
	return out, rows.Err()
}

// --- Approvals ---

func (s *Store) CreateApproval(ctx context.Context, a Approval) error {
	if a.CreatedAt.IsZero() {
		a.CreatedAt = time.Now().UTC()
	}
	if a.Status == "" {
		a.Status = "pending"
	}
	inp := "{}"
	if len(a.InputJSON) > 0 {
		inp = string(a.InputJSON)
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO approvals (
	id, session_id, task_scope, tool_name, risk_level, title, summary, input_json,
	diff_preview, cluster_id, target_scope, is_prod_target, env_unverified,
	invocation_id, tool_call_id, status, decision_note, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.ID, a.SessionID, a.TaskScope, a.ToolName, a.RiskLevel, a.Title, a.Summary, inp,
		a.DiffPreview, a.ClusterID, a.TargetScope, boolToInt(a.IsProdTarget), boolToInt(a.EnvUnverified),
		a.InvocationID, a.ToolCallID, a.Status, a.DecisionNote, formatTime(a.CreatedAt),
	)
	return err
}

func (s *Store) UpdateApprovalDecision(ctx context.Context, id, status, note string) error {
	now := formatTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, `
UPDATE approvals SET status = ?, decision_note = ?, decided_at = ? WHERE id = ?`,
		status, note, now, id,
	)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// UpdateApprovalDecisionIfPending atomically transitions a pending approval to a
// terminal status using SQLite conditional UPDATE (WHERE id = ? AND status = 'pending').
// Returns (true, nil) only if this call won the single terminal transition.
func (s *Store) UpdateApprovalDecisionIfPending(ctx context.Context, id, status, note string) (bool, error) {
	now := formatTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, `
UPDATE approvals SET status = ?, decision_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'`,
		status, note, now, id,
	)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

const approvalSelectCols = `
id, session_id, task_scope, tool_name, risk_level, title, summary, input_json,
diff_preview, cluster_id, target_scope, is_prod_target, env_unverified,
invocation_id, tool_call_id, status, decision_note, created_at, decided_at`

func (s *Store) GetApproval(ctx context.Context, id string) (Approval, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT `+approvalSelectCols+`
FROM approvals WHERE id = ?`, id)
	return scanApproval(row)
}

func (s *Store) ListApprovals(ctx context.Context, statusFilter string) ([]Approval, error) {
	var rows *sql.Rows
	var err error
	if statusFilter != "" {
		rows, err = s.db.QueryContext(ctx, `
SELECT `+approvalSelectCols+`
FROM approvals WHERE status = ? ORDER BY created_at DESC`, statusFilter)
	} else {
		rows, err = s.db.QueryContext(ctx, `
SELECT `+approvalSelectCols+`
FROM approvals ORDER BY created_at DESC LIMIT 200`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Approval, 0)
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func scanApproval(sc scanner) (Approval, error) {
	var a Approval
	var inp, created string
	var isProd, envUnverified int
	var decided sql.NullString
	err := sc.Scan(
		&a.ID, &a.SessionID, &a.TaskScope, &a.ToolName, &a.RiskLevel, &a.Title, &a.Summary, &inp,
		&a.DiffPreview, &a.ClusterID, &a.TargetScope, &isProd, &envUnverified,
		&a.InvocationID, &a.ToolCallID, &a.Status, &a.DecisionNote, &created, &decided,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Approval{}, ErrNotFound
	}
	if err != nil {
		return Approval{}, err
	}
	a.IsProdTarget = isProd != 0
	a.EnvUnverified = envUnverified != 0
	a.InputJSON = json.RawMessage(inp)
	a.CreatedAt = parseTime(created)
	if decided.Valid && decided.String != "" {
		t := parseTime(decided.String)
		a.DecidedAt = &t
	}
	return a, nil
}

// --- Audit Logs ---

func (s *Store) InsertAuditLog(ctx context.Context, l AuditLog) (int64, error) {
	if l.CreatedAt.IsZero() {
		l.CreatedAt = time.Now().UTC()
	}
	res, err := s.db.ExecContext(ctx, `
INSERT INTO audit_logs (
	session_id, actor, action, tool_name, risk_level, decision,
	input_summary, output_summary, duration_ms, error_text, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		l.SessionID, l.Actor, l.Action, l.ToolName, l.RiskLevel, l.Decision,
		l.InputSummary, l.OutputSummary, l.DurationMs, l.ErrorText, formatTime(l.CreatedAt),
	)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) ListAuditLogs(ctx context.Context, sessionID string, limit int) ([]AuditLog, error) {
	if limit <= 0 {
		limit = 100
	}
	var rows *sql.Rows
	var err error
	if sessionID != "" {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, session_id, actor, action, tool_name, risk_level, decision,
       input_summary, output_summary, duration_ms, error_text, created_at
FROM audit_logs WHERE session_id = ? ORDER BY id DESC LIMIT ?`, sessionID, limit)
	} else {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, session_id, actor, action, tool_name, risk_level, decision,
       input_summary, output_summary, duration_ms, error_text, created_at
FROM audit_logs ORDER BY id DESC LIMIT ?`, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]AuditLog, 0)
	for rows.Next() {
		var l AuditLog
		var created string
		if err := rows.Scan(
			&l.ID, &l.SessionID, &l.Actor, &l.Action, &l.ToolName, &l.RiskLevel, &l.Decision,
			&l.InputSummary, &l.OutputSummary, &l.DurationMs, &l.ErrorText, &created,
		); err != nil {
			return nil, err
		}
		l.CreatedAt = parseTime(created)
		out = append(out, l)
	}
	return out, rows.Err()
}

// --- Token Usage ---

func (s *Store) InsertTokenUsage(ctx context.Context, u TokenUsage) (int64, error) {
	if u.CreatedAt.IsZero() {
		u.CreatedAt = time.Now().UTC()
	}
	res, err := s.db.ExecContext(ctx, `
INSERT INTO token_usage (
	session_id, profile_id, provider, model, input_tokens, output_tokens,
	cache_read_tokens, estimated_cost_usd, latency_ms, status_code, created_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		u.SessionID, u.ProfileID, u.Provider, u.Model, u.InputTokens, u.OutputTokens,
		u.CacheReadTokens, u.EstimatedCostUSD, u.LatencyMs, u.StatusCode, formatTime(u.CreatedAt),
	)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) GetUsageSummary(ctx context.Context) (UsageSummary, error) {
	summary := UsageSummary{
		ByProfile: make([]UsageByProfile, 0),
	}
	rows, err := s.db.QueryContext(ctx, `
SELECT profile_id, provider, model, COUNT(*), COALESCE(SUM(input_tokens),0),
       COALESCE(SUM(output_tokens),0), COALESCE(SUM(estimated_cost_usd),0)
FROM token_usage
GROUP BY profile_id, provider, model
ORDER BY SUM(estimated_cost_usd) DESC, profile_id ASC`)
	if err != nil {
		return summary, err
	}
	defer rows.Close()
	for rows.Next() {
		var row UsageByProfile
		if err := rows.Scan(
			&row.ProfileID, &row.Provider, &row.Model, &row.RequestCount,
			&row.InputTokens, &row.OutputTokens, &row.EstimatedCostUSD,
		); err != nil {
			return summary, err
		}
		summary.TotalRequests += row.RequestCount
		summary.TotalInputTokens += row.InputTokens
		summary.TotalOutputToken += row.OutputTokens
		summary.TotalCostUSD += row.EstimatedCostUSD
		summary.ByProfile = append(summary.ByProfile, row)
	}
	return summary, rows.Err()
}

// --- Schedules ---

func (s *Store) UpsertSchedule(ctx context.Context, sc Schedule) error {
	now := time.Now().UTC()
	if sc.CreatedAt.IsZero() {
		sc.CreatedAt = now
	}
	sc.UpdatedAt = now
	// Scheduled Cowork tasks are always enforced read-only by safety policy.
	sc.ReadOnly = true

	var lastRun, nextRun any
	if sc.LastRunAt != nil {
		lastRun = formatTime(*sc.LastRunAt)
	}
	if sc.NextRunAt != nil {
		nextRun = formatTime(*sc.NextRunAt)
	}

	_, err := s.db.ExecContext(ctx, `
INSERT INTO schedules (
	id, name, cron_expr, prompt, profile_id, workspace_dir, read_only,
	enabled, last_run_at, next_run_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	name=excluded.name,
	cron_expr=excluded.cron_expr,
	prompt=excluded.prompt,
	profile_id=excluded.profile_id,
	workspace_dir=excluded.workspace_dir,
	read_only=1,
	enabled=excluded.enabled,
	last_run_at=excluded.last_run_at,
	next_run_at=excluded.next_run_at,
	updated_at=excluded.updated_at
`,
		sc.ID, sc.Name, sc.CronExpr, sc.Prompt, sc.ProfileID, sc.WorkspaceDir,
		1, boolToInt(sc.Enabled), lastRun, nextRun, formatTime(sc.CreatedAt), formatTime(sc.UpdatedAt),
	)
	return err
}

func (s *Store) GetSchedule(ctx context.Context, id string) (Schedule, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, name, cron_expr, prompt, profile_id, workspace_dir, read_only,
       enabled, last_run_at, next_run_at, created_at, updated_at
FROM schedules WHERE id = ?`, id)
	return scanSchedule(row)
}

func (s *Store) ListSchedules(ctx context.Context) ([]Schedule, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, name, cron_expr, prompt, profile_id, workspace_dir, read_only,
       enabled, last_run_at, next_run_at, created_at, updated_at
FROM schedules ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Schedule, 0)
	for rows.Next() {
		sc, err := scanSchedule(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sc)
	}
	return out, rows.Err()
}

func (s *Store) DeleteSchedule(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM schedules WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanSchedule(sc scanner) (Schedule, error) {
	var item Schedule
	var readOnly, enabled int
	var lastRun, nextRun sql.NullString
	var created, updated string
	err := sc.Scan(
		&item.ID, &item.Name, &item.CronExpr, &item.Prompt, &item.ProfileID,
		&item.WorkspaceDir, &readOnly, &enabled, &lastRun, &nextRun, &created, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Schedule{}, ErrNotFound
	}
	if err != nil {
		return Schedule{}, err
	}
	item.ReadOnly = readOnly != 0
	item.Enabled = enabled != 0
	if lastRun.Valid && lastRun.String != "" {
		t := parseTime(lastRun.String)
		item.LastRunAt = &t
	}
	if nextRun.Valid && nextRun.String != "" {
		t := parseTime(nextRun.String)
		item.NextRunAt = &t
	}
	item.CreatedAt = parseTime(created)
	item.UpdatedAt = parseTime(updated)
	return item, nil
}

// NormalizeSessionWorkspaceDirs rebinds relocated session workspace_dir paths
// to filepath.Join(sessionsDir, id) when the relocated directory exists on disk.
func (s *Store) NormalizeSessionWorkspaceDirs(ctx context.Context, sessionsDir string) error {
	if sessionsDir == "" {
		return nil
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id, workspace_dir FROM sessions WHERE workspace_dir != ''`)
	if err != nil {
		return err
	}
	type pair struct {
		id  string
		dir string
	}
	var updates []pair
	for rows.Next() {
		var id, cur string
		if err := rows.Scan(&id, &cur); err != nil {
			rows.Close()
			return err
		}
		expected := filepath.Join(sessionsDir, id)
		if filepath.Clean(cur) == filepath.Clean(expected) {
			continue
		}
		if info, statErr := os.Stat(expected); statErr == nil && info.IsDir() {
			updates = append(updates, pair{id: id, dir: expected})
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	for _, u := range updates {
		if _, err := s.db.ExecContext(ctx, `UPDATE sessions SET workspace_dir = ? WHERE id = ?`, u.dir, u.id); err != nil {
			return err
		}
	}
	return nil
}
