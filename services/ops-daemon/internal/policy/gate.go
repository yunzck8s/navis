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
	"strings"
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

// Approval decisions accepted from the UI or produced by system terminal paths.
const (
	DecisionAllow          = "allow"
	DecisionAllowAlways    = "allow_always"
	DecisionDeny           = "deny"
	DecisionTimeout        = "timeout"
	DecisionCancelled      = "cancelled"
	DecisionDeniedReadOnly = "denied_readonly"
)

// Unified terminal outcomes broadcast on approval.decided (R07).
const (
	OutcomeApproved  = "approved"
	OutcomeRejected  = "rejected"
	OutcomeCancelled = "cancelled"
	OutcomeTimedOut  = "timed_out"
)

var (
	ErrApprovalDenied         = errors.New("policy: tool invocation denied by user")
	ErrApprovalTimeout        = errors.New("policy: approval request timed out")
	ErrApprovalCancelled      = errors.New("policy: approval request cancelled")
	ErrApprovalNotFound       = errors.New("policy: pending approval not found")
	ErrApprovalAlreadyDecided = errors.New("policy: approval already decided")
	ErrInvalidDecision        = errors.New("policy: decision must be allow, allow_always, or deny")
	ErrAllowAlwaysDisallowed  = errors.New("policy: allow_always is not permitted for destructive, production, or unverified targets")
	ErrReadOnlySessionBlocked = errors.New("policy: non-read-only tool invocation blocked in read-only session")
	ErrDuplicateInvocationID  = errors.New("policy: duplicate active approval waiter for taskScope and invocationId")
)

type (
	ctxKeyWorkspaceSessionID struct{}
	ctxKeyTaskScope          struct{}
	ctxKeyReadOnlySession    struct{}
	ctxKeyInvocationID       struct{}
	ctxKeyToolCallID         struct{}
)

// WithSessionContext attaches trusted session identity claims to ctx.
func WithSessionContext(ctx context.Context, workspaceSessionID, taskScope string, readOnly bool) context.Context {
	ws := strings.TrimSpace(workspaceSessionID)
	ts := strings.TrimSpace(taskScope)
	if ts == "" {
		ts = ws
	}
	ctx = context.WithValue(ctx, ctxKeyWorkspaceSessionID{}, ws)
	ctx = context.WithValue(ctx, ctxKeyTaskScope{}, ts)
	ctx = context.WithValue(ctx, ctxKeyReadOnlySession{}, readOnly)
	return ctx
}

// WithReadOnly attaches the trusted read-only flag to ctx.
func WithReadOnly(ctx context.Context, readOnly bool) context.Context {
	return context.WithValue(ctx, ctxKeyReadOnlySession{}, readOnly)
}

// WithTaskScope attaches the trusted task scope to ctx.
func WithTaskScope(ctx context.Context, taskScope string) context.Context {
	return context.WithValue(ctx, ctxKeyTaskScope{}, strings.TrimSpace(taskScope))
}

// WithInvocationMeta attaches per-invocation correlation metadata to ctx.
func WithInvocationMeta(ctx context.Context, invocationID, toolCallID string) context.Context {
	ctx = context.WithValue(ctx, ctxKeyInvocationID{}, strings.TrimSpace(invocationID))
	ctx = context.WithValue(ctx, ctxKeyToolCallID{}, strings.TrimSpace(toolCallID))
	return ctx
}

// WorkspaceSessionIDFromContext returns the trusted root Cowork session ID from ctx.
func WorkspaceSessionIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyWorkspaceSessionID{}).(string)
	return v
}

// TaskScopeFromContext returns the trusted execution task scope from ctx.
func TaskScopeFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyTaskScope{}).(string)
	return v
}

// ReadOnlyFromContext reports whether the current request is strictly read-only
// (either due to the root session or a read-only child task lease).
func ReadOnlyFromContext(ctx context.Context) bool {
	v, _ := ctx.Value(ctxKeyReadOnlySession{}).(bool)
	return v
}

// ReadOnlySessionFromContext aliases ReadOnlyFromContext.
func ReadOnlySessionFromContext(ctx context.Context) bool {
	return ReadOnlyFromContext(ctx)
}

// InvocationIDFromContext returns the unique per-invocation ID from ctx.
func InvocationIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyInvocationID{}).(string)
	return v
}

// ToolCallIDFromContext returns the model toolCallId from ctx.
func ToolCallIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeyToolCallID{}).(string)
	return v
}

