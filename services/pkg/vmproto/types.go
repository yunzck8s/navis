package vmproto

import (
	"encoding/json"
	"fmt"
)

// Standard JSON-RPC 2.0 error codes and Navis domain error codes.
const (
	ErrCodeParseError     = -32700
	ErrCodeInvalidRequest = -32600
	ErrCodeMethodNotFound = -32601
	ErrCodeInvalidParams  = -32602
	ErrCodeInternalError  = -32603

	ErrCodeUnauthorized       = -32001
	ErrCodeVMNotRunning       = -32010
	ErrCodeBundleMissing      = -32011
	ErrCodeHyperVUnavailable  = -32012
	ErrCodeSystemDriveBlocked = -32020
	ErrCodeDeleteBlocked      = -32021
	ErrCodeReadOnly           = -32022
	ErrCodePathBlocked        = -32023
	ErrCodeProcessNotFound    = -32030
	ErrCodeGuestDisconnected  = -32040
)

// RPC method names shared across cowork-svc, guestd, navis-vm-darwin, and Electron.
const (
	MethodConfigure        = "configure"
	MethodStartVM          = "startVM"
	MethodStopVM           = "stopVM"
	MethodIsRunning        = "isRunning"
	MethodIsGuestConnected = "isGuestConnected"
	MethodGetHostMemory    = "getHostMemory"
	MethodMountPath        = "mountPath"
	MethodSpawn            = "spawn"
	MethodExec             = "exec"
	MethodFSRead           = "fsRead"
	MethodFSWrite          = "fsWrite"
	MethodWriteStdin       = "writeStdin"
	MethodKill             = "kill"
	MethodIsProcessRunning = "isProcessRunning"
	MethodForwardPort      = "forwardPort"
	MethodRefreshProxy     = "refreshProxy"
	MethodInstallCACerts   = "installCACerts"
	MethodSyncTime         = "syncTime"
	MethodDiagnostics      = "diagnostics"
	MethodStatus           = "status"
	MethodSubscribeEvents  = "subscribeEvents"
)

// JSON-RPC notification (event) names.
const (
	EventStdout          = "stdout"
	EventStderr          = "stderr"
	EventExit            = "exit"
	EventFSDeleteBlocked = "fs_delete_blocked"
	EventVMStateChanged  = "vm_state_changed"
)

// MountMode controls directory access semantics inside the Cowork VM.
type MountMode string

const (
	MountModeRO  MountMode = "ro"  // read-only
	MountModeRW  MountMode = "rw"  // read-write, delete/unlink/rmdir blocked
	MountModeRWD MountMode = "rwd" // read-write-delete allowed
	MountModeOff MountMode = "off" // unmounted / disabled
)

// Valid reports whether m is one of the 4 supported mount modes.
func (m MountMode) Valid() bool {
	switch m {
	case MountModeRO, MountModeRW, MountModeRWD, MountModeOff:
		return true
	default:
		return false
	}
}

// VM lifecycle states.
const (
	VMStateStopped  = "stopped"
	VMStateStarting = "starting"
	VMStateRunning  = "running"
	VMStateStopping = "stopping"
	VMStateError    = "error"
)

// RPCError is a JSON-RPC 2.0 error object.
type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return "<nil>"
	}
	return fmt.Sprintf("rpc error %d: %s", e.Code, e.Message)
}

// Message is the unified JSON-RPC 2.0 envelope for requests, responses, and events.
type Message struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

// IsRequest reports whether m is a JSON-RPC request (has ID and Method).
func (m *Message) IsRequest() bool {
	return len(m.ID) > 0 && string(m.ID) != "null" && m.Method != ""
}

// IsNotification reports whether m is a JSON-RPC notification/event (Method, no ID).
func (m *Message) IsNotification() bool {
	return (len(m.ID) == 0 || string(m.ID) == "null") && m.Method != ""
}

// IsResponse reports whether m is a JSON-RPC response (ID, no Method).
func (m *Message) IsResponse() bool {
	return len(m.ID) > 0 && string(m.ID) != "null" && m.Method == ""
}

