// Package types defines shared JSON DTOs, structured errors, WebSocket frame
// contracts, and decoupling interfaces for the Navis pure-Go SSH engine.
package types

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// EventSSHHostState is the EventBus topic emitted when SSH host connection state
// or ~/.ssh/config discovered hosts change.
const EventSSHHostState = "ssh.host.state"

// SshErrorCode enumerates structured error codes matching §4.4 of the SSH architecture plan.
type SshErrorCode string

const (
	ErrCodeAuthFailed            SshErrorCode = "AUTH_FAILED"
	ErrCodeKeyPassphraseRequired SshErrorCode = "KEY_PASSPHRASE_REQUIRED"
	ErrCodeHostKeyMismatch       SshErrorCode = "HOST_KEY_MISMATCH"
	ErrCodeHostKeyUntrusted      SshErrorCode = "HOST_KEY_UNTRUSTED"
	ErrCodePermissionDenied      SshErrorCode = "PERMISSION_DENIED"
	ErrCodeSudoDenied            SshErrorCode = "SUDO_DENIED"
	ErrCodeNotFound              SshErrorCode = "NOT_FOUND"
	ErrCodeFileTooLarge          SshErrorCode = "FILE_TOO_LARGE"
	ErrCodeInvalid               SshErrorCode = "INVALID"
	ErrCodeSftpUnavailable       SshErrorCode = "SFTP_UNAVAILABLE"
	ErrCodeExecRejected          SshErrorCode = "EXEC_REJECTED"
	ErrCodeUnreachable           SshErrorCode = "UNREACHABLE"
	ErrCodeProxyError            SshErrorCode = "PROXY_ERROR"
	ErrCodeTimeout               SshErrorCode = "TIMEOUT"
	ErrCodeVaultLocked           SshErrorCode = "VAULT_LOCKED"
	ErrCodeDaemonDisconnected    SshErrorCode = "DAEMON_DISCONNECTED"
	ErrCodeInternal              SshErrorCode = "INTERNAL"
)

// SshError is the structured domain error used across internal/ssh/* and serialized
// by internal/api/ssh_handlers.go via writeSshErr.
type SshError struct {
	Code       SshErrorCode `json:"code"`
	HTTPStatus int          `json:"httpStatus"`
	Message    string       `json:"message"`
	SshReason  string       `json:"sshReason,omitempty"`
	Details    []string     `json:"details,omitempty"`
	Retryable  bool         `json:"retryable"`
	Err        error        `json:"-"`
}

// ErrorResponse is the wire JSON envelope returned by HTTP handlers on error.
type ErrorResponse struct {
	Error      string       `json:"error"`
	Message    string       `json:"message,omitempty"`
	Code       SshErrorCode `json:"code"`
	HTTPStatus int          `json:"httpStatus"`
	SshReason  string       `json:"sshReason,omitempty"`
	Details    []string     `json:"details,omitempty"`
	Retryable  bool         `json:"retryable"`
}

func (e *SshError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Message
	}
	if e.Err != nil {
		return e.Err.Error()
	}
	return string(e.Code)
}