// ProdTargetClassifier classifies whether a canonical targetScope
// (e.g. "k8s:<clusterId>" or "ssh:<hostId>") represents a production environment
// using trusted host/cluster metadata. Returning a non-nil error triggers
// fail-closed behavior (disabling allow_always reads and writes).
type ProdTargetClassifier func(ctx context.Context, targetScope string) (isProd bool, err error)

// ApprovalMeta carries structured context (title, diff preview, cluster ID,
// target scope, PROD/unverified flags, and upward-only RiskOverride) persisted
// on the Approval record and emitted via EventBus.
type ApprovalMeta struct {
	Title         string
	Summary       string
	DiffPreview   string
	ClusterID     string
	TargetScope   string // canonical "k8s:<clusterId>" or "ssh:<hostId>"
	IsProdTarget  bool
	EnvUnverified bool
	RiskOverride  string // optional upward-only escalation (e.g. RiskMutating or RiskDestructive)
	TaskScope     string // optional override; defaults to TaskScopeFromContext(ctx)
	InvocationID  string // optional override; defaults to InvocationIDFromContext(ctx)
	ToolCallID    string // optional override; defaults to ToolCallIDFromContext(ctx)
}

// ApprovalDecidedPayload is broadcast on EventApprovalDecided across all four
// terminal paths (user decision, timeout, context cancel, cancel-by-invocation).
type ApprovalDecidedPayload struct {
	ID           string     `json:"id"`
	ApprovalID   string     `json:"approvalId"`
	SessionID    string     `json:"sessionId,omitempty"`
	TaskScope    string     `json:"taskScope,omitempty"`
	ToolName     string     `json:"toolName,omitempty"`
	InvocationID string     `json:"invocationId,omitempty"`
	ToolCallID   string     `json:"toolCallId,omitempty"`
	Decision     string     `json:"decision"`
	Status       string     `json:"status"`
	Outcome      string     `json:"outcome"` // approved | rejected | cancelled | timed_out
	DecisionNote string     `json:"decisionNote,omitempty"`
	Reason       string     `json:"reason,omitempty"`
	DecidedAt    *time.Time `json:"decidedAt,omitempty"`
}

type terminalResolution struct {
	decision string
	outcome  string
	note     string
	err      error
}

type pendingWaiter struct {
	approvalID         string
	workspaceSessionID string
	taskScope          string
	toolName           string
	invocationID       string
	toolCallID         string
	waiterKey          string // taskScope + ":" + invocationID when invocationID != ""
	risk               string
	isProd             bool
	envUnverified      bool
	allowCacheEligible bool
	cacheKey           string

	ch        chan terminalResolution
	resolveMu sync.Mutex // serializes creation and terminal resolution; lock order: resolveMu -> ApprovalGate.mu
	resolved  bool       // guarded by resolveMu and ApprovalGate.mu
	finalRes  terminalResolution
}

// ApprovalGate classifies tool calls, blocks Mutating/Destructive tools pending
// human UI approval via EventBus + REST decide API, and records audit logs.
type ApprovalGate struct {
	store   *store.Store
	bus     *eventbus.Bus
	timeout time.Duration

	mu                  sync.Mutex
	rules               map[string]string // toolName -> RiskLevel
	pending             map[string]*pendingWaiter
	pendingByInvocation map[string]*pendingWaiter // taskScope + ":" + invocationID -> waiter
	allowAlways         map[string]bool           // workspaceSessionID + ":" + targetScope + ":" + toolName -> allowed
	prodClassifier      ProdTargetClassifier
}

// NewApprovalGate builds an ApprovalGate with default timeout (5m if <= 0).
func NewApprovalGate(st *store.Store, bus *eventbus.Bus, timeout time.Duration) *ApprovalGate {
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}
	return &ApprovalGate{
		store:               st,
		bus:                 bus,
		timeout:             timeout,
		rules:               make(map[string]string),
		pending:             make(map[string]*pendingWaiter),
		pendingByInvocation: make(map[string]*pendingWaiter),
		allowAlways:         make(map[string]bool),
	}
}

