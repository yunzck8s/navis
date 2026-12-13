//go:build windows

package pipe

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modKernel32                     = windows.NewLazySystemDLL("kernel32.dll")
	procGetNamedPipeClientProcessId = modKernel32.NewProc("GetNamedPipeClientProcessId")
)

const localSystemSID = "S-1-5-18"

// ClientToken holds the extracted Windows peer identity and opened primary process
// token for a Named Pipe client connection. Callers MUST invoke Close when done.
type ClientToken struct {
	Identity PeerIdentity
	Token    windows.Token
}

// Close releases the underlying Windows process token handle.
func (ct *ClientToken) Close() error {
	if ct == nil || ct.Token == 0 {
		return nil
	}
	err := ct.Token.Close()
	ct.Token = 0
	return err
}

// fdProvider is implemented by go-winio's named pipe connections (*win32Pipe / *win32MessageBytePipe).
type fdProvider interface {
	Fd() uintptr
}

// GetClientTokenFromConn extracts the Windows client PID, user SID, full executable
// image path, and process token from an accepted Named Pipe connection using:
//
//	GetNamedPipeClientProcessId -> OpenProcess -> QueryFullProcessImageNameW -> OpenProcessToken
func GetClientTokenFromConn(conn net.Conn) (*ClientToken, error) {
	if conn == nil {
		return nil, errors.New("pipe: nil connection")
	}
	fp, ok := conn.(fdProvider)
	if !ok {
		return nil, fmt.Errorf("pipe: connection type %T does not expose a Windows pipe handle", conn)
	}
	pipeHandle := windows.Handle(fp.Fd())
	if pipeHandle == 0 || pipeHandle == windows.InvalidHandle {
		return nil, errors.New("pipe: invalid Windows pipe handle")
	}

	var pid uint32
	r1, _, e1 := procGetNamedPipeClientProcessId.Call(
		uintptr(pipeHandle),
		uintptr(unsafe.Pointer(&pid)),
	)
	if r1 == 0 {
		if e1 != nil && e1 != syscall.Errno(0) {
			return nil, fmt.Errorf("pipe: GetNamedPipeClientProcessId: %w", e1)
		}
		return nil, errors.New("pipe: GetNamedPipeClientProcessId failed")
	}
	if pid == 0 {
		return nil, errors.New("pipe: GetNamedPipeClientProcessId returned PID 0")
	}

	return inspectProcessToken(pid)
}

