package vm

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	// DefaultPlan9BasePort is the starting TCP/hvsock port assigned to HCS Plan9 shares.
	DefaultPlan9BasePort int32 = 50001
)

var (
	// ErrSystemDriveBlocked is returned by SystemDriveGate when a host path points to
	// a forbidden Windows system location or uses UNC/device path escape syntax.
	ErrSystemDriveBlocked = errors.New("vm: host path blocked by systemDriveGate")

	// ErrPathAccessDenied is returned when the user lacks required permissions on a mount path.
	ErrPathAccessDenied = errors.New("vm: user lacks required access permissions on host path")
)

// Plan9ShareState tracks a single host directory share across ro/rw/rwd/off transitions.
type Plan9ShareState struct {
	ShareName string
	HostPath  string
	GuestPath string
	Mode      vmproto.MountMode
	Port      int32
	ReadOnly  bool // Read-only at the hypervisor Plan9 layer (true only for MountModeRO).
	Active    bool
	HideGlobs []string
}

// ToHCSPlan9Share converts this share into an HCS v2.1 Plan9 share descriptor.
func (s Plan9ShareState) ToHCSPlan9Share() HCSPlan9Share {
	flags := Plan9ShareFlagLinuxMetadata
	if s.ReadOnly {
		flags |= Plan9ShareFlagReadOnly
	}
	return HCSPlan9Share{
		Name:       s.ShareName,
		AccessName: s.ShareName,
		Path:       s.HostPath,
		Port:       s.Port,
		Flags:      flags,
	}
}

// Plan9Transition describes the HCS-layer operations required by a share mode transition.
type Plan9Transition struct {
	State      Plan9ShareState
	RemoveOld  *HCSPlan9Share // Non-nil when an existing HCS Plan9 attachment must be removed first.
	AddNew     *HCSPlan9Share // Non-nil when a new HCS Plan9 attachment must be added.
	HCSChanged bool
}

// SystemDriveGate strictly validates and canonicalizes a Windows host path before it
// can ever be exposed to the Cowork VM via Plan9.
//
// It rejects:
//   - UNC paths (\\server\share, //server/share) and extended/device paths (\\?\, \\.\, \??\)
//   - Relative / drive-relative paths and NTFS alternate data streams (C:\foo:bar)
//   - System drive root (C:\), C:\Windows, C:\Program Files, C:\Program Files (x86),
//     C:\ProgramData, C:\Users (root), and protected system folders
//   - Symlinks / directory junctions resolving into any blocked system location
func SystemDriveGate(rawPath string) (string, error) {
	return systemDriveGate(rawPath)
}

