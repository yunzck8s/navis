//go:build windows

package vm

import (
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows"
)

var (
	modAdvapi32     = windows.NewLazySystemDLL("advapi32.dll")
	procAccessCheck = modAdvapi32.NewProc("AccessCheck")
)

type winGenericMapping struct {
	GenericRead    uint32
	GenericWrite   uint32
	GenericExecute uint32
	GenericAll     uint32
}

const (
	// WinNT directory access masks matching FILE_ADD_FILE / FILE_ADD_SUBDIRECTORY / FILE_ALL_ACCESS.
	fileAddFile         uint32 = windows.FILE_WRITE_DATA  // 0x0002
	fileAddSubdirectory uint32 = windows.FILE_APPEND_DATA // 0x0004
	fileAllAccess       uint32 = windows.STANDARD_RIGHTS_REQUIRED | windows.SYNCHRONIZE | 0x01FF
)

var fileGenericMapping = winGenericMapping{
	GenericRead:    windows.FILE_GENERIC_READ,
	GenericWrite:   windows.FILE_GENERIC_WRITE,
	GenericExecute: windows.FILE_GENERIC_EXECUTE,
	GenericAll:     fileAllAccess,
}

type callerTokenCtxKey struct{}

// WithCallerToken attaches a Windows process token to ctx so ValidateWritePathAsUser
// checks NTFS DACL permissions against the actual Named Pipe client identity.
func WithCallerToken(ctx context.Context, token windows.Token) context.Context {
	return context.WithValue(ctx, callerTokenCtxKey{}, token)
}

// CallerTokenFromContext returns the caller's Windows process token from ctx, if any.
func CallerTokenFromContext(ctx context.Context) windows.Token {
	tok, _ := ctx.Value(callerTokenCtxKey{}).(windows.Token)
	return tok
}

// ValidateWritePathAsUser validates rawPath through systemDriveGate, verifies it exists
// as a directory, and checks NTFS DACL permissions using Windows AccessCheck against
// callerToken (or the current process token if callerToken == 0).
func ValidateWritePathAsUser(rawPath string, mode vmproto.MountMode, callerToken windows.Token) (string, error) {
	canonical, err := systemDriveGate(rawPath)
	if err != nil {
		return "", err
	}

	fi, err := os.Stat(canonical)
	if err != nil {
		return "", fmt.Errorf("host path %q does not exist or cannot be stated: %w", canonical, err)
	}
	if !fi.IsDir() {
		return "", fmt.Errorf("host path %q is not a directory", canonical)
	}

	if mode == vmproto.MountModeOff {
		return canonical, nil
	}

	desiredAccess := uint32(windows.FILE_LIST_DIRECTORY | windows.FILE_TRAVERSE)
	if mode == vmproto.MountModeRW || mode == vmproto.MountModeRWD {
		desiredAccess |= fileAddFile | fileAddSubdirectory
	}

	if err := checkDirectoryAccess(canonical, desiredAccess, callerToken); err != nil {
		return "", err
	}
	return canonical, nil
}

func checkDirectoryAccess(dirPath string, desiredAccess uint32, callerToken windows.Token) error {
	sd, err := windows.GetNamedSecurityInfo(
		dirPath,
		windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.GROUP_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION,
	)
	if err != nil {
		// Filesystems without Windows security descriptors (e.g. FAT/exFAT) return
		// ERROR_NOT_SUPPORTED or ERROR_INVALID_FUNCTION. Fall back to basic dir check.
		if errors.Is(err, windows.ERROR_NOT_SUPPORTED) || errors.Is(err, windows.ERROR_INVALID_FUNCTION) {
			return fallbackDirAccessCheck(dirPath, desiredAccess)
		}
		return fmt.Errorf("%w: GetNamedSecurityInfo(%q): %v", ErrPathAccessDenied, dirPath, err)
	}
	if sd == nil {
		return fallbackDirAccessCheck(dirPath, desiredAccess)
	}
	defer runtime.KeepAlive(sd)

	srcToken := callerToken
	var ownedToken windows.Token
	if srcToken == 0 {
		if err := windows.OpenProcessToken(
			windows.CurrentProcess(),
			windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE,
			&ownedToken,
		); err != nil {
			return fmt.Errorf("%w: OpenProcessToken(self): %v", ErrPathAccessDenied, err)
		}
		srcToken = ownedToken
		defer ownedToken.Close()
	}

	var impToken windows.Token
	err = windows.DuplicateTokenEx(
		srcToken,
		windows.TOKEN_QUERY,
		nil,
		windows.SecurityImpersonation,
		windows.TokenImpersonation,
		&impToken,
	)
	if err != nil {
		return fmt.Errorf("%w: DuplicateTokenEx: %v", ErrPathAccessDenied, err)
	}
	defer impToken.Close()

	var privBuf [512]byte
	privLen := uint32(len(privBuf))
	var grantedAccess uint32
	var accessStatus int32

	r1, _, e1 := procAccessCheck.Call(
		uintptr(unsafe.Pointer(sd)),
		uintptr(impToken),
		uintptr(desiredAccess),
		uintptr(unsafe.Pointer(&fileGenericMapping)),
		uintptr(unsafe.Pointer(&privBuf[0])),
		uintptr(unsafe.Pointer(&privLen)),
		uintptr(unsafe.Pointer(&grantedAccess)),
		uintptr(unsafe.Pointer(&accessStatus)),
	)
	if r1 == 0 {
		if e1 != nil && e1 != syscall.Errno(0) {
			return fmt.Errorf("%w: AccessCheck(%q): %v", ErrPathAccessDenied, dirPath, e1)
		}
		return fmt.Errorf("%w: AccessCheck(%q) failed", ErrPathAccessDenied, dirPath)
	}
	if accessStatus == 0 {
		return fmt.Errorf("%w: access denied for %q (desired=0x%x)", ErrPathAccessDenied, dirPath, desiredAccess)
	}
	return nil
}

func fallbackDirAccessCheck(dirPath string, desiredAccess uint32) error {
	f, err := os.Open(dirPath)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPathAccessDenied, err)
	}
	_ = f.Close()
	if desiredAccess&(fileAddFile|fileAddSubdirectory) != 0 {
		tmp, err := os.CreateTemp(dirPath, ".navis-write-check-*")
		if err != nil {
			return fmt.Errorf("%w: write check failed on %q: %v", ErrPathAccessDenied, dirPath, err)
		}
		name := tmp.Name()
		_ = tmp.Close()
		_ = os.Remove(name)
	}
	return nil
}