func inspectProcessToken(pid uint32) (*ClientToken, error) {
	procHandle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return nil, fmt.Errorf("pipe: OpenProcess(pid=%d): %w", pid, err)
	}
	defer windows.CloseHandle(procHandle)

	imagePath, err := queryProcessImagePath(procHandle)
	if err != nil {
		return nil, fmt.Errorf("pipe: QueryFullProcessImageNameW(pid=%d): %w", pid, err)
	}

	var token windows.Token
	// Request TOKEN_QUERY|TOKEN_DUPLICATE so downstream AccessCheck can duplicate into
	// an impersonation token; fall back to TOKEN_QUERY if duplication is restricted.
	if err := windows.OpenProcessToken(procHandle, windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE, &token); err != nil {
		if err2 := windows.OpenProcessToken(procHandle, windows.TOKEN_QUERY, &token); err2 != nil {
			return nil, fmt.Errorf("pipe: OpenProcessToken(pid=%d): %w", pid, err2)
		}
	}

	tu, err := token.GetTokenUser()
	if err != nil {
		_ = token.Close()
		return nil, fmt.Errorf("pipe: GetTokenUser(pid=%d): %w", pid, err)
	}
	sidStr := tu.User.Sid.String()

	var username string
	if acct, dom, _, err := tu.User.Sid.LookupAccount(""); err == nil {
		if dom != "" {
			username = dom + `\` + acct
		} else {
			username = acct
		}
	}

	return &ClientToken{
		Identity: PeerIdentity{
			PID:            pid,
			UserSID:        sidStr,
			Username:       username,
			ExecutablePath: imagePath,
		},
		Token: token,
	}, nil
}

func queryProcessImagePath(procHandle windows.Handle) (string, error) {
	bufSize := uint32(1024)
	for attempts := 0; attempts < 4; attempts++ {
		buf := make([]uint16, bufSize)
		size := bufSize
		err := windows.QueryFullProcessImageName(procHandle, 0, &buf[0], &size)
		if err == nil {
			return windows.UTF16ToString(buf[:size]), nil
		}
		if errors.Is(err, windows.ERROR_INSUFFICIENT_BUFFER) {
			bufSize *= 2
			continue
		}
		return "", err
	}
	return "", errors.New("process image path exceeds buffer limit")
}

// GetCurrentProcessUserSID returns the Windows user SID string of the current process.
func GetCurrentProcessUserSID() (string, error) {
	tok, err := windows.OpenCurrentProcessToken()
	if err != nil {
		return "", fmt.Errorf("pipe: OpenCurrentProcessToken: %w", err)
	}
	defer tok.Close()

	tu, err := tok.GetTokenUser()
	if err != nil {
		return "", fmt.Errorf("pipe: GetTokenUser(self): %w", err)
	}
	return tu.User.Sid.String(), nil
}

// BuildDefaultPipeSDDL builds a Windows SDDL security descriptor for the Named Pipe.
// When allowAnyClient is false and the process runs under a normal user account,
// access is restricted to SYSTEM, Administrators, and the current user SID.
// When running as LocalSystem (Windows Service) or when allowAnyClient is true,
// Authenticated Users are permitted at the pipe DACL so StrictPeerVerifier can
// inspect and enforce per-caller policy on interactive user clients.
func BuildDefaultPipeSDDL(allowAnyClient bool) (string, error) {
	if allowAnyClient {
		return "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)", nil
	}
	sid, err := GetCurrentProcessUserSID()
	if err != nil {
		return "", err
	}
	if strings.EqualFold(sid, localSystemSID) {
		return "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;AU)", nil
	}
	return fmt.Sprintf("D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;%s)", sid), nil
}

// StrictPeerVerifier enforces Windows caller identity checks via GetClientTokenFromConn.
type StrictPeerVerifier struct {
	Policy     StrictPolicy
	defaultSID string
	extract    func(net.Conn) (*ClientToken, error)
}

// NewStrictPeerVerifier creates a StrictPeerVerifier with the supplied policy.
// If policy.RequireSameUser is true and ExpectedSID is empty, the current process's
// Windows user SID is captured as the default required SID.
func NewStrictPeerVerifier(policy StrictPolicy) (*StrictPeerVerifier, error) {
	defaultSID := strings.TrimSpace(policy.ExpectedSID)
	if defaultSID == "" && policy.RequireSameUser && len(policy.AllowedSIDs) == 0 {
		sid, err := GetCurrentProcessUserSID()
		if err != nil {
			return nil, err
		}
		defaultSID = sid
	}
	return &StrictPeerVerifier{
		Policy:     policy,
		defaultSID: defaultSID,
		extract:    GetClientTokenFromConn,
	}, nil
}

// Verify extracts the client's Windows token and evaluates StrictPolicy.
func (v *StrictPeerVerifier) Verify(_ context.Context, conn net.Conn) (*PeerIdentity, error) {
	extract := v.extract
	if extract == nil {
		extract = GetClientTokenFromConn
	}
	ct, err := extract(conn)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnauthorizedPeer, err)
	}
	defer ct.Close()

	id := ct.Identity
	if err := v.Policy.ValidateIdentity(&id, v.defaultSID); err != nil {
		return nil, err
	}
	return &id, nil
}

// AllowAnyPeerVerifier permits any client connection (for --allow-any-client dev/test only).
// It still extracts PeerIdentity on a best-effort basis for logging and diagnostics.
type AllowAnyPeerVerifier struct{}

func (AllowAnyPeerVerifier) Verify(_ context.Context, conn net.Conn) (*PeerIdentity, error) {
	if ct, err := GetClientTokenFromConn(conn); err == nil {
		defer ct.Close()
		id := ct.Identity
		return &id, nil
	}
	return &PeerIdentity{PID: 0, UserSID: "anonymous", ExecutablePath: "unknown"}, nil
}

type clientTokenCtxKey struct{}

// ContextWithClientToken attaches a Windows process token handle to ctx.
// The handle's lifetime is managed by the caller that inserted it (e.g. Server session).
func ContextWithClientToken(ctx context.Context, tok windows.Token) context.Context {
	return context.WithValue(ctx, clientTokenCtxKey{}, tok)
}

// ClientTokenFromContext retrieves the Windows process token from ctx, if present.
func ClientTokenFromContext(ctx context.Context) (windows.Token, bool) {
	tok, ok := ctx.Value(clientTokenCtxKey{}).(windows.Token)
	return tok, ok && tok != 0
}
