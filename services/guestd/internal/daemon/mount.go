package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"path/filepath"
	"strings"

	"github.com/yunzck8s/navis/services/fsguard"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// MountRequest describes a host-to-guest share mount handed to a Mounter.
type MountRequest struct {
	SessionID  string
	ShareName  string
	Plan9Port  uint32
	HostPath   string
	GuestPath  string
	BackingDir string
	Mode       vmproto.MountMode
	Engine     *fsguard.PolicyEngine
}

// Mounter performs the OS-level Plan9 / FUSE mount & unmount operations.
type Mounter interface {
	Mount(ctx context.Context, req MountRequest) error
	Unmount(ctx context.Context, shareName, guestPath string) error
}

type mountedShare struct {
	sessionID string
	shareName string
	plan9Port uint32
	hostPath  string
	guestPath string
	engine    *fsguard.PolicyEngine
}

func (s *mountedShare) needsRemount(p vmproto.MountPathParams, guestPath string) bool {
	if p.Plan9Port == 0 {
		return false
	}
	wasReadOnly := s.engine.Mode() == vmproto.MountModeRO
	return s.plan9Port != p.Plan9Port || s.hostPath != p.HostPath ||
		s.guestPath != guestPath || wasReadOnly != (p.Mode == vmproto.MountModeRO)
}

func (d *Daemon) handleMountPath(ctx context.Context, raw json.RawMessage) (any, error) {
	var params vmproto.MountPathParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode mountPath params: %v", err))
	}
	shareName := strings.TrimSpace(params.ShareName)
	if shareName == "" {
		return nil, invalidParamsErr("mountPath: shareName is required")
	}
	if strings.ContainsAny(shareName, "/\\\x00") || shareName == "." || shareName == ".." ||
		(params.Plan9Port != 0 && strings.Contains(shareName, ",")) {
		return nil, invalidParamsErr(fmt.Sprintf("mountPath: invalid shareName %q", shareName))
	}
	if !params.Mode.Valid() {
		return nil, invalidParamsErr(fmt.Sprintf("mountPath: invalid mode %q", params.Mode))
	}

	guestPath := strings.TrimSpace(params.GuestPath)
	if guestPath == "" {
		if strings.HasPrefix(d.mountRoot, "/") {
			guestPath = path.Join(d.mountRoot, shareName)
		} else {
			guestPath = filepath.Join(d.mountRoot, shareName)
		}
	}

	// HCS replaces its Plan9 export on path and read-only changes. Drop the
	// old socket-backed mount before reconnecting, including on replay.
	d.mountMu.Lock()
	defer d.mountMu.Unlock()
	existing := d.shares[shareName]
	off := params.Mode == vmproto.MountModeOff
	if existing != nil && (off || existing.needsRemount(params, guestPath)) {
		_ = existing.engine.SetMode(vmproto.MountModeOff)
		if err := d.mounter.Unmount(ctx, existing.shareName, existing.guestPath); err != nil {
			return nil, internalErr(fmt.Sprintf("unmount %q: %v", shareName, err))
		}
		delete(d.shares, shareName)
		if off {
			guestPath = existing.guestPath
		}
		existing = nil
	}
	if off {
		return vmproto.MountPathResult{
			Mounted:   false,
			ShareName: shareName,
			HostPath:  params.HostPath,
			GuestPath: guestPath,
			Mode:      vmproto.MountModeOff,
		}, nil
	}

	// Check if already mounted -> hot-switch PolicyEngine mode/globs in place!
	if existing != nil {
		if err := existing.engine.SetMode(params.Mode); err != nil {
			return nil, invalidParamsErr(err.Error())
		}
		if len(params.HideGlobs) > 0 {
			combined := append(append([]string(nil), d.defaultHideGlobs...), params.HideGlobs...)
			existing.engine.SetExtraHideGlobs(combined)
		}
		if params.HostPath != "" {
			existing.hostPath = params.HostPath
		}
		res := vmproto.MountPathResult{
			Mounted:   true,
			ShareName: existing.shareName,
			HostPath:  existing.hostPath,
			GuestPath: existing.guestPath,
			Mode:      params.Mode,
		}
		return res, nil
	}

	extraGlobs := make([]string, 0, len(d.defaultHideGlobs)+len(params.HideGlobs))
	extraGlobs = append(extraGlobs, d.defaultHideGlobs...)
	extraGlobs = append(extraGlobs, params.HideGlobs...)

	engine, err := fsguard.NewPolicyEngine(fsguard.Config{
		SessionID:      params.SessionID,
		ShareName:      shareName,
		Mode:           params.Mode,
		ExtraHideGlobs: extraGlobs,
		Now:            d.now,
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			d.broadcastEvent(vmproto.EventFSDeleteBlocked, ev)
		},
	})
	if err != nil {
		return nil, invalidParamsErr(err.Error())
	}

	req := MountRequest{
		SessionID: params.SessionID,
		ShareName: shareName,
		Plan9Port: params.Plan9Port,
		HostPath:  params.HostPath,
		GuestPath: guestPath,
		Mode:      params.Mode,
		Engine:    engine,
	}
	if err := d.mounter.Mount(ctx, req); err != nil {
		return nil, internalErr(fmt.Sprintf("mount %q: %v", shareName, err))
	}

	d.shares[shareName] = &mountedShare{
		sessionID: params.SessionID,
		shareName: shareName,
		plan9Port: params.Plan9Port,
		hostPath:  params.HostPath,
		guestPath: guestPath,
		engine:    engine,
	}

	return vmproto.MountPathResult{
		Mounted:   true,
		ShareName: shareName,
		HostPath:  params.HostPath,
		GuestPath: guestPath,
		Mode:      params.Mode,
	}, nil
}

// SharePolicy returns the active fsguard.PolicyEngine for shareName, if mounted.
func (d *Daemon) SharePolicy(shareName string) (*fsguard.PolicyEngine, bool) {
	d.mountMu.RLock()
	defer d.mountMu.RUnlock()
	sh, ok := d.shares[shareName]
	if !ok {
		return nil, false
	}
	return sh.engine, true
}

func (d *Daemon) unmountAllShares(ctx context.Context) {
	d.mountMu.Lock()
	shares := make([]*mountedShare, 0, len(d.shares))
	for k, sh := range d.shares {
		shares = append(shares, sh)
		delete(d.shares, k)
	}
	d.mountMu.Unlock()

	for _, sh := range shares {
		_ = sh.engine.SetMode(vmproto.MountModeOff)
		_ = d.mounter.Unmount(ctx, sh.shareName, sh.guestPath)
	}
}