func systemDriveGate(rawPath string) (string, error) {
	if rawPath == "" {
		return "", fmt.Errorf("%w: empty path", ErrSystemDriveBlocked)
	}
	if strings.ContainsRune(rawPath, 0) {
		return "", fmt.Errorf("%w: path contains NUL byte", ErrSystemDriveBlocked)
	}
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", fmt.Errorf("%w: whitespace-only path", ErrSystemDriveBlocked)
	}

	// Immediately block UNC, extended-length (\\?\), device (\\.\), and NT object (\??\) paths.
	if hasUnsafePrefix(trimmed) {
		return "", fmt.Errorf("%w: UNC, device, or extended path %q is not allowed", ErrSystemDriveBlocked, rawPath)
	}

	// Must begin with an explicit Windows drive letter and separator (e.g. C:\...).
	if len(trimmed) < 2 || !isASCIIAlpha(trimmed[0]) || trimmed[1] != ':' {
		return "", fmt.Errorf("%w: path %q must be an absolute Windows drive path", ErrSystemDriveBlocked, rawPath)
	}
	if len(trimmed) == 2 || (trimmed[2] != '\\' && trimmed[2] != '/') {
		return "", fmt.Errorf("%w: drive-relative or bare drive path %q is blocked", ErrSystemDriveBlocked, rawPath)
	}

	// Reject NTFS Alternate Data Streams (any colon after drive prefix).
	if strings.ContainsRune(trimmed[2:], ':') {
		return "", fmt.Errorf("%w: alternate data stream path %q is not allowed", ErrSystemDriveBlocked, rawPath)
	}

	normalized := strings.ReplaceAll(trimmed, "/", `\`)
	cleaned := filepath.Clean(normalized)
	if hasUnsafePrefix(cleaned) {
		return "", fmt.Errorf("%w: cleaned path %q escapes to UNC/device namespace", ErrSystemDriveBlocked, cleaned)
	}

	// Resolve symlinks and NTFS junctions on the path (or deepest existing ancestor)
	// so junctions cannot bypass the system directory gate.
	resolved, err := resolveCanonicalPath(cleaned)
	if err != nil {
		return "", fmt.Errorf("%w: resolve path %q: %v", ErrSystemDriveBlocked, rawPath, err)
	}
	if hasUnsafePrefix(resolved) {
		return "", fmt.Errorf("%w: resolved symlink target %q is in UNC/device namespace", ErrSystemDriveBlocked, resolved)
	}

	if reason, blocked := matchBlockedWindowsPath(resolved); blocked {
		return "", fmt.Errorf("%w: %s (%q)", ErrSystemDriveBlocked, reason, resolved)
	}

	return resolved, nil
}

func hasUnsafePrefix(p string) bool {
	if strings.HasPrefix(p, `\\`) || strings.HasPrefix(p, `//`) {
		return true
	}
	if strings.HasPrefix(p, `\??\`) || strings.HasPrefix(p, `/??/`) ||
		strings.HasPrefix(p, `\?\`) || strings.HasPrefix(p, `/?/`) ||
		strings.HasPrefix(p, `\.\`) || strings.HasPrefix(p, `/./`) {
		return true
	}
	return false
}

func isASCIIAlpha(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// resolveCanonicalPath evaluates symlinks/junctions for path or its deepest existing ancestor.
func resolveCanonicalPath(cleaned string) (string, error) {
	// Fast path: path exists on disk.
	if _, err := os.Lstat(cleaned); err == nil {
		eval, err := filepath.EvalSymlinks(cleaned)
		if err != nil {
			return "", err
		}
		return stripExtendedPrefixIfDrive(filepath.Clean(eval)), nil
	}

	// Walk upward to the deepest existing ancestor so non-existent leaf paths still
	// detect symlinked parent directories.
	var suffix []string
	cur := cleaned
	for {
		parent := filepath.Dir(cur)
		if parent == cur {
			// Reached drive root without finding existing directory.
			return cleaned, nil
		}
		suffix = append([]string{filepath.Base(cur)}, suffix...)
		cur = parent
		if _, err := os.Lstat(cur); err == nil {
			eval, err := filepath.EvalSymlinks(cur)
			if err != nil {
				return "", err
			}
			eval = stripExtendedPrefixIfDrive(filepath.Clean(eval))
			parts := append([]string{eval}, suffix...)
			return filepath.Clean(filepath.Join(parts...)), nil
		}
	}
}

func stripExtendedPrefixIfDrive(p string) string {
	// EvalSymlinks may return \\?\C:\... only for very long paths; preserve UNC rejection
	// for \\?\UNC\... while normalizing \\?\X:\... only when we already rejected raw \\?\.
	if len(p) >= 7 && strings.HasPrefix(p, `\\?\`) && isASCIIAlpha(p[4]) && p[5] == ':' && p[6] == '\\' {
		return p[4:]
	}
	return p
}

func matchBlockedWindowsPath(canonicalPath string) (string, bool) {
	lower := strings.ToLower(filepath.Clean(canonicalPath))
	if len(lower) < 3 || lower[1] != ':' || lower[2] != '\\' {
		return "non-canonical path", true
	}

	// Collect system drive(s) to protect: always C: plus %SystemDrive% if different.
	sysDrives := []string{"c:"}
	if envDrive := strings.ToLower(strings.TrimSpace(os.Getenv("SystemDrive"))); len(envDrive) == 2 && isASCIIAlpha(envDrive[0]) && envDrive[1] == ':' && envDrive != "c:" {
		sysDrives = append(sysDrives, envDrive)
	}

	for _, drv := range sysDrives {
		// Exact-match blocked directories (drive root & Users root itself).
		exactBlocked := []string{
			drv + `\`,
			drv + `\users`,
		}
		for _, ex := range exactBlocked {
			if lower == ex {
				return fmt.Sprintf("protected root path %s is forbidden", strings.ToUpper(ex[:2])+ex[2:]), true
			}
		}

		// Subtree-blocked system directories (path itself and all descendants).
		subtreeBlocked := []string{
			drv + `\windows`,
			drv + `\program files`,
			drv + `\program files (x86)`,
			drv + `\programdata`,
			drv + `\users\default`,
			drv + `\users\all users`,
			drv + `\$recycle.bin`,
			drv + `\system volume information`,
			drv + `\recovery`,
			drv + `\boot`,
		}
		for _, sub := range subtreeBlocked {
			if isSameOrSubpath(lower, sub) {
				return fmt.Sprintf("protected system directory %s is forbidden", sub), true
			}
		}
	}

	if sysRoot := strings.TrimSpace(os.Getenv("SystemRoot")); sysRoot != "" {
		srLower := strings.ToLower(filepath.Clean(sysRoot))
		if isSameOrSubpath(lower, srLower) {
			return "SystemRoot directory is forbidden", true
		}
	}

	return "", false
}

func isSameOrSubpath(pathLower, blockedLower string) bool {
	if pathLower == blockedLower {
		return true
	}
	return strings.HasPrefix(pathLower, blockedLower+`\`)
}

// Plan9Manager manages Plan9 shares and their state machine across ro / rw / rwd / off.
type Plan9Manager struct {
	mu       sync.Mutex
	nextPort int32
	shares   map[string]*Plan9ShareState
}

// NewPlan9Manager creates a Plan9Manager with default port allocation starting at 50001.
func NewPlan9Manager() *Plan9Manager {
	return &Plan9Manager{
		nextPort: DefaultPlan9BasePort,
		shares:   make(map[string]*Plan9ShareState),
	}
}

// AddPlan9Share validates hostPath (via SystemDriveGate + ValidateWritePathAsUser when
// activating) and transitions shareName into the target MountMode (`ro`, `rw`, `rwd`, `off`).
//
// It returns a Plan9Transition specifying whether the HCS Plan9 attachment needs to be
// added, removed, or replaced (e.g. ro <-> rw requires swapping the hypervisor ReadOnly flag,
// whereas rw <-> rwd only updates guest fsguard policy without remounting Plan9).
func (m *Plan9Manager) AddPlan9Share(
	shareName string,
	hostPath string,
	guestPath string,
	mode vmproto.MountMode,
	hideGlobs []string,
	validatePath func(path string, mode vmproto.MountMode) (string, error),
) (Plan9Transition, error) {
	shareName = strings.TrimSpace(shareName)
	// The guest uses this both as a path component and a 9p aname option.
	if strings.ContainsAny(shareName, "/\\,\x00") || shareName == "." || shareName == ".." {
		return Plan9Transition{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "invalid Plan9 shareName",
		}
	}
	if shareName == "" {
		return Plan9Transition{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "shareName is required",
		}
	}
	if !mode.Valid() {
		return Plan9Transition{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: fmt.Sprintf("invalid mount mode %q", mode),
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	existing, exists := m.shares[shareName]

	// Transition -> off: remove active Plan9 share cleanly (idempotent if already off).
	if mode == vmproto.MountModeOff {
		if !exists || !existing.Active {
			state := Plan9ShareState{
				ShareName: shareName,
				HostPath:  hostPath,
				GuestPath: guestPath,
				Mode:      vmproto.MountModeOff,
				Active:    false,
			}
			if exists {
				state = *existing
				state.Mode = vmproto.MountModeOff
				state.Active = false
			}
			return Plan9Transition{State: state, HCSChanged: false}, nil
		}

		oldHCS := existing.ToHCSPlan9Share()
		existing.Mode = vmproto.MountModeOff
		existing.Active = false
		return Plan9Transition{
			State:      *existing,
			RemoveOld:  &oldHCS,
			HCSChanged: true,
		}, nil
	}

	// Non-off mode requires a hostPath (reuse existing HostPath on in-place mode switch if omitted).
	targetHostPath := strings.TrimSpace(hostPath)
	if targetHostPath == "" && exists {
		targetHostPath = existing.HostPath
	}
	if targetHostPath == "" {
		return Plan9Transition{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "hostPath is required for non-off mount modes",
		}
	}

	if validatePath == nil {
		validatePath = func(p string, _ vmproto.MountMode) (string, error) {
			return SystemDriveGate(p)
		}
	}
	canonicalPath, err := validatePath(targetHostPath, mode)
	if err != nil {
		if errors.Is(err, ErrSystemDriveBlocked) {
			return Plan9Transition{}, &vmproto.RPCError{
				Code:    vmproto.ErrCodeSystemDriveBlocked,
				Message: err.Error(),
			}
		}
		if errors.Is(err, ErrPathAccessDenied) {
			return Plan9Transition{}, &vmproto.RPCError{
				Code:    vmproto.ErrCodeUnauthorized,
				Message: err.Error(),
			}
		}
		return Plan9Transition{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: err.Error(),
		}
	}

	if guestPath == "" {
		if exists && existing.GuestPath != "" {
			guestPath = existing.GuestPath
		} else {
			guestPath = "/mnt/" + shareName
		}
	}

	wantReadOnly := mode == vmproto.MountModeRO
	globsCopy := append([]string(nil), hideGlobs...)
	if len(globsCopy) == 0 && exists && len(existing.HideGlobs) > 0 {
		globsCopy = append([]string(nil), existing.HideGlobs...)
	}

	// Case 1: New share or previously off share -> Add to HCS.
	if !exists || !existing.Active {
		port := m.nextPort
		if exists && existing.Port != 0 {
			port = existing.Port
		} else {
			m.nextPort++
		}
		st := &Plan9ShareState{
			ShareName: shareName,
			HostPath:  canonicalPath,
			GuestPath: guestPath,
			Mode:      mode,
			Port:      port,
			ReadOnly:  wantReadOnly,
			Active:    true,
			HideGlobs: globsCopy,
		}
		m.shares[shareName] = st
		addHCS := st.ToHCSPlan9Share()
		return Plan9Transition{
			State:      *st,
			AddNew:     &addHCS,
			HCSChanged: true,
		}, nil
	}

	// Case 2: Already active share. Check whether HCS-level properties (path or ReadOnly flag) changed.
	pathChanged := !strings.EqualFold(existing.HostPath, canonicalPath)
	roChanged := existing.ReadOnly != wantReadOnly

	var removeOld *HCSPlan9Share
	var addNew *HCSPlan9Share
	hcsChanged := false

	if pathChanged || roChanged {
		old := existing.ToHCSPlan9Share()
		removeOld = &old
		hcsChanged = true
	}

	existing.HostPath = canonicalPath
	existing.GuestPath = guestPath
	existing.Mode = mode
	existing.ReadOnly = wantReadOnly
	existing.Active = true
	existing.HideGlobs = globsCopy

	if hcsChanged {
		nw := existing.ToHCSPlan9Share()
		addNew = &nw
	}

	return Plan9Transition{
		State:      *existing,
		RemoveOld:  removeOld,
		AddNew:     addNew,
		HCSChanged: hcsChanged,
	}, nil
}

// Get returns a snapshot of the share state for shareName, if known.
func (m *Plan9Manager) Get(shareName string) (Plan9ShareState, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	st, ok := m.shares[shareName]
	if !ok {
		return Plan9ShareState{}, false
	}
	cp := *st
	cp.HideGlobs = append([]string(nil), st.HideGlobs...)
	return cp, true
}

// ActiveShares returns a deterministic sorted snapshot of all active Plan9 shares.
func (m *Plan9Manager) ActiveShares() []Plan9ShareState {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Plan9ShareState, 0, len(m.shares))
	for _, st := range m.shares {
		if !st.Active {
			continue
		}
		cp := *st
		cp.HideGlobs = append([]string(nil), st.HideGlobs...)
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].ShareName < out[j].ShareName
	})
	return out
}

// ActiveCount returns the number of currently active Plan9 shares.
func (m *Plan9Manager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, st := range m.shares {
		if st.Active {
			n++
		}
	}
	return n
}