// SetProdTargetClassifier installs a trusted metadata classifier invoked before
// consulting the allow_always cache on non-read-only operations (R02).
func (g *ApprovalGate) SetProdTargetClassifier(fn ProdTargetClassifier) {
	g.mu.Lock()
	g.prodClassifier = fn
	g.mu.Unlock()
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

// PendingCount returns the number of active in-memory pending approval waiters.
func (g *ApprovalGate) PendingCount() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.pending)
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
// diffPreview, clusterId, targetScope, etc.), persists those fields on
// store.Approval, publishes them in approval.requested, runs fn when permitted,
// and writes audit_logs.
func (g *ApprovalGate) ExecuteWithMeta(
	ctx context.Context,
	sessionID string,
	toolName string,
	meta ApprovalMeta,
	input any,
	fn func(context.Context) (string, error),
) (string, error) {
	start := time.Now()
	wsSessionID := strings.TrimSpace(sessionID)
	if wsSessionID == "" {
		wsSessionID = WorkspaceSessionIDFromContext(ctx)
	}
	risk := escalateRisk(g.Classify(toolName), meta.RiskOverride)
	inputBytes, _ := json.Marshal(input)
	if len(inputBytes) == 0 {
		inputBytes = []byte("{}")
	}

	decision, effectiveRisk, err := g.authorize(ctx, wsSessionID, toolName, risk, meta, inputBytes)
	if err != nil {
		g.writeAudit(wsSessionID, toolName, effectiveRisk, decision, string(inputBytes), "", time.Since(start), err)
		return "", err
	}

	out, runErr := fn(ctx)
	g.writeAudit(wsSessionID, toolName, effectiveRisk, decision, string(inputBytes), truncate(out, 2000), time.Since(start), runErr)
	return out, runErr
}

func (g *ApprovalGate) classifyProd(ctx context.Context, targetScope string) (bool, error) {
	if targetScope == "" {
		return false, nil
	}
	g.mu.Lock()
	fn := g.prodClassifier
	g.mu.Unlock()
	if fn == nil {
		return false, nil
	}
	return fn(ctx, targetScope)
}

