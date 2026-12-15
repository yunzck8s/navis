package types

import (
	"context"
	"encoding/json"
)

// HostKeyPrompt is emitted when a host key is first seen or changed during handshake.
type HostKeyPrompt struct {
	PromptID       string `json:"promptId"`
	HostID         string `json:"hostId"`
	HostPort       string `json:"hostPort"`
	KeyType        string `json:"keyType"`
	SHA256         string `json:"sha256"`
	MD5            string `json:"md5"`
	Reason         string `json:"reason"` // first_seen | changed
	PreviousSHA256 string `json:"previousSha256,omitempty"`
}

// Auth2FAPromptItem represents a single question in a keyboard-interactive challenge.
type Auth2FAPromptItem struct {
	Prompt string `json:"prompt"`
	Echo   bool   `json:"echo"`
}

// Auth2FAPrompt is emitted when an SSH server requests keyboard-interactive / 2FA input.
type Auth2FAPrompt struct {
	PromptID    string              `json:"promptId"`
	HostID      string              `json:"hostId"`
	Name        string              `json:"name"`
	Instruction string              `json:"instruction"`
	Prompts     []Auth2FAPromptItem `json:"prompts"`
}

// OscEvent represents passive OSC 7 (or M3 OSC 633) events detected in a PTY stream.
type OscEvent struct {
	Kind       string `json:"kind"` // cwd | cmd_start | cmd_exec | cmd_end
	CWD        string `json:"cwd,omitempty"`
	Command    string `json:"command,omitempty"`
	ExitCode   *int   `json:"exitCode,omitempty"`
	DurationMs *int64 `json:"durationMs,omitempty"`
}

// WsClientFrame is the multiplexed client->server frame envelope for /ws/ssh (§4.3).
type WsClientFrame struct {
	Op               string   `json:"op"`
	ReqID            string   `json:"reqId,omitempty"`
	StreamToken      string   `json:"streamToken,omitempty"`
	HostID           string   `json:"hostId,omitempty"`
	Cols             int      `json:"cols,omitempty"`
	Rows             int      `json:"rows,omitempty"`
	TermType         string   `json:"termType,omitempty"`
	InitialCwd       string   `json:"initialCwd,omitempty"`
	ShellIntegration string   `json:"shellIntegration,omitempty"`
	EnableZmodem     bool     `json:"enableZmodem,omitempty"`
	DataBase64       string   `json:"dataBase64,omitempty"`
	Sections         []string `json:"sections,omitempty"`
	IntervalMs       int      `json:"intervalMs,omitempty"`
	ConflictID       string   `json:"conflictId,omitempty"`
	Decision         string   `json:"decision,omitempty"`
	ApplyAll         bool     `json:"applyAll,omitempty"`
	PromptID         string   `json:"promptId,omitempty"`
	Answers          []string `json:"answers,omitempty"`
	Cancelled        bool     `json:"cancelled,omitempty"`
	OfferID          string   `json:"offerId,omitempty"`
	Action           string   `json:"action,omitempty"`
	TargetDir        string   `json:"targetDir,omitempty"`
}

// WsServerFrame is the multiplexed server->client frame envelope for /ws/ssh (§4.3).
type WsServerFrame struct {
	Op                     string              `json:"op"`
	ReqID                  string              `json:"reqId,omitempty"`
	ExpiresAt              string              `json:"expiresAt,omitempty"`
	SessionID              string              `json:"sessionId,omitempty"`
	HostID                 string              `json:"hostId,omitempty"`
	AgentForwarded         bool                `json:"agentForwarded,omitempty"`
	ShellIntegrationActive bool                `json:"shellIntegrationActive,omitempty"`
	DataBase64             string              `json:"dataBase64,omitempty"`
	Kind                   string              `json:"kind,omitempty"`
	CWD                    string              `json:"cwd,omitempty"`
	Command                string              `json:"command,omitempty"`
	ExitCode               *int                `json:"exitCode,omitempty"`
	DurationMs             *int64              `json:"durationMs,omitempty"`
	Reason                 string              `json:"reason,omitempty"`
	Payload                json.RawMessage     `json:"payload,omitempty"`
	State                  string              `json:"state,omitempty"`
	ThrottleMultiplier     int                 `json:"throttleMultiplier,omitempty"`
	JobID                  string              `json:"jobId,omitempty"`
	Status                 string              `json:"status,omitempty"`
	BytesDone              int64               `json:"bytesDone,omitempty"`
	BytesTotal             int64               `json:"bytesTotal,omitempty"`
	SpeedBps               int64               `json:"speedBps,omitempty"`
	CurrentFile            string              `json:"currentFile,omitempty"`
	ConflictID             string              `json:"conflictId,omitempty"`
	Path                   string              `json:"path,omitempty"`
	ExistingSize           int64               `json:"existingSize,omitempty"`
	IncomingSize           int64               `json:"incomingSize,omitempty"`
	PromptID               string              `json:"promptId,omitempty"`
	HostPort               string              `json:"hostPort,omitempty"`
	KeyType                string              `json:"keyType,omitempty"`
	SHA256                 string              `json:"sha256,omitempty"`
	MD5                    string              `json:"md5,omitempty"`
	PreviousSHA256         string              `json:"previousSha256,omitempty"`
	Name                   string              `json:"name,omitempty"`
	Instruction            string              `json:"instruction,omitempty"`
	Prompts                []Auth2FAPromptItem `json:"prompts,omitempty"`
	OfferID                string              `json:"offerId,omitempty"`
	FileName               string              `json:"fileName,omitempty"`
	SizeBytes              int64               `json:"sizeBytes,omitempty"`
	Code                   SshErrorCode        `json:"code,omitempty"`
	Message                string              `json:"message,omitempty"`
	DroppedCount           int                 `json:"droppedCount,omitempty"`
}