func (e *SshError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// ToResponse converts an SshError into the HTTP JSON error envelope.
func (e *SshError) ToResponse() ErrorResponse {
	status := e.HTTPStatus
	if status == 0 {
		status = DefaultHTTPStatus(e.Code)
	}
	code := e.Code
	if code == "" {
		code = ErrCodeInternal
	}
	msg := e.Error()
	return ErrorResponse{
		Error:      msg,
		Message:    msg,
		Code:       code,
		HTTPStatus: status,
		SshReason:  e.SshReason,
		Details:    e.Details,
		Retryable:  e.Retryable,
	}
}

// DefaultHTTPStatus maps an SshErrorCode to its canonical HTTP status code.
func DefaultHTTPStatus(code SshErrorCode) int {
	switch code {
	case ErrCodeAuthFailed, ErrCodeKeyPassphraseRequired:
		return http.StatusUnauthorized
	case ErrCodeHostKeyMismatch, ErrCodeHostKeyUntrusted:
		return http.StatusConflict
	case ErrCodePermissionDenied, ErrCodeSudoDenied:
		return http.StatusForbidden
	case ErrCodeNotFound:
		return http.StatusNotFound
	case ErrCodeFileTooLarge:
		return http.StatusRequestEntityTooLarge
	case ErrCodeInvalid:
		return http.StatusBadRequest
	case ErrCodeSftpUnavailable, ErrCodeExecRejected:
		return http.StatusNotImplemented
	case ErrCodeProxyError:
		return http.StatusBadGateway
	case ErrCodeUnreachable, ErrCodeDaemonDisconnected:
		return http.StatusServiceUnavailable
	case ErrCodeTimeout:
		return http.StatusGatewayTimeout
	case ErrCodeVaultLocked:
		return http.StatusLocked
	default:
		return http.StatusInternalServerError
	}
}

// IsRetryableCode reports whether the error class can usually be retried.
func IsRetryableCode(code SshErrorCode) bool {
	switch code {
	case ErrCodeUnreachable, ErrCodeProxyError, ErrCodeTimeout, ErrCodeDaemonDisconnected:
		return true
	default:
		return false
	}
}

// NewError constructs a structured SshError with canonical HTTP status and retryability.
func NewError(code SshErrorCode, message string) *SshError {
	return &SshError{
		Code:       code,
		HTTPStatus: DefaultHTTPStatus(code),
		Message:    message,
		Retryable:  IsRetryableCode(code),
	}
}

// WrapError wraps an underlying error in a structured SshError.
func WrapError(code SshErrorCode, message string, err error) *SshError {
	msg := message
	if msg == "" && err != nil {
		msg = err.Error()
	} else if msg != "" && err != nil {
		msg = fmt.Sprintf("%s: %v", msg, err)
	}
	return &SshError{
		Code:       code,
		HTTPStatus: DefaultHTTPStatus(code),
		Message:    msg,
		Retryable:  IsRetryableCode(code),
		Err:        err,
	}
}

// AsError extracts an *SshError from err if present.
func AsError(err error) (*SshError, bool) {
	var se *SshError
	if errors.As(err, &se) {
		return se, true
	}
	return nil, false
}

// HostStatus represents the connection lifecycle state machine from §3.2.
type HostStatus string

const (
	HostStatusDisconnected   HostStatus = "disconnected"
	HostStatusDialing        HostStatus = "dialing"
	HostStatusHostKeyVerify  HostStatus = "hostkey_verify"
	HostStatusAuthenticating HostStatus = "authenticating"
	HostStatusAwaiting2FA    HostStatus = "awaiting_2fa"
	HostStatusConnected      HostStatus = "connected"
	HostStatusReconnecting   HostStatus = "reconnecting"
	HostStatusAuthFailed     HostStatus = "auth_failed"
	HostStatusUnreachable    HostStatus = "unreachable"
)

// SecretPayload is the decrypted JSON structure encrypted inside secret_ciphertext.
// It MUST NEVER be serialized into API responses or logs.
type SecretPayload struct {
	Password      string `json:"password,omitempty"`
	PrivateKeyPEM string `json:"privateKeyPem,omitempty"`
	Passphrase    string `json:"passphrase,omitempty"`
}

// HasAny reports whether any sensitive field is populated.
func (p SecretPayload) HasAny() bool {
	return p.Password != "" || p.PrivateKeyPEM != "" || p.Passphrase != ""
}

// ProxyJumpHop defines one hop in a multi-hop ProxyJump chain (<= 20 hops).
// Accepts either a JSON string ("hostId" or "user@host:port") or a JSON object.
type ProxyJumpHop struct {
	HostID   string `json:"hostId,omitempty"`
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Username string `json:"username,omitempty"`
}

// String renders the canonical string spec for a ProxyJumpHop.
func (h ProxyJumpHop) String() string {
	if h.HostID != "" {
		return h.HostID
	}
	if h.Host == "" {
		return ""
	}
	var out string
	if h.Username != "" {
		out = h.Username + "@"
	}
	out += h.Host
	if h.Port > 0 && h.Port != 22 {
		out += fmt.Sprintf(":%d", h.Port)
	}
	return out
}

// UnmarshalJSON accepts either a string jump spec or an object ProxyJumpHop.
func (h *ProxyJumpHop) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		s = strings.TrimSpace(s)
		if s == "" {
			return nil
		}
		if strings.ContainsAny(s, "@:.") {
			// Parse [user@]host[:port]
			rest := s
			if at := strings.LastIndex(rest, "@"); at >= 0 {
				h.Username = rest[:at]
				rest = rest[at+1:]
			}
			if colon := strings.LastIndex(rest, ":"); colon > 0 && !strings.Contains(rest[colon+1:], "]") {
				var p int
				if _, err := fmt.Sscanf(rest[colon+1:], "%d", &p); err == nil && p > 0 && p <= 65535 {
					h.Host = strings.Trim(rest[:colon], "[]")
					h.Port = p
					return nil
				}
			}
			h.Host = strings.Trim(rest, "[]")
			h.Port = 22
			return nil
		}
		h.HostID = s
		return nil
	}
	type rawHop ProxyJumpHop
	var obj rawHop
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	*h = ProxyJumpHop(obj)
	return nil
}