func (g *ApprovalGate) authorize(
	ctx context.Context,
	workspaceSessionID, toolName, risk string,
	meta ApprovalMeta,
	inputBytes []byte,
) (string, string, error) {
	if risk == RiskReadOnly {
		return "auto_allow", risk, nil
	}

	targetScope := normalizeTargetScope(meta.TargetScope, meta.ClusterID)
	classifiedProd, envErr := g.classifyProd(ctx, targetScope)
	envLookupFailed := meta.EnvUnverified || (targetScope != "" && envErr != nil)
	isProd := meta.IsProdTarget || classifiedProd
	if isProd {
		// Lock PROD mutations to RiskDestructive BEFORE checking allowAlways cache (R02).
		risk = RiskDestructive
	}

	// R03: Trusted read-only session or read-only child task lease hard-blocks
	// every non-read-only tool call with zero execution and zero approval card.
	if ReadOnlyFromContext(ctx) {
		return DecisionDeniedReadOnly, risk, fmt.Errorf("%w: %s (risk=%s)", ErrReadOnlySessionBlocked, toolName, risk)
	}

	// R02: 3D isolated cache key (workspaceSessionID:targetScope:toolName).
	// PROD, Destructive, metadata-lookup failures, empty sessionID, and empty targetScope
	// are strictly forbidden from reading or writing allowAlways.
	allowCacheEligible := !isProd && !envLookupFailed && risk != RiskDestructive && workspaceSessionID != "" && targetScope != ""
	cacheKey := workspaceSessionID + ":" + targetScope + ":" + toolName
	if allowCacheEligible {
		g.mu.Lock()
		allowed := g.allowAlways[cacheKey]
		g.mu.Unlock()
		if allowed {
			return DecisionAllowAlways, risk, nil
		}
	}

	taskScope := strings.TrimSpace(meta.TaskScope)
	if taskScope == "" {
		taskScope = TaskScopeFromContext(ctx)
	}
	if taskScope == "" {
		taskScope = workspaceSessionID
	}
	invocationID := strings.TrimSpace(meta.InvocationID)
	if invocationID == "" {
		invocationID = InvocationIDFromContext(ctx)
	}
	toolCallID := strings.TrimSpace(meta.ToolCallID)
	if toolCallID == "" {
		toolCallID = ToolCallIDFromContext(ctx)
	}

	approvalID := newID("apr")
	waiterKey := ""
	if invocationID != "" {
		waiterKey = taskScope + ":" + invocationID
	}

	w := &pendingWaiter{
		approvalID:         approvalID,
		workspaceSessionID: workspaceSessionID,
		taskScope:          taskScope,
		toolName:           toolName,
		invocationID:       invocationID,
		toolCallID:         toolCallID,
		waiterKey:          waiterKey,
		risk:               risk,
		isProd:             isProd,
		envUnverified:      envLookupFailed,
		allowCacheEligible: allowCacheEligible,
		cacheKey:           cacheKey,
		ch:                 make(chan terminalResolution, 1),
	}

	// R07: Reserve active (taskScope, invocationId) key atomically BEFORE persisting
	// or publishing so duplicate active invocations are immediately rejected without
	// overwriting an existing waiter. Holding w.resolveMu across CreateApproval and
	// EventApprovalRequested ensures no concurrent Decide/Cancel can race ahead of
	// initial SQLite persistence or emit approval.decided before approval.requested.
	w.resolveMu.Lock()
	g.mu.Lock()
	if waiterKey != "" {
		if _, exists := g.pendingByInvocation[waiterKey]; exists {
			g.mu.Unlock()
			w.resolveMu.Unlock()
			return "duplicate_invocation", risk, fmt.Errorf("%w: %s", ErrDuplicateInvocationID, waiterKey)
		}
		g.pendingByInvocation[waiterKey] = w
	}
	g.pending[approvalID] = w
	g.mu.Unlock()

	rec := store.Approval{
		ID:            approvalID,
		SessionID:     workspaceSessionID,
		TaskScope:     taskScope,
		ToolName:      toolName,
		RiskLevel:     risk,
		Title:         meta.Title,
		Summary:       meta.Summary,
		InputJSON:     json.RawMessage(inputBytes),
		DiffPreview:   meta.DiffPreview,
		ClusterID:     meta.ClusterID,
		TargetScope:   targetScope,
		IsProdTarget:  isProd,
		EnvUnverified: envLookupFailed,
		InvocationID:  invocationID,
		ToolCallID:    toolCallID,
		Status:        "pending",
		CreatedAt:     time.Now().UTC(),
	}
	if g.store != nil {
		if err := g.store.CreateApproval(ctx, rec); err != nil {
			g.detachWaiter(w, false)
			w.resolveMu.Unlock()
			return "error", risk, fmt.Errorf("policy: persist approval: %w", err)
		}
	}

	if g.bus != nil {
		g.bus.Publish(eventbus.Event{
			Type:      eventbus.EventApprovalRequested,
			SessionID: workspaceSessionID,
			Payload:   rec,
		})
	}
	w.resolveMu.Unlock()

	timer := time.NewTimer(g.timeout)
	defer timer.Stop()

	select {
	case res := <-w.ch:
		return res.decision, risk, res.err
	case <-timer.C:
		_, _, res, _ := g.resolveWaiter(
			w,
			DecisionTimeout,
			OutcomeTimedOut,
			"timed out waiting for user decision",
			fmt.Errorf("%w: %s", ErrApprovalTimeout, toolName),
		)
		return res.decision, risk, res.err
	case <-ctx.Done():
		_, _, res, _ := g.resolveWaiter(
			w,
			DecisionCancelled,
			OutcomeCancelled,
			"caller context cancelled",
			ctx.Err(),
		)
		return res.decision, risk, res.err
	}
}

type waiterResolveStatus int

const (
	waiterWon waiterResolveStatus = iota
	waiterAlreadyResolved
	waiterLostToStore
)

func (g *ApprovalGate) detachWaiter(w *pendingWaiter, writeAllowAlways bool) {
	g.mu.Lock()
	if cur, ok := g.pending[w.approvalID]; ok && cur == w {
		delete(g.pending, w.approvalID)
	}
	if w.waiterKey != "" {
		if cur, ok := g.pendingByInvocation[w.waiterKey]; ok && cur == w {
			delete(g.pendingByInvocation, w.waiterKey)
		}
	}
	if writeAllowAlways {
		g.allowAlways[w.cacheKey] = true
	}
	w.resolved = true
	g.mu.Unlock()
}

func sendTerminalResolution(ch chan terminalResolution, res terminalResolution) {
	select {
	case ch <- res:
	default:
	}
}