// NewRequest constructs a JSON-RPC 2.0 request envelope.
func NewRequest(id any, method string, params any) (*Message, error) {
	idRaw, err := json.Marshal(id)
	if err != nil {
		return nil, err
	}
	var paramsRaw json.RawMessage
	if params != nil {
		paramsRaw, err = json.Marshal(params)
		if err != nil {
			return nil, err
		}
	}
	return &Message{
		JSONRPC: JSONRPCVersion,
		ID:      idRaw,
		Method:  method,
		Params:  paramsRaw,
	}, nil
}

// NewResponse constructs a JSON-RPC 2.0 success response envelope.
func NewResponse(id json.RawMessage, result any) (*Message, error) {
	var resRaw json.RawMessage
	if result != nil {
		b, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		resRaw = b
	} else {
		resRaw = json.RawMessage("null")
	}
	return &Message{
		JSONRPC: JSONRPCVersion,
		ID:      id,
		Result:  resRaw,
	}, nil
}

// NewErrorResponse constructs a JSON-RPC 2.0 error response envelope.
func NewErrorResponse(id json.RawMessage, code int, message string, data any) *Message {
	var dataRaw json.RawMessage
	if data != nil {
		if b, err := json.Marshal(data); err == nil {
			dataRaw = b
		}
	}
	return &Message{
		JSONRPC: JSONRPCVersion,
		ID:      id,
		Error: &RPCError{
			Code:    code,
			Message: message,
			Data:    dataRaw,
		},
	}
}

// NewNotification constructs a JSON-RPC 2.0 notification/event envelope.
func NewNotification(event string, params any) (*Message, error) {
	var paramsRaw json.RawMessage
	if params != nil {
		b, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		paramsRaw = b
	}
	return &Message{
		JSONRPC: JSONRPCVersion,
		Method:  event,
		Params:  paramsRaw,
	}, nil
}

// --- Method Parameter & Result Types ---

type ConfigureParams struct {
	SessionID       string   `json:"sessionId,omitempty"`
	MemoryMB        uint64   `json:"memoryMb,omitempty"`
	CPUCount        uint32   `json:"cpuCount,omitempty"`
	BundleDir       string   `json:"bundleDir,omitempty"`
	SessionDataPath string   `json:"sessionDataPath,omitempty"`
	WorkspaceDir    string   `json:"workspaceDir,omitempty"`
	KernelPath      string   `json:"kernelPath,omitempty"`
	InitrdPath      string   `json:"initrdPath,omitempty"`
	RootfsPath      string   `json:"rootfsPath,omitempty"`
	NavisBinPath    string   `json:"navisBinPath,omitempty"`
	HideGlobs       []string `json:"hideGlobs,omitempty"`
	IdleTimeoutSec  int      `json:"idleTimeoutSec,omitempty"`
}

type ConfigureResult struct {
	Configured  bool   `json:"configured"`
	MemoryMB    uint64 `json:"memoryMb"`
	CPUCount    uint32 `json:"cpuCount"`
	BundleDir   string `json:"bundleDir"`
	BundleReady bool   `json:"bundleReady"`
}

type StartVMParams struct {
	SessionID    string `json:"sessionId,omitempty"`
	WaitForGuest bool   `json:"waitForGuest,omitempty"`
	TimeoutMs    int    `json:"timeoutMs,omitempty"`
}

type StartVMResult struct {
	Started        bool   `json:"started"`
	State          string `json:"state"`
	VMID           string `json:"vmId,omitempty"`
	GuestConnected bool   `json:"guestConnected"`
}

type StopVMParams struct {
	Force     bool `json:"force,omitempty"`
	TimeoutMs int  `json:"timeoutMs,omitempty"`
}

type StopVMResult struct {
	Stopped bool   `json:"stopped"`
	State   string `json:"state"`
}

type IsRunningResult struct {
	Running bool   `json:"running"`
	State   string `json:"state"`
	VMID    string `json:"vmId,omitempty"`
}

type IsGuestConnectedResult struct {
	Connected bool   `json:"connected"`
	State     string `json:"state"`
}

