// Package policy enforces Human-in-the-Loop (HITL) approval gates and audit
// logging for all Navis MCP tool calls.
package policy

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// Risk levels governing MCP tool authorization.
const (
	RiskReadOnly    = "read_only"
	RiskMutating    = "mutating"
	RiskDestructive = "destructive"
)

// Approval decisions accepted from the UI.
const (
	DecisionAllow       = "allow"
	DecisionAllowAlways = "allow_always"
	DecisionDeny        = "deny"
	DecisionTimeout     = "timeout"
)

var (
	ErrApprovalDenied        = errors.New("policy: tool invocation denied by user")
	ErrApprovalTimeout       = errors.New("policy: approval request timed out")
	ErrApprovalNotFound      = errors.New("policy: pending approval not found")
	ErrInvalidDecision       = errors.New("policy: decision must be allow, allow_always, or deny")
	ErrAllowAlwaysDisallowed = errors.New("policy: allow_always is not permitted for destructive tools")
)

// ApprovalMeta carries optional structured context (title, diff preview, cluster ID,
// and upward-only RiskOverride) persisted on the Approval record and emitted via EventBus.
type ApprovalMeta struct {
	Title        string
	Summary      string
	DiffPreview  string
	ClusterID    string
	RiskOverride string // optional upward-only escalation (e.g. RiskMutating or RiskDestructive)
}

type decisionMsg struct {
	Decision string
	Note     string
}

// ApprovalGate classifies tool calls, blocks Mutating/Destructive tools pending
// human UI approval via EventBus + REST decide API, and records audit logs.
type ApprovalGate struct {
	store   *store.Store
	bus     *eventbus.Bus
	timeout time.Duration

	mu          sync.Mutex
	rules       map[string]string // toolName -> RiskLevel
	pending     map[string]chan decisionMsg
	allowAlways map[string]bool // sessionID + ":" + toolName -> allowed
}

// NewApprovalGate builds an ApprovalGate with default timeout (5m if <= 0).
func NewApprovalGate(st *store.Store, bus *eventbus.Bus, timeout time.Duration) *ApprovalGate {
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}
	return &ApprovalGate{
		store:       st,
		bus:         bus,
		timeout:     timeout,
		rules:       make(map[string]string),
		pending:     make(map[string]chan decisionMsg),
		allowAlways: make(map[string]bool),
	}
}

// RegisterTool registers the risk classification for a tool name.
func (g *ApprovalGate) RegisterTool(toolName, riskLevel string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.rules[toolName] = riskLevel
}

// Classify returns the risk level for toolName, defaulting fail-safe to RiskMutating.
func (g *ApprovalGate) Classify(toolName string) string {
	g.mu.Lock()
	defer g.mu.Unlock()
	if r, ok := g.rules[toolName]; ok {
		return r
	}
	return RiskMutating
}

// Execute checks policy (blocking for HITL approval if Mutating/Destructive),
// runs fn when permitted, and writes a complete audit_logs record.
func (g *ApprovalGate) Execute(
	ctx context.Context,
	sessionID string,
	toolName string,
	summary string,
	input any,
	fn func(context.Context) (string, error),
) (string, error) {
	return g.ExecuteWithMeta(ctx, sessionID, toolName, ApprovalMeta{Summary: summary}, input, fn)
}

// ExecuteWithMeta checks policy with explicit ApprovalMeta (title, summary,
// diffPreview, clusterId), persists those fields on store.Approval, publishes
// them in approval.requested, runs fn when permitted, and writes audit_logs.
func (g *ApprovalGate) ExecuteWithMeta(
	ctx context.Context,
	sessionID string,
	toolName string,
	meta ApprovalMeta,
	input any,
	fn func(context.Context) (string, error),
) (string, error) {
	start := time.Now()
	risk := escalateRisk(g.Classify(toolName), meta.RiskOverride)
	inputBytes, _ := json.Marshal(input)
	if len(inputBytes) == 0 {
		inputBytes = []byte("{}")
	}

	decision, err := g.authorize(ctx, sessionID, toolName, risk, meta, inputBytes)
	if err != nil {
		g.writeAudit(sessionID, toolName, risk, decision, string(inputBytes), "", time.Since(start), err)
		return "", err
	}

	out, runErr := fn(ctx)
	g.writeAudit(sessionID, toolName, risk, decision, string(inputBytes), truncate(out, 2000), time.Since(start), runErr)
	return out, runErr
}