func terminalResolutionFromStored(w *pendingWaiter, stored store.Approval) terminalResolution {
	note := stored.DecisionNote
	switch stored.Status {
	case DecisionAllow, DecisionAllowAlways:
		return terminalResolution{
			decision: stored.Status,
			outcome:  OutcomeApproved,
			note:     note,
			err:      nil,
		}
	case DecisionDeny:
		return terminalResolution{
			decision: DecisionDeny,
			outcome:  OutcomeRejected,
			note:     note,
			err:      fmt.Errorf("%w: %s (%s)", ErrApprovalDenied, w.toolName, note),
		}
	case DecisionTimeout:
		return terminalResolution{
			decision: DecisionTimeout,
			outcome:  OutcomeTimedOut,
			note:     note,
			err:      fmt.Errorf("%w: %s", ErrApprovalTimeout, w.toolName),
		}
	case DecisionCancelled:
		return terminalResolution{
			decision: DecisionCancelled,
			outcome:  OutcomeCancelled,
			note:     note,
			err:      fmt.Errorf("%w: %s", ErrApprovalCancelled, note),
		}
	default:
		return terminalResolution{
			decision: stored.Status,
			outcome:  outcomeForDecision(stored.Status),
			note:     note,
			err:      fmt.Errorf("%w: approval %s (%s)", ErrApprovalAlreadyDecided, stored.ID, stored.Status),
		}
	}
}

// resolveWaiter is the single authoritative terminal resolution path for an active
// pendingWaiter across Decide, CancelByInvocation, CancelApproval, ctx.Done(), and
// timeout (R07). When g.store != nil, SQLite UpdateApprovalDecisionIfPending is the
// sole persistence winner: allowAlways cache writes, waiter approval wakeups, and
// EventApprovalDecided broadcasts happen strictly AFTER won == true && err == nil.
func (g *ApprovalGate) resolveWaiter(
	w *pendingWaiter,
	decision, outcome, note string,
	resErr error,
) (waiterResolveStatus, store.Approval, terminalResolution, error) {
	w.resolveMu.Lock()
	defer w.resolveMu.Unlock()

	if w.resolved {
		return waiterAlreadyResolved, store.Approval{}, w.finalRes, nil
	}

	if decision == DecisionAllowAlways && (w.risk == RiskDestructive || w.isProd || w.envUnverified) {
		return waiterAlreadyResolved, store.Approval{}, terminalResolution{}, ErrAllowAlwaysDisallowed
	}

	if g.store != nil {
		won, dbErr := g.store.UpdateApprovalDecisionIfPending(context.Background(), w.approvalID, decision, note)
		if dbErr != nil {
			abortErr := fmt.Errorf("policy: persist approval decision: %w", dbErr)
			if resErr != nil {
				abortErr = fmt.Errorf("%w: persist approval decision: %w", resErr, dbErr)
			}
			abortRes := terminalResolution{
				decision: "error",
				outcome:  OutcomeCancelled,
				note:     note,
				err:      abortErr,
			}
			g.detachWaiter(w, false)
			w.finalRes = abortRes
			sendTerminalResolution(w.ch, abortRes)
			return waiterLostToStore, store.Approval{}, abortRes, dbErr
		}

		if !won {
			stored, getErr := g.store.GetApproval(context.Background(), w.approvalID)
			if getErr != nil {
				abortErr := fmt.Errorf("policy: read stored approval decision: %w", getErr)
				if resErr != nil {
					abortErr = fmt.Errorf("%w: read stored approval decision: %w", resErr, getErr)
				}
				abortRes := terminalResolution{
					decision: "error",
					outcome:  OutcomeCancelled,
					note:     note,
					err:      abortErr,
				}
				g.detachWaiter(w, false)
				w.finalRes = abortRes
				sendTerminalResolution(w.ch, abortRes)
				if errors.Is(getErr, store.ErrNotFound) {
					return waiterLostToStore, store.Approval{}, abortRes, ErrApprovalNotFound
				}
				return waiterLostToStore, store.Approval{}, abortRes, getErr
			}

			storedRes := terminalResolutionFromStored(w, stored)
			g.detachWaiter(w, false)
			w.finalRes = storedRes
			sendTerminalResolution(w.ch, storedRes)
			return waiterLostToStore, stored, storedRes, nil
		}
	}

	// Authoritative winner (SQLite CAS won == true && err == nil, or in-memory store == nil).
	writeAllowAlways := decision == DecisionAllowAlways && w.allowCacheEligible
	g.detachWaiter(w, writeAllowAlways)

	winRes := terminalResolution{
		decision: decision,
		outcome:  outcome,
		note:     note,
		err:      resErr,
	}
	w.finalRes = winRes

	now := time.Now().UTC()
	updated := store.Approval{
		ID:            w.approvalID,
		SessionID:     w.workspaceSessionID,
		TaskScope:     w.taskScope,
		ToolName:      w.toolName,
		RiskLevel:     w.risk,
		IsProdTarget:  w.isProd,
		EnvUnverified: w.envUnverified,
		InvocationID:  w.invocationID,
		ToolCallID:    w.toolCallID,
		Status:        decision,
		DecisionNote:  note,
		DecidedAt:     &now,
	}
	if g.store != nil {
		if fetched, err := g.store.GetApproval(context.Background(), w.approvalID); err == nil {
			updated = fetched
		}
	}

	sendTerminalResolution(w.ch, winRes)
	g.publishDecidedFromRecord(updated, decision, outcome, note)
	return waiterWon, updated, winRes, nil
}