type GetHostMemoryResult struct {
	TotalMB         uint64 `json:"totalMb"`
	AvailableMB     uint64 `json:"availableMb"`
	RecommendedVMMB uint64 `json:"recommendedVmMb"`
}

type MountPathParams struct {
	SessionID string    `json:"sessionId,omitempty"`
	ShareName string    `json:"shareName"`
	Plan9Port uint32    `json:"plan9Port,omitempty"` // HCS vsock port, assigned by the Windows service.
	HostPath  string    `json:"hostPath,omitempty"`
	GuestPath string    `json:"guestPath,omitempty"`
	Mode      MountMode `json:"mode"`
	HideGlobs []string  `json:"hideGlobs,omitempty"`
}

type MountPathResult struct {
	Mounted   bool      `json:"mounted"`
	ShareName string    `json:"shareName"`
	HostPath  string    `json:"hostPath,omitempty"`
	GuestPath string    `json:"guestPath,omitempty"`
	Mode      MountMode `json:"mode"`
}

type SpawnParams struct {
	ProcessID string            `json:"processId,omitempty"`
	Command   string            `json:"command"`
	Args      []string          `json:"args,omitempty"`
	Env       map[string]string `json:"env,omitempty"`
	Cwd       string            `json:"cwd,omitempty"`
	Cols      uint16            `json:"cols,omitempty"`
	Rows      uint16            `json:"rows,omitempty"`
	PTY       bool              `json:"pty,omitempty"`
}

type SpawnResult struct {
	ProcessID string `json:"processId"`
	PID       int    `json:"pid"`
}

type ExecParams struct {
	SessionID      string            `json:"sessionId,omitempty"`
	Command        string            `json:"command"`
	Args           []string          `json:"args,omitempty"`
	Cwd            string            `json:"cwd,omitempty"`
	Env            map[string]string `json:"env,omitempty"`
	Stdin          string            `json:"stdin,omitempty"`
	StdinEncoding  string            `json:"stdinEncoding,omitempty"`  // "utf8" | "base64"
	TimeoutMs      int               `json:"timeoutMs,omitempty"`      // default 30000, max 300000
	MaxOutputBytes int               `json:"maxOutputBytes,omitempty"` // default 262144, max 4194304
}