func (g *ApprovalGate) authorize(
	ctx context.Context,
	sessionID, toolName, risk string,
	meta ApprovalMeta,
	inputBytes []byte,
) (string, error) {
	if risk == RiskReadOnly {
		return "auto_allow", nil
	}

	sessionKey := sessionID + ":" + toolName
	if risk != RiskDestructive && sessionID != "" {
		g.mu.Lock()
		allowed := g.allowAlways[sessionKey]
		g.mu.Unlock()
		if allowed {
			return DecisionAllowAlways, nil
		}
	}

	approvalID := newID("apr")
	rec := store.Approval{
		ID:          approvalID,
		SessionID:   sessionID,
		ToolName:    toolName,
		RiskLevel:   risk,
		Title:       meta.Title,
		Summary:     meta.Summary,
		InputJSON:   json.RawMessage(inputBytes),
		DiffPreview: meta.DiffPreview,
		ClusterID:   meta.ClusterID,
		Status:      "pending",
		CreatedAt:   time.Now().UTC(),
	}
	if err := g.store.CreateApproval(ctx, rec); err != nil {
		return "error", fmt.Errorf("policy: persist approval: %w", err)
	}

	waitCh := make(chan decisionMsg, 1)
	g.mu.Lock()
	g.pending[approvalID] = waitCh
	g.mu.Unlock()
	defer func() {
		g.mu.Lock()
		delete(g.pending, approvalID)
		g.mu.Unlock()
	}()

	if g.bus != nil {
		g.bus.Publish(eventbus.Event{
			Type:      eventbus.EventApprovalRequested,
			SessionID: sessionID,
			Payload:   rec,
		})
	}

	timer := time.NewTimer(g.timeout)
	defer timer.Stop()

	select {
	case msg := <-waitCh:
		if msg.Decision == DecisionAllowAlways && risk != RiskDestructive && sessionID != "" {
			g.mu.Lock()
			g.allowAlways[sessionKey] = true
			g.mu.Unlock()
		}
		if msg.Decision == DecisionAllow || msg.Decision == DecisionAllowAlways {
			return msg.Decision, nil
		}
		return DecisionDeny, fmt.Errorf("%w: %s (%s)", ErrApprovalDenied, toolName, msg.Note)
	case <-timer.C:
		_ = g.store.UpdateApprovalDecision(context.Background(), approvalID, DecisionTimeout, "timed out waiting for user decision")
		if g.bus != nil {
			g.bus.Publish(eventbus.Event{
				Type:      eventbus.EventApprovalDecided,
				SessionID: sessionID,
				Payload: map[string]any{
					"id":       approvalID,
					"decision": DecisionTimeout,
				},
			})
		}
		return DecisionTimeout, fmt.Errorf("%w: %s", ErrApprovalTimeout, toolName)
	case <-ctx.Done():
		_ = g.store.UpdateApprovalDecision(context.Background(), approvalID, DecisionDeny, "caller context cancelled")
		return "cancelled", ctx.Err()
	}
}

// Decide resolves a pending approval request and unblocks the waiting MCP tool call.
func (g *ApprovalGate) Decide(ctx context.Context, approvalID, decision, note string) (store.Approval, error) {
	switch decision {
	case DecisionAllow, DecisionAllowAlways, DecisionDeny:
	default:
		return store.Approval{}, ErrInvalidDecision
	}

	rec, err := g.store.GetApproval(ctx, approvalID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.Approval{}, ErrApprovalNotFound
		}
		return store.Approval{}, err
	}
	if rec.Status != "pending" {
		return rec, fmt.Errorf("policy: approval %s already decided (%s)", approvalID, rec.Status)
	}
	if rec.RiskLevel == RiskDestructive && decision == DecisionAllowAlways {
		return store.Approval{}, ErrAllowAlwaysDisallowed
	}

	if err := g.store.UpdateApprovalDecision(ctx, approvalID, decision, note); err != nil {
		return store.Approval{}, err
	}

	g.mu.Lock()
	ch, ok := g.pending[approvalID]
	g.mu.Unlock()
	if ok {
		select {
		case ch <- decisionMsg{Decision: decision, Note: note}:
		default:
		}
	}

	updated, err := g.store.GetApproval(ctx, approvalID)
	if err != nil {
		updated = rec
		updated.Status = decision
		updated.DecisionNote = note
	}
	if g.bus != nil {
		g.bus.Publish(eventbus.Event{
			Type:      eventbus.EventApprovalDecided,
			SessionID: updated.SessionID,
			Payload:   updated,
		})
	}
	return updated, nil
}

func (g *ApprovalGate) writeAudit(sessionID, toolName, risk, decision, inputSummary, outputSummary string, dur time.Duration, err error) {
	errText := ""
	if err != nil {
		errText = err.Error()
	}
	entry := store.AuditLog{
		SessionID:     sessionID,
		Actor:         "mcp-agent",
		Action:        "mcp.tool.call",
		ToolName:      toolName,
		RiskLevel:     risk,
		Decision:      decision,
		InputSummary:  truncate(inputSummary, 1000),
		OutputSummary: outputSummary,
		DurationMs:    dur.Milliseconds(),
		ErrorText:     errText,
		CreatedAt:     time.Now().UTC(),
	}
	_, _ = g.store.InsertAuditLog(context.Background(), entry)
	if g.bus != nil {
		g.bus.Publish(eventbus.Event{
			Type:      eventbus.EventAuditLogged,
			SessionID: sessionID,
			Payload:   entry,
		})
	}
}

func newID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + "_" + hex.EncodeToString(b[:])
}

func escalateRisk(base, override string) string {
	rank := func(r string) int {
		switch r {
		case RiskReadOnly:
			return 0
		case RiskMutating:
			return 1
		case RiskDestructive:
			return 2
		default:
			return 1
		}
	}
	if override == "" {
		return base
	}
	if rank(override) > rank(base) {
		return override
	}
	return base
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "...(truncated)"
}