// resolvePersistedApproval runs the authoritative SQLite CAS when no active
// in-memory waiter exists for approvalID.
func (g *ApprovalGate) resolvePersistedApproval(
	ctx context.Context,
	approvalID, decision, note string,
) (bool, store.Approval, error) {
	if g.store == nil {
		return false, store.Approval{}, ErrApprovalNotFound
	}
	rec, err := g.store.GetApproval(ctx, approvalID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return false, store.Approval{}, ErrApprovalNotFound
		}
		return false, store.Approval{}, err
	}
	if rec.Status != "pending" {
		return false, rec, nil
	}
	if decision == DecisionAllowAlways && (rec.RiskLevel == RiskDestructive || rec.IsProdTarget || rec.EnvUnverified) {
		return false, store.Approval{}, ErrAllowAlwaysDisallowed
	}

	won, err := g.store.UpdateApprovalDecisionIfPending(ctx, approvalID, decision, note)
	if err != nil {
		return false, store.Approval{}, err
	}
	if !won {
		latest, getErr := g.store.GetApproval(ctx, approvalID)
		if getErr != nil {
			if errors.Is(getErr, store.ErrNotFound) {
				return false, store.Approval{}, ErrApprovalNotFound
			}
			return false, store.Approval{}, getErr
		}
		return false, latest, nil
	}

	updated, getErr := g.store.GetApproval(ctx, approvalID)
	if getErr != nil {
		now := time.Now().UTC()
		updated = rec
		updated.Status = decision
		updated.DecisionNote = note
		updated.DecidedAt = &now
	}
	g.publishDecidedFromRecord(updated, decision, outcomeForDecision(decision), note)
	return true, updated, nil
}

func (g *ApprovalGate) publishDecidedFromRecord(rec store.Approval, decision, outcome, note string) {
	g.publishDecided(ApprovalDecidedPayload{
		ID:           rec.ID,
		ApprovalID:   rec.ID,
		SessionID:    rec.SessionID,
		TaskScope:    rec.TaskScope,
		ToolName:     rec.ToolName,
		InvocationID: rec.InvocationID,
		ToolCallID:   rec.ToolCallID,
		Decision:     decision,
		Status:       rec.Status,
		Outcome:      outcome,
		DecisionNote: rec.DecisionNote,
		Reason:       note,
		DecidedAt:    rec.DecidedAt,
	})
}

func (g *ApprovalGate) publishDecided(payload ApprovalDecidedPayload) {
	if g.bus == nil {
		return
	}
	g.bus.Publish(eventbus.Event{
		Type:      eventbus.EventApprovalDecided,
		SessionID: payload.SessionID,
		Payload:   payload,
	})
}

