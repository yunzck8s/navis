//go:build linux

package daemon

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"syscall"

	"github.com/mdlayher/vsock"
	"github.com/yunzck8s/navis/services/fsguard"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	defaultPlan9BaseDir    = "/run/navis/9p"
	defaultVirtioFSBaseDir = "/mnt/host"
)

type linuxMountState struct {
	backingDir string
	guestPath  string
	mounted9p  bool
	fuseSrv    *fsguard.FUSEServer
}

type linuxMounter struct {
	mu              sync.Mutex
	baseDir         string
	virtioFSBaseDir string
	mounts          map[string]*linuxMountState
}

func newDefaultMounter() Mounter {
	return &linuxMounter{
		baseDir:         defaultPlan9BaseDir,
		virtioFSBaseDir: defaultVirtioFSBaseDir,
		mounts:          make(map[string]*linuxMountState),
	}
}

func mountPlan9(ctx context.Context, req MountRequest, target string) error {
	var flags uintptr
	if req.Mode == vmproto.MountModeRO {
		flags |= syscall.MS_RDONLY
	}
	if req.Plan9Port == 0 {
		return syscall.Mount(req.ShareName, target, "9p", flags, "trans=virtio,version=9p2000.L,cache=none")
	}

	// HCS exposes a Plan9 server over AF_VSOCK. The kernel takes its own
	// reference to the socket during mount, before Control releases the fd.
	conn, err := vsock.DialContext(ctx, vsock.Host, req.Plan9Port, nil)
	if err != nil {
		return fmt.Errorf("dial HCS Plan9 port %d: %w", req.Plan9Port, err)
	}
	defer conn.Close()
	raw, err := conn.SyscallConn()
	if err != nil {
		return err
	}
	var mountErr error
	if err := raw.Control(func(fd uintptr) {
		opts := fmt.Sprintf("trans=fd,rfdno=%d,wfdno=%d,msize=65536,version=9p2000.L,cache=none,aname=%s", fd, fd, req.ShareName)
		mountErr = syscall.Mount(req.ShareName, target, "9p", flags, opts)
	}); err != nil {
		return err
	}
	return mountErr
}

func (m *linuxMounter) Mount(ctx context.Context, req MountRequest) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	backingDir := req.BackingDir
	mounted9p := false
	if backingDir == "" {
		// On macOS Virtualization.framework, navis-init mounts the VirtioFS
		// VZMultipleDirectoryShare at /mnt/host/<shareName>. Detect and wrap it
		// directly with fsguard FUSE instead of issuing a Plan9 9p mount.
		virtioBase := m.virtioFSBaseDir
		if virtioBase == "" {
			virtioBase = defaultVirtioFSBaseDir
		}
		virtioCandidate := filepath.Join(virtioBase, req.ShareName)
		if fi, err := os.Stat(virtioCandidate); req.Plan9Port == 0 && err == nil && fi.IsDir() {
			backingDir = virtioCandidate
		} else {
			if err := os.MkdirAll(m.baseDir, 0o700); err != nil {
				return fmt.Errorf("create 9p base dir %q: %w", m.baseDir, err)
			}
			if err := os.Chmod(m.baseDir, 0o700); err != nil {
				return fmt.Errorf("restrict 9p base dir %q permissions: %w", m.baseDir, err)
			}

			backingDir = filepath.Join(m.baseDir, req.ShareName)
			if err := os.MkdirAll(backingDir, 0o700); err != nil {
				return fmt.Errorf("create 9p backing dir %q: %w", backingDir, err)
			}
			if err := os.Chmod(backingDir, 0o700); err != nil {
				return fmt.Errorf("restrict 9p backing dir %q permissions: %w", backingDir, err)
			}

			if err := mountPlan9(ctx, req, backingDir); err != nil {
				return fmt.Errorf("mount 9p share %q at %q: %w", req.ShareName, backingDir, err)
			}
			mounted9p = true
		}
	}

	if err := os.MkdirAll(req.GuestPath, 0o755); err != nil {
		if mounted9p {
			_ = syscall.Unmount(backingDir, 0)
		}
		return fmt.Errorf("create guest mountpoint %q: %w", req.GuestPath, err)
	}

	fuseSrv, err := fsguard.MountFUSE(backingDir, req.GuestPath, req.Engine, false)
	if err != nil {
		if mounted9p {
			_ = syscall.Unmount(backingDir, 0)
		}
		return fmt.Errorf("mount fsguard FUSE at %q: %w", req.GuestPath, err)
	}

	m.mounts[req.ShareName] = &linuxMountState{
		backingDir: backingDir,
		guestPath:  req.GuestPath,
		mounted9p:  mounted9p,
		fuseSrv:    fuseSrv,
	}
	return nil
}

func (m *linuxMounter) Unmount(_ context.Context, shareName, _ string) error {
	m.mu.Lock()
	st, ok := m.mounts[shareName]
	if ok {
		delete(m.mounts, shareName)
	}
	m.mu.Unlock()

	if !ok {
		return nil
	}

	var firstErr error
	if st.fuseSrv != nil {
		if err := st.fuseSrv.Unmount(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if st.mounted9p && st.backingDir != "" {
		if err := syscall.Unmount(st.backingDir, 0); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}