// ExternalCredRef points to an optional external credential manager entry.
type ExternalCredRef struct {
	Provider     string `json:"provider,omitempty"` // os_keychain | keepassxc | onepassword
	Reference    string `json:"reference,omitempty"`
	Ref          string `json:"ref,omitempty"`
	Service      string `json:"service,omitempty"`
	Account      string `json:"account,omitempty"`
	DatabasePath string `json:"databasePath,omitempty"`
	EntryTitle   string `json:"entryTitle,omitempty"`
	Field        string `json:"field,omitempty"`
}

// HostOptions holds structured per-host SSH client and terminal options.
type HostOptions struct {
	AuthOrder            []string          `json:"authOrder,omitempty"`
	IdentityFiles        []string          `json:"identityFiles,omitempty"`
	IdentityFilePath     string            `json:"identityFilePath,omitempty"`
	ProxyCommand         string            `json:"proxyCommand,omitempty"`
	KeepaliveIntervalSec int               `json:"keepaliveIntervalSec,omitempty"`
	KeepaliveCountMax    int               `json:"keepaliveCountMax,omitempty"`
	ServerAliveInterval  int               `json:"serverAliveInterval,omitempty"`
	ServerAliveCountMax  int               `json:"serverAliveCountMax,omitempty"`
	ConnectTimeoutSec    int               `json:"connectTimeoutSec,omitempty"`
	TermType             string            `json:"termType,omitempty"`
	StartupCommand       string            `json:"startupCommand,omitempty"`
	InitialCwd           string            `json:"initialCwd,omitempty"`
	Env                  map[string]string `json:"env,omitempty"`
	ShellIntegration     string            `json:"shellIntegration,omitempty"` // inherit | enabled | off
	EnableZmodem         bool              `json:"enableZmodem,omitempty"`
	EnableMonitor        *bool             `json:"enableMonitor,omitempty"`
	MonitorIntervalMs    int               `json:"monitorIntervalMs,omitempty"`
	Encoding             string            `json:"encoding,omitempty"` // utf-8 | gbk
	SshConfigAlias       string            `json:"sshConfigAlias,omitempty"`
}

// HostSummary is the credential-free host view returned by Control APIs.
type HostSummary struct {
	ID              string           `json:"id"`
	GroupID         string           `json:"groupId,omitempty"`
	Source          string           `json:"source"` // manual | ssh_config
	SourcePath      string           `json:"sourcePath,omitempty"`
	Title           string           `json:"title"`
	Host            string           `json:"host"`
	Port            int              `json:"port"`
	Username        string           `json:"username"`
	AuthType        string           `json:"authType"` // password | private_key | agent | interactive | identity | external_vault
	IdentityID      string           `json:"identityId,omitempty"`
	ExternalCred    *ExternalCredRef `json:"externalCred,omitempty"`
	HasSecret       bool             `json:"hasSecret"`
	ProxyJumpChain  []string         `json:"proxyJumpChain"`
	ProxyURL        string           `json:"proxyUrl,omitempty"`
	DisableProxy    bool             `json:"disableProxy"`
	ForwardAgent    bool             `json:"forwardAgent"`
	VerifyHostKey   bool             `json:"verifyHostKey"`
	EnvTag          string           `json:"envTag"` // prod | staging | dev | ""
	ColorAccent     string           `json:"colorAccent,omitempty"`
	Favorite        bool             `json:"favorite"`
	LastConnectedAt *time.Time       `json:"lastConnectedAt,omitempty"`
	ConnectCount    int              `json:"connectCount"`
	Options         HostOptions      `json:"options"`
	Note            string           `json:"note"`
	Status          HostStatus       `json:"status"`
	StatusMessage   string           `json:"statusMessage,omitempty"`
	LatencyMs       *int64           `json:"latencyMs,omitempty"`
	CreatedAt       time.Time        `json:"createdAt"`
	UpdatedAt       time.Time        `json:"updatedAt"`
}