// Decide resolves a pending approval request and unblocks the waiting MCP tool call.
// R02: Rejects allow_always for Destructive, PROD, or unverified targets server-side.
// R07: Shares authoritative SQLite CAS winner logic with timeout, ctx.Done(),
// CancelApproval, and CancelByInvocation.
func (g *ApprovalGate) Decide(ctx context.Context, approvalID, decision, note string) (store.Approval, error) {
	switch decision {
	case DecisionAllow, DecisionAllowAlways, DecisionDeny:
	default:
		return store.Approval{}, ErrInvalidDecision
	}

	g.mu.Lock()
	w, active := g.pending[approvalID]
	g.mu.Unlock()

	if active {
		var resErr error
		if decision == DecisionDeny {
			resErr = fmt.Errorf("%w: %s (%s)", ErrApprovalDenied, w.toolName, note)
		}
		status, updated, finalRes, err := g.resolveWaiter(w, decision, outcomeForDecision(decision), note, resErr)
		if err != nil {
			return store.Approval{}, err
		}
		switch status {
		case waiterWon:
			return updated, nil
		case waiterLostToStore:
			return updated, fmt.Errorf("%w: approval %s (%s)", ErrApprovalAlreadyDecided, approvalID, updated.Status)
		case waiterAlreadyResolved:
			if g.store == nil {
				return store.Approval{}, fmt.Errorf("%w: approval %s (%s)", ErrApprovalAlreadyDecided, approvalID, finalRes.decision)
			}
		}
	}

	won, rec, err := g.resolvePersistedApproval(ctx, approvalID, decision, note)
	if err != nil {
		return store.Approval{}, err
	}
	if !won {
		return rec, fmt.Errorf("%w: approval %s (%s)", ErrApprovalAlreadyDecided, approvalID, rec.Status)
	}
	return rec, nil
}

// CancelByInvocation explicitly cancels a single pending approval waiter matching
// both trusted taskScope and invocationID (R07). Late or non-matching cancellations
// return (false, "", nil) without affecting any other active or future invocation.
func (g *ApprovalGate) CancelByInvocation(_ context.Context, taskScope, invocationID, reason string) (bool, string, error) {
	taskScope = strings.TrimSpace(taskScope)
	invocationID = strings.TrimSpace(invocationID)
	if taskScope == "" || invocationID == "" {
		return false, "", nil
	}
	key := taskScope + ":" + invocationID
	g.mu.Lock()
	w, ok := g.pendingByInvocation[key]
	g.mu.Unlock()
	if !ok || w.taskScope != taskScope || w.invocationID != invocationID {
		return false, "", nil
	}

	note := strings.TrimSpace(reason)
	if note == "" {
		note = "cancelled by invocation"
	}
	status, _, _, err := g.resolveWaiter(
		w,
		DecisionCancelled,
		OutcomeCancelled,
		note,
		fmt.Errorf("%w: %s", ErrApprovalCancelled, note),
	)
	if err != nil {
		if errors.Is(err, ErrApprovalNotFound) {
			return false, "", nil
		}
		return false, "", err
	}
	if status != waiterWon {
		return false, "", nil
	}
	return true, w.approvalID, nil
}

// CancelApproval explicitly cancels a pending approval by approval ID using the
// same authoritative SQLite CAS winner logic as Decide, timeout, ctx.Done(), and
// CancelByInvocation.
func (g *ApprovalGate) CancelApproval(ctx context.Context, approvalID, reason string) (bool, error) {
	approvalID = strings.TrimSpace(approvalID)
	if approvalID == "" {
		return false, nil
	}
	note := strings.TrimSpace(reason)
	if note == "" {
		note = "cancelled"
	}

	g.mu.Lock()
	w, ok := g.pending[approvalID]
	g.mu.Unlock()

	if ok {
		status, _, _, err := g.resolveWaiter(
			w,
			DecisionCancelled,
			OutcomeCancelled,
			note,
			fmt.Errorf("%w: %s", ErrApprovalCancelled, note),
		)
		if err != nil {
			if errors.Is(err, ErrApprovalNotFound) {
				return false, nil
			}
			return false, err
		}
		return status == waiterWon, nil
	}

	won, _, err := g.resolvePersistedApproval(ctx, approvalID, DecisionCancelled, note)
	if err != nil {
		if errors.Is(err, ErrApprovalNotFound) {
			return false, nil
		}
		return false, err
	}
	return won, nil
}

func outcomeForDecision(decision string) string {
	switch decision {
	case DecisionAllow, DecisionAllowAlways:
		return OutcomeApproved
	case DecisionDeny:
		return OutcomeRejected
	case DecisionTimeout:
		return OutcomeTimedOut
	case DecisionCancelled:
		return OutcomeCancelled
	default:
		return OutcomeRejected
	}
}

func normalizeTargetScope(targetScope, clusterID string) string {
	if s := strings.TrimSpace(targetScope); s != "" {
		return s
	}
	return strings.TrimSpace(clusterID)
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
	if g.store != nil {
		_, _ = g.store.InsertAuditLog(context.Background(), entry)
	}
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