// SshAuditEntry represents a unified SSH UI or MCP audit entry returned by GET /api/ssh/audit.
type SshAuditEntry struct {
	ID            int64  `json:"id"`
	Actor         string `json:"actor"` // ui | mcp
	HostID        string `json:"hostId,omitempty"`
	ToolName      string `json:"toolName"`
	RiskTier      string `json:"riskTier"`
	Decision      string `json:"decision"`
	ArgsSummary   string `json:"argsSummary"`
	ResultSummary string `json:"resultSummary"`
	ErrorText     string `json:"errorText,omitempty"`
	DurationMs    int64  `json:"durationMs"`
	CreatedAt     string `json:"createdAt"`
}

// HostKeyDecider resolves pending host key verification prompts.
type HostKeyDecider interface {
	Decide(promptID, decision string) error
}

// Auth2FAReplier resolves pending keyboard-interactive 2FA prompts.
type Auth2FAReplier interface {
	Reply2FA(promptID string, answers []string, cancelled bool) error
}

// PTYOpenRequest specifies parameters for opening a new SSH PTY session.
type PTYOpenRequest struct {
	SessionID        string
	HostID           string
	Cols             int
	Rows             int
	TermType         string
	InitialCwd       string
	ShellIntegration string
	EnableZmodem     bool
}

// PTYOpenInfo summarizes a newly opened PTY session.
type PTYOpenInfo struct {
	SessionID              string
	HostID                 string
	AgentForwarded         bool
	ShellIntegrationActive bool
}

// PTYCallbacks receives streaming output, passive OSC events, ZMODEM offers, and exit notifications.
type PTYCallbacks struct {
	OnOutput      func(data []byte)
	OnOSC         func(ev OscEvent)
	OnZmodemOffer func(offerID, fileName string, sizeBytes int64)
	OnExit        func(exitCode int, reason string)
}

// PTYSessionManager is the interface consumed by stream.WSHub for PTY multiplexing.
type PTYSessionManager interface {
	Open(ctx context.Context, req PTYOpenRequest, cb PTYCallbacks) (PTYOpenInfo, error)
	WriteInput(sessionID string, data []byte) error
	Resize(sessionID string, cols, rows int) error
	CloseSession(sessionID string) error
	CloseAll()
}

// MonitorFrameHandler is an optional M2 extension hook plugged into stream.WSHub.
type MonitorFrameHandler interface {
	HandleSubscribe(ctx context.Context, reqID, hostID string, sections []string, intervalMs int, send func(WsServerFrame)) error
	HandleResetBackoff(ctx context.Context, hostID string) error
}

// TransferFrameHandler is an optional M2 extension hook plugged into stream.WSHub.
type TransferFrameHandler interface {
	HandleSubscribe(ctx context.Context, reqID, hostID string, send func(WsServerFrame)) error
	HandleConflictDecision(conflictID, decision string, applyAll bool) error
}

// ZmodemFrameHandler is an optional M3 extension hook plugged into stream.WSHub.
type ZmodemFrameHandler interface {
	HandleDecision(offerID, action, targetDir string) error
}