// HostSaveInput is accepted on POST/PUT /api/ssh/hosts. Secret fields are write-only.
type HostSaveInput struct {
	ID             string           `json:"id,omitempty"`
	GroupID        string           `json:"groupId,omitempty"`
	Source         string           `json:"source,omitempty"`
	Title          string           `json:"title"`
	Host           string           `json:"host"`
	Port           int              `json:"port,omitempty"`
	Username       string           `json:"username,omitempty"`
	AuthType       string           `json:"authType,omitempty"`
	IdentityID     string           `json:"identityId,omitempty"`
	ExternalCred   *ExternalCredRef `json:"externalCred,omitempty"`
	Password       string           `json:"password,omitempty"`
	PrivateKey     string           `json:"privateKey,omitempty"`
	PrivateKeyPEM  string           `json:"privateKeyPem,omitempty"`
	Passphrase     string           `json:"passphrase,omitempty"`
	ClearSecret    bool             `json:"clearSecret,omitempty"`
	ProxyJumpChain []ProxyJumpHop   `json:"proxyJumpChain,omitempty"`
	ProxyURL       string           `json:"proxyUrl,omitempty"`
	DisableProxy   bool             `json:"disableProxy,omitempty"`
	ForwardAgent   bool             `json:"forwardAgent,omitempty"`
	VerifyHostKey  *bool            `json:"verifyHostKey,omitempty"`
	EnvTag         string           `json:"envTag,omitempty"`
	ColorAccent    string           `json:"colorAccent,omitempty"`
	Favorite       bool             `json:"favorite,omitempty"`
	Options        HostOptions      `json:"options,omitempty"`
	Note           string           `json:"note,omitempty"`
}

// EffectivePrivateKey returns PrivateKey or PrivateKeyPEM (whichever was provided).
func (in HostSaveInput) EffectivePrivateKey() string {
	if in.PrivateKey != "" {
		return in.PrivateKey
	}
	return in.PrivateKeyPEM
}

// Group represents a nested color folder for organizing SSH hosts.
type Group struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	ParentID  string    `json:"parentId,omitempty"`
	Color     string    `json:"color,omitempty"`
	SortOrder int       `json:"sortOrder"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// GroupReorderItem updates a group's parent and sort order.
type GroupReorderItem struct {
	ID        string `json:"id"`
	ParentID  string `json:"parentId,omitempty"`
	SortOrder int    `json:"sortOrder"`
}

// IdentitySummary is the credential-free SSH identity view returned by Control APIs.
type IdentitySummary struct {
	ID                   string    `json:"id"`
	Name                 string    `json:"name"`
	Kind                 string    `json:"kind"` // password | private_key | interactive
	Username             string    `json:"username,omitempty"`
	PublicKeyFingerprint string    `json:"publicKeyFingerprint,omitempty"`
	HasSecret            bool      `json:"hasSecret"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt"`
}

// IdentitySaveInput is accepted on POST/PUT /api/ssh/identities. Secret fields are write-only.
type IdentitySaveInput struct {
	ID                   string `json:"id,omitempty"`
	Name                 string `json:"name"`
	Kind                 string `json:"kind"` // password | private_key | interactive
	Username             string `json:"username,omitempty"`
	PublicKeyFingerprint string `json:"publicKeyFingerprint,omitempty"`
	Password             string `json:"password,omitempty"`
	PrivateKey           string `json:"privateKey,omitempty"`
	PrivateKeyPEM        string `json:"privateKeyPem,omitempty"`
	Passphrase           string `json:"passphrase,omitempty"`
	ClearSecret          bool   `json:"clearSecret,omitempty"`
}