type ExecResult struct {
	ExitCode   int    `json:"exitCode"`
	Signal     string `json:"signal,omitempty"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	Truncated  bool   `json:"truncated"`
	TimedOut   bool   `json:"timedOut"`
	DurationMs int64  `json:"durationMs"`
}

type FSReadParams struct {
	SessionID string `json:"sessionId,omitempty"`
	Path      string `json:"path"`               // must reside within /sessions/; /run/navis/9p and /mnt/host rejected
	Offset    int64  `json:"offset,omitempty"`
	MaxBytes  int    `json:"maxBytes,omitempty"` // default 1048576, max 8388608
}

type FSReadResult struct {
	Content   string `json:"content"`
	Encoding  string `json:"encoding"` // "utf8" | "base64"
	SizeBytes int64  `json:"sizeBytes"`
	Truncated bool   `json:"truncated"`
	IsDir     bool   `json:"isDir"`
	MtimeMs   int64  `json:"mtimeMs"`
}

type FSWriteParams struct {
	SessionID      string `json:"sessionId,omitempty"`
	Path           string `json:"path"` // must reside within /sessions/
	Content        string `json:"content"`
	Encoding       string `json:"encoding,omitempty"` // "utf8" | "base64"
	CreateDirs     bool   `json:"createDirs,omitempty"`
	AllowOverwrite *bool  `json:"allowOverwrite,omitempty"`
}

type FSWriteResult struct {
	Path         string `json:"path"`
	BytesWritten int    `json:"bytesWritten"`
}

type WriteStdinParams struct {
	ProcessID string `json:"processId"`
	Data      string `json:"data"`
	Encoding  string `json:"encoding,omitempty"` // "utf8" (default) or "base64"
	EOF       bool   `json:"eof,omitempty"`
}

type WriteStdinResult struct {
	Written int `json:"written"`
}

type KillParams struct {
	ProcessID string `json:"processId"`
	Signal    string `json:"signal,omitempty"` // e.g. "SIGTERM", "SIGKILL", "SIGINT"
}

type KillResult struct {
	Killed bool `json:"killed"`
}

type IsProcessRunningParams struct {
	ProcessID string `json:"processId"`
}

type IsProcessRunningResult struct {
	Running  bool `json:"running"`
	PID      int  `json:"pid,omitempty"`
	ExitCode *int `json:"exitCode,omitempty"`
}

type ForwardPortParams struct {
	Protocol  string `json:"protocol,omitempty"` // "tcp" (default)
	HostAddr  string `json:"hostAddr,omitempty"` // e.g. "127.0.0.1:0" or "127.0.0.1:8080"
	GuestPort uint16 `json:"guestPort"`
	Remove    bool   `json:"remove,omitempty"`
}

type ForwardPortResult struct {
	ListeningAddr string `json:"listeningAddr,omitempty"`
	GuestPort     uint16 `json:"guestPort"`
	Active        bool   `json:"active"`
}

type RefreshProxyParams struct {
	HTTPProxy     string `json:"httpProxy,omitempty"`
	HTTPSProxy    string `json:"httpsProxy,omitempty"`
	NoProxy       string `json:"noProxy,omitempty"`
	AutoConfigURL string `json:"autoConfigUrl,omitempty"`
}

type RefreshProxyResult struct {
	Applied bool `json:"applied"`
}

type InstallCACertsParams struct {
	PEMCerts []string `json:"pemCerts"`
}

type InstallCACertsResult struct {
	InstalledCount int `json:"installedCount"`
}

type SyncTimeParams struct {
	UnixNano int64 `json:"unixNano,omitempty"`
}

type SyncTimeResult struct {
	Synced        bool  `json:"synced"`
	GuestUnixNano int64 `json:"guestUnixNano"`
	DriftMs       int64 `json:"driftMs"`
}

type DiagnosticsResult struct {
	ServiceVersion   string   `json:"serviceVersion"`
	Platform         string   `json:"platform"`
	HyperVAvailable  bool     `json:"hyperVAvailable"`
	VMComputeRunning bool     `json:"vmComputeRunning"`
	VMMSRunning      bool     `json:"vmmsRunning"`
	BundleReady      bool     `json:"bundleReady"`
	BundleDir        string   `json:"bundleDir,omitempty"`
	MissingArtifacts []string `json:"missingArtifacts,omitempty"`
	VMState          string   `json:"vmState"`
	GuestConnected   bool     `json:"guestConnected"`
	ActiveShares     int      `json:"activeShares"`
	ActiveProcesses  int      `json:"activeProcesses"`
	ErrorCode        string   `json:"errorCode,omitempty"`
	ActionableHint   string   `json:"actionableHint,omitempty"`
}

type SubscribeEventsParams struct {
	Events []string `json:"events,omitempty"` // empty = subscribe to all events
}

type SubscribeEventsResult struct {
	Subscribed bool `json:"subscribed"`
}

// --- Event Notification Payloads ---

type OutputEvent struct {
	ProcessID string `json:"processId"`
	Data      string `json:"data"`
	Encoding  string `json:"encoding,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

type ExitEvent struct {
	ProcessID string `json:"processId"`
	ExitCode  int    `json:"exitCode"`
	Signal    string `json:"signal,omitempty"`
	Error     string `json:"error,omitempty"`
	Timestamp int64  `json:"timestamp"`
}

type FSDeleteBlockedEvent struct {
	SessionID string    `json:"sessionId,omitempty"`
	ShareName string    `json:"shareName"`
	Path      string    `json:"path"`
	Operation string    `json:"operation"`
	Mode      MountMode `json:"mode"`
	Reason    string    `json:"reason,omitempty"`
	Timestamp int64     `json:"timestamp"`
}

type VMStateChangedEvent struct {
	State          string `json:"state"`
	PreviousState  string `json:"previousState,omitempty"`
	GuestConnected bool   `json:"guestConnected"`
	Reason         string `json:"reason,omitempty"`
	Timestamp      int64  `json:"timestamp"`
}
