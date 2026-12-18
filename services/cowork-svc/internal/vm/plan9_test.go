//go:build windows

package vm

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows"
)

func TestPlan9PortsOnReplayAndLiveMount(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	mgr := NewManager(ManagerOptions{})
	p := vmproto.MountPathParams{
		HostPath: t.TempDir(), Mode: vmproto.MountModeRO, ShareName: "staged", Plan9Port: 1,
	}
	if _, err := mgr.MountPath(ctx, p); err != nil {
		t.Fatal(err)
	}
	host, guest := net.Pipe()
	defer host.Close()
	defer guest.Close()
	seen := make(chan vmproto.MountPathParams, 2)
	peer := vmproto.NewPeer(guest, func(_ context.Context, method string, raw json.RawMessage) (any, error) {
		if method == vmproto.MethodMountPath {
			var params vmproto.MountPathParams
			if err := json.Unmarshal(raw, &params); err != nil {
				return nil, err
			}
			seen <- params
		}
		return vmproto.MountPathResult{Mounted: true}, nil
	}, nil)
	go peer.Serve(ctx)
	go mgr.AttachGuestConn(ctx, host)
	checkPort := func() {
		t.Helper()
		select {
		case got := <-seen:
			share, ok := mgr.Plan9().Get(p.ShareName)
			if !ok || got.ShareName != p.ShareName || got.Plan9Port != uint32(share.Port) || got.Plan9Port == 1 {
				t.Fatalf("guest mount %+v, want service-assigned port %d", got, share.Port)
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	checkPort()
	p.ShareName = "live"
	if _, err := mgr.MountPath(ctx, p); err != nil {
		t.Fatal(err)
	}
	checkPort()
	p.ShareName = "foo,cache=loose"
	if _, err := mgr.MountPath(ctx, p); err == nil {
		t.Fatal("unsafe 9p mount option accepted")
	}
}

func TestSystemDriveGateBlocksForbiddenPaths(t *testing.T) {
	blockedPaths := []string{
		`C:\`,
		`C:/`,
		`C:`,
		`c:\`,
		`C:\Windows`,
		`C:\Windows\`,
		`C:\Windows\System32`,
		`C:\Windows\System32\drivers\etc`,
		`C:\Program Files`,
		`C:\Program Files\Common Files`,
		`C:\Program Files (x86)`,
		`C:\Program Files (x86)\Microsoft`,
		`C:\ProgramData`,
		`C:\ProgramData\Microsoft\Crypto`,
		`C:\Users`,
		`C:\Users\`,
		`C:\Users\Default`,
		`C:\Users\All Users`,
		`C:\Users\dev\..\..\Windows\System32`,
		`C:\Users\dev\..`,
		`C:\Users\..`,
		`\\?\C:\Windows`,
		`\\?\C:\Users\dev\project`,
		`\\.\PhysicalDrive0`,
		`\\server\share\folder`,
		`//server/share/folder`,
		`\??\C:\Windows`,
		`C:\Users\dev\project:ads`,
		``,
		`   `,
		`relative\path`,
		`C:relative`,
		"C:\\Users\\dev\\bad\x00path",
	}

	for _, p := range blockedPaths {
		t.Run(p, func(t *testing.T) {
			canonical, err := SystemDriveGate(p)
			if err == nil {
				t.Fatalf("SystemDriveGate(%q) succeeded with %q; expected ErrSystemDriveBlocked", p, canonical)
			}
			if !errors.Is(err, ErrSystemDriveBlocked) {
				t.Fatalf("SystemDriveGate(%q) err = %v, want ErrSystemDriveBlocked", p, err)
			}
		})
	}
}

func TestSystemDriveGateAllowsSafeUserFolders(t *testing.T) {
	base := t.TempDir()
	projDir := filepath.Join(base, "my-project")
	if err := os.MkdirAll(projDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}

	canonical, err := SystemDriveGate(projDir)
	if err != nil {
		t.Fatalf("SystemDriveGate(%q) unexpectedly failed: %v", projDir, err)
	}
	if canonical == "" {
		t.Fatal("expected non-empty canonical path")
	}

	// Forward slashes on a safe user folder should normalize cleanly.
	slashed := filepath.ToSlash(projDir)
	canonical2, err := SystemDriveGate(slashed)
	if err != nil {
		t.Fatalf("SystemDriveGate(%q) unexpectedly failed: %v", slashed, err)
	}
	if canonical2 != canonical {
		t.Fatalf("canonical2 = %q, want %q", canonical2, canonical)
	}
}

func TestValidateWritePathAsUser(t *testing.T) {
	dir := t.TempDir()

	// Validate with current process token (implicit token == 0).
	for _, mode := range []vmproto.MountMode{vmproto.MountModeRO, vmproto.MountModeRW, vmproto.MountModeRWD} {
		got, err := ValidateWritePathAsUser(dir, mode, 0)
		if err != nil {
			t.Fatalf("ValidateWritePathAsUser(mode=%s, token=0): %v", mode, err)
		}
		if got == "" {
			t.Fatalf("empty canonical path for mode=%s", mode)
		}
	}

	// Validate with an explicitly opened Windows process token (same access rights as pipe auth).
	var selfTok windows.Token
	if err := windows.OpenProcessToken(
		windows.CurrentProcess(),
		windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE,
		&selfTok,
	); err != nil {
		t.Fatalf("OpenProcessToken(self): %v", err)
	}
	defer selfTok.Close()

	if _, err := ValidateWritePathAsUser(dir, vmproto.MountModeRW, selfTok); err != nil {
		t.Fatalf("ValidateWritePathAsUser(real token): %v", err)
	}

	// Create a read-only NTFS directory (owner has read/execute only, no write rights)
	// and verify AccessCheck allows RO while denying RW!
	roDir := filepath.Join(dir, "ntfs-ro-dir")
	if err := os.Mkdir(roDir, 0o755); err != nil {
		t.Fatalf("Mkdir(roDir): %v", err)
	}
	tu, err := selfTok.GetTokenUser()
	if err != nil {
		t.Fatalf("GetTokenUser: %v", err)
	}
	userSID := tu.User.Sid.String()
	// Protected DACL granting SYSTEM full access and current user Read+Execute (GRGX) only.
	roSD, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;SY)(A;;GRGX;;;" + userSID + ")")
	if err != nil {
		t.Fatalf("SecurityDescriptorFromString(ro): %v", err)
	}
	roDACL, _, err := roSD.DACL()
	if err != nil {
		t.Fatalf("roSD.DACL: %v", err)
	}
	fullSD, err := windows.SecurityDescriptorFromString("D:P(A;;FA;;;SY)(A;;FA;;;" + userSID + ")")
	if err != nil {
		t.Fatalf("SecurityDescriptorFromString(full): %v", err)
	}
	fullDACL, _, err := fullSD.DACL()
	if err != nil {
		t.Fatalf("fullSD.DACL: %v", err)
	}
	if err := windows.SetNamedSecurityInfo(
		roDir,
		windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		nil, nil, roDACL, nil,
	); err == nil {
		defer func() {
			_ = windows.SetNamedSecurityInfo(
				roDir,
				windows.SE_FILE_OBJECT,
				windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
				nil, nil, fullDACL, nil,
			)
		}()
		if _, err := ValidateWritePathAsUser(roDir, vmproto.MountModeRO, selfTok); err != nil {
			t.Fatalf("ValidateWritePathAsUser(roDir, RO) unexpectedly failed: %v", err)
		}
		if _, err := ValidateWritePathAsUser(roDir, vmproto.MountModeRW, selfTok); !errors.Is(err, ErrPathAccessDenied) {
			t.Fatalf("ValidateWritePathAsUser(roDir, RW) err = %v, want ErrPathAccessDenied", err)
		}
	}

	// Regular file (not a directory) must fail.
	filePath := filepath.Join(dir, "file.txt")
	if err := os.WriteFile(filePath, []byte("hi"), 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	if _, err := ValidateWritePathAsUser(filePath, vmproto.MountModeRW, selfTok); err == nil {
		t.Fatal("expected ValidateWritePathAsUser to reject a non-directory file")
	}

	// System path must still be blocked by systemDriveGate.
	if _, err := ValidateWritePathAsUser(`C:\Windows`, vmproto.MountModeRO, selfTok); !errors.Is(err, ErrSystemDriveBlocked) {
		t.Fatalf("expected ErrSystemDriveBlocked for C:\\Windows, got %v", err)
	}
}

func TestPlan9ShareStateMachine(t *testing.T) {
	mgr := NewPlan9Manager()
	safeDir := t.TempDir()
	validator := func(p string, mode vmproto.MountMode) (string, error) {
		return ValidateWritePathAsUser(p, mode, 0)
	}

	// 1. off -> ro: adds RO Plan9 share to HCS.
	tr, err := mgr.AddPlan9Share("workspace", safeDir, "/mnt/workspace", vmproto.MountModeRO, []string{".env"}, validator)
	if err != nil {
		t.Fatalf("off->ro: %v", err)
	}
	if !tr.HCSChanged || tr.RemoveOld != nil || tr.AddNew == nil {
		t.Fatalf("off->ro expected AddNew only, got %+v", tr)
	}
	if (tr.AddNew.Flags & Plan9ShareFlagReadOnly) == 0 {
		t.Fatalf("off->ro expected Plan9ShareFlagReadOnly, flags=0x%x", tr.AddNew.Flags)
	}
	if mgr.ActiveCount() != 1 {
		t.Fatalf("ActiveCount = %d, want 1", mgr.ActiveCount())
	}

	// 2. ro -> rw: replaces RO Plan9 share with writable HCS share.
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeRW, nil, validator)
	if err != nil {
		t.Fatalf("ro->rw: %v", err)
	}
	if !tr.HCSChanged || tr.RemoveOld == nil || tr.AddNew == nil {
		t.Fatalf("ro->rw expected RemoveOld + AddNew, got %+v", tr)
	}
	if (tr.AddNew.Flags & Plan9ShareFlagReadOnly) != 0 {
		t.Fatalf("ro->rw should clear Plan9ShareFlagReadOnly, flags=0x%x", tr.AddNew.Flags)
	}
	if tr.State.Mode != vmproto.MountModeRW || len(tr.State.HideGlobs) != 1 || tr.State.HideGlobs[0] != ".env" {
		t.Fatalf("unexpected state after ro->rw: %+v", tr.State)
	}

	// 3. rw -> rwd: hypervisor Plan9 share stays writable (no HCS remount needed).
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeRWD, nil, validator)
	if err != nil {
		t.Fatalf("rw->rwd: %v", err)
	}
	if tr.HCSChanged || tr.RemoveOld != nil || tr.AddNew != nil {
		t.Fatalf("rw->rwd should not require HCS modification, got %+v", tr)
	}
	if tr.State.Mode != vmproto.MountModeRWD {
		t.Fatalf("mode = %q, want rwd", tr.State.Mode)
	}

	// 4. rwd -> rw: stays writable, no HCS remount needed.
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeRW, nil, validator)
	if err != nil {
		t.Fatalf("rwd->rw: %v", err)
	}
	if tr.HCSChanged {
		t.Fatalf("rwd->rw should not require HCS modification")
	}

	// 5. rw -> ro: downgrades back to RO at hypervisor layer.
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeRO, nil, validator)
	if err != nil {
		t.Fatalf("rw->ro: %v", err)
	}
	if !tr.HCSChanged || tr.RemoveOld == nil || tr.AddNew == nil || (tr.AddNew.Flags&Plan9ShareFlagReadOnly) == 0 {
		t.Fatalf("rw->ro expected RO swap, got %+v", tr)
	}

	// 6. ro -> off: removes share from HCS and marks inactive.
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeOff, nil, validator)
	if err != nil {
		t.Fatalf("ro->off: %v", err)
	}
	if !tr.HCSChanged || tr.RemoveOld == nil || tr.AddNew != nil || tr.State.Active {
		t.Fatalf("ro->off expected RemoveOld only and Active=false, got %+v", tr)
	}
	if mgr.ActiveCount() != 0 {
		t.Fatalf("ActiveCount = %d, want 0", mgr.ActiveCount())
	}

	// 7. off -> off: idempotent no-op.
	tr, err = mgr.AddPlan9Share("workspace", "", "", vmproto.MountModeOff, nil, validator)
	if err != nil {
		t.Fatalf("off->off: %v", err)
	}
	if tr.HCSChanged || tr.State.Active {
		t.Fatalf("off->off expected no-op, got %+v", tr)
	}

	// 8. System drive rejection maps to vmproto.ErrCodeSystemDriveBlocked.
	_, err = mgr.AddPlan9Share("bad", `C:\Windows\System32`, "/mnt/bad", vmproto.MountModeRO, nil, validator)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeSystemDriveBlocked {
		t.Fatalf("expected ErrCodeSystemDriveBlocked, got %v", err)
	}

	// 9. Invalid mode maps to vmproto.ErrCodeInvalidParams.
	_, err = mgr.AddPlan9Share("badmode", safeDir, "/mnt/badmode", vmproto.MountMode("admin"), nil, validator)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("expected ErrCodeInvalidParams, got %v", err)
	}
}