// EffectivePrivateKey returns PrivateKey or PrivateKeyPEM (whichever was provided).
func (in IdentitySaveInput) EffectivePrivateKey() string {
	if in.PrivateKey != "" {
		return in.PrivateKey
	}
	return in.PrivateKeyPEM
}

// KeyPairGenerateRequest requests pure-Go Ed25519 or RSA-4096 keypair generation.
type KeyPairGenerateRequest struct {
	Name       string `json:"name"`
	Username   string `json:"username,omitempty"`
	Algorithm  string `json:"algorithm"` // ed25519 | rsa-4096
	Comment    string `json:"comment,omitempty"`
	Passphrase string `json:"passphrase,omitempty"`
}

// KeyPairResult returns only public key metadata and saved identity ID (never private key).
type KeyPairResult struct {
	IdentityID        string          `json:"identityId"`
	Identity          IdentitySummary `json:"identity"`
	Algorithm         string          `json:"algorithm"`
	PublicKey         string          `json:"publicKey"`
	SHA256Fingerprint string          `json:"sha256Fingerprint"`
	MD5Fingerprint    string          `json:"md5Fingerprint"`
}

// KnownHost records a trusted SSH server public key fingerprint.
type KnownHost struct {
	HostPort          string    `json:"hostPort"`
	KeyType           string    `json:"keyType"`
	SHA256Fingerprint string    `json:"sha256Fingerprint"`
	MD5Fingerprint    string    `json:"md5Fingerprint"`
	PublicKeyBase64   string    `json:"publicKeyBase64"`
	FirstTrustedAt    time.Time `json:"firstTrustedAt"`
	LastTrustedAt     time.Time `json:"lastTrustedAt"`
}

// ConfigSource describes an OpenSSH config file discovered by the config watcher.
type ConfigSource struct {
	ID            string     `json:"id"`
	Kind          string     `json:"kind"` // default | include | wsl | custom
	Path          string     `json:"path"`
	Enabled       bool       `json:"enabled"`
	IsPrimary     bool       `json:"isPrimary"`
	Exists        bool       `json:"exists"`
	HostCount     int        `json:"hostCount"`
	LastScannedAt *time.Time `json:"lastScannedAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
}

// TestConnectionResult reports SSH dial + handshake + auth verification outcome.
type TestConnectionResult struct {
	OK             bool           `json:"ok"`
	LatencyMs      int64          `json:"latencyMs"`
	ServerVersion  string         `json:"serverVersion,omitempty"`
	HostKeyType    string         `json:"hostKeyType,omitempty"`
	HostKeySHA256  string         `json:"hostKeySha256,omitempty"`
	AuthMethodUsed string         `json:"authMethodUsed,omitempty"`
	HopCount       int            `json:"hopCount,omitempty"`
	Error          *ErrorResponse `json:"error,omitempty"`
	ErrorMessage   string         `json:"errorMessage,omitempty"`
	ErrorCode      SshErrorCode   `json:"errorCode,omitempty"`
}

// PingHostResult reports TCP reachability and RTT latency for a host.
type PingHostResult struct {
	HostID    string `json:"hostId"`
	Reachable bool   `json:"reachable"`
	LatencyMs *int64 `json:"latencyMs,omitempty"`
	Error     string `json:"error,omitempty"`
	CheckedAt string `json:"checkedAt"`
}

// StreamLease holds a single-use short-lived token for /ws/ssh.
type StreamLease struct {
	WSURL       string `json:"wsUrl"`
	StreamToken string `json:"streamToken"`
	ExpiresAt   string `json:"expiresAt"`
	HostID      string `json:"hostId,omitempty"`
}

// HostStateEvent is emitted on EventBus under EventSSHHostState.
type HostStateEvent struct {
	HostID        string     `json:"hostId,omitempty"`
	Status        HostStatus `json:"status,omitempty"`
	StatusMessage string     `json:"statusMessage,omitempty"`
	Reason        string     `json:"reason,omitempty"`
	Added         []string   `json:"added,omitempty"`
	Updated       []string   `json:"updated,omitempty"`
	Deleted       []string   `json:"deleted,omitempty"`
}
