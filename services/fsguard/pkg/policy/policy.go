// Package policy implements Navis Cowork's portable mount-mode enforcement
// ("ro", "rw" write-without-delete, "rwd", "off") and hidefs sensitive-file
// glob filtering with path traversal and symlink containment protection.
package policy

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// Sentinel policy errors returned by PolicyEngine checks.
var (
	ErrAccessDenied  = errors.New("fsguard: access denied")
	ErrReadOnly      = errors.New("fsguard: read-only filesystem")
	ErrNotFound      = errors.New("fsguard: no such file or directory")
	ErrDeleteBlocked = errors.New("fsguard: delete blocked in rw mode")
	ErrDisabled      = errors.New("fsguard: share is disabled (mode=off)")
	ErrPathTraversal = errors.New("fsguard: path traversal or symlink escape rejected")
	ErrInvalidMode   = errors.New("fsguard: invalid mount mode")
)

// Operation identifies the filesystem operation evaluated by PolicyEngine.
type Operation string

const (
	OpRead            Operation = "read"
	OpLookup          Operation = "lookup"
	OpReaddir         Operation = "readdir"
	OpStat            Operation = "stat"
	OpWrite           Operation = "write"
	OpCreate          Operation = "create"
	OpMkdir           Operation = "mkdir"
	OpSetattr         Operation = "setattr"
	OpTruncate        Operation = "truncate"
	OpOverwrite       Operation = "overwrite"
	OpRename          Operation = "rename"
	OpRenameOverwrite Operation = "rename_overwrite"
	OpUnlink          Operation = "unlink"
	OpRmdir           Operation = "rmdir"
	OpLink            Operation = "link"
	OpSymlink         Operation = "symlink"
	OpMknod           Operation = "mknod"
)

// PolicyError provides structured diagnostic metadata while remaining compatible
// with errors.Is against the sentinel errors (ErrAccessDenied, ErrReadOnly,
// ErrNotFound, ErrDeleteBlocked, ErrDisabled, ErrPathTraversal).
type PolicyError struct {
	Sentinel  error
	Operation Operation
	Path      string
	Mode      vmproto.MountMode
	Reason    string
}

func (e *PolicyError) Error() string {
	if e == nil {
		return "<nil>"
	}
	if e.Reason != "" {
		return fmt.Sprintf("%s (%s %q in mode %s: %s)", e.Sentinel.Error(), e.Operation, e.Path, e.Mode, e.Reason)
	}
	return fmt.Sprintf("%s (%s %q in mode %s)", e.Sentinel.Error(), e.Operation, e.Path, e.Mode)
}

func (e *PolicyError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Sentinel
}

// Is allows callers to check both the specific sentinel (e.g. ErrDeleteBlocked,
// ErrDisabled, ErrPathTraversal) and the general POSIX category ErrAccessDenied.
func (e *PolicyError) Is(target error) bool {
	if e == nil {
		return false
	}
	if target == e.Sentinel {
		return true
	}
	if target == ErrAccessDenied {
		switch e.Sentinel {
		case ErrAccessDenied, ErrDeleteBlocked, ErrDisabled, ErrPathTraversal:
			return true
		}
	}
	return false
}

// Config configures a PolicyEngine instance.
type Config struct {
	SessionID       string
	ShareName       string
	RootDir         string // optional backing directory for real symlink containment checks
	Mode            vmproto.MountMode
	ExtraHideGlobs  []string
	DisableDefaults bool // when false (default), DefaultHideGlobs are always active
	OnDeleteBlocked func(vmproto.FSDeleteBlockedEvent)
	Now             func() time.Time
}

// PolicyEngine enforces mount modes (ro/rw/rwd/off), hidefs globs, and
// traversal/symlink containment. All methods are safe for concurrent use and
// support live mode hot-switching via SetMode.
type PolicyEngine struct {
	mu              sync.RWMutex
	sessionID       string
	shareName       string
	rootDir         string
	rootCanonical   string
	mode            vmproto.MountMode
	disableDefaults bool
	rawGlobs        []string
	globs           []compiledGlob
	onDeleteBlocked func(vmproto.FSDeleteBlockedEvent)
	now             func() time.Time
}

// NewPolicyEngine constructs a PolicyEngine from cfg.
// If cfg.Mode is empty, it defaults to vmproto.MountModeRW.
func NewPolicyEngine(cfg Config) (*PolicyEngine, error) {
	mode := cfg.Mode
	if mode == "" {
		mode = vmproto.MountModeRW
	}
	if !mode.Valid() {
		return nil, fmt.Errorf("%w: %q", ErrInvalidMode, mode)
	}

	var rootCanonical string
	if cfg.RootDir != "" {
		abs, err := filepath.Abs(cfg.RootDir)
		if err != nil {
			return nil, fmt.Errorf("fsguard: resolve root dir %q: %w", cfg.RootDir, err)
		}
		if eval, err := filepath.EvalSymlinks(abs); err == nil {
			rootCanonical = filepath.Clean(eval)
		} else {
			rootCanonical = filepath.Clean(abs)
		}
	}

	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	e := &PolicyEngine{
		sessionID:       cfg.SessionID,
		shareName:       cfg.ShareName,
		rootDir:         cfg.RootDir,
		rootCanonical:   rootCanonical,
		mode:            mode,
		disableDefaults: cfg.DisableDefaults,
		onDeleteBlocked: cfg.OnDeleteBlocked,
		now:             nowFn,
	}
	e.applyGlobsLocked(cfg.ExtraHideGlobs)
	return e, nil
}

func (e *PolicyEngine) applyGlobsLocked(extra []string) {
	combined := make([]string, 0, len(DefaultHideGlobs)+len(extra))
	if !e.disableDefaults {
		combined = append(combined, DefaultHideGlobs...)
	}
	combined = append(combined, extra...)
	compiled := compileGlobs(combined)
	raw := make([]string, len(compiled))
	for i, c := range compiled {
		raw[i] = c.raw
	}
	e.rawGlobs = raw
	e.globs = compiled
}

// Mode returns the current mount mode.
func (e *PolicyEngine) Mode() vmproto.MountMode {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.mode
}

// SetMode hot-switches the active mount mode atomically.
func (e *PolicyEngine) SetMode(mode vmproto.MountMode) error {
	if !mode.Valid() {
		return fmt.Errorf("%w: %q", ErrInvalidMode, mode)
	}
	e.mu.Lock()
	e.mode = mode
	e.mu.Unlock()
	return nil
}

// ShareName returns the configured logical share name.
func (e *PolicyEngine) ShareName() string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.shareName
}

// SessionID returns the configured session identifier.
func (e *PolicyEngine) SessionID() string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.sessionID
}

// RootDir returns the configured backing root directory, if any.
func (e *PolicyEngine) RootDir() string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.rootDir
}

// HideGlobs returns a copy of the active hidefs glob patterns.
func (e *PolicyEngine) HideGlobs() []string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	out := make([]string, len(e.rawGlobs))
	copy(out, e.rawGlobs)
	return out
}

// SetExtraHideGlobs updates the extra hidefs glob list (re-merged with defaults
// unless DisableDefaults was set at construction).
func (e *PolicyEngine) SetExtraHideGlobs(extra []string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.applyGlobsLocked(extra)
}

// SetOnDeleteBlocked replaces the callback invoked when rw mode blocks a delete.
func (e *PolicyEngine) SetOnDeleteBlocked(fn func(vmproto.FSDeleteBlockedEvent)) {
	e.mu.Lock()
	e.onDeleteBlocked = fn
	e.mu.Unlock()
}

// NormalizeRelPath validates and canonicalizes a share-relative path into clean
// slash-separated form ("" denotes share root). It rejects NUL bytes, Windows
// drive prefixes, UNC paths, and any ".." path traversal segment.
func NormalizeRelPath(raw string) (string, error) {
	if strings.ContainsRune(raw, '\x00') {
		return "", &PolicyError{
			Sentinel:  ErrPathTraversal,
			Operation: OpLookup,
			Path:      raw,
			Reason:    "NUL byte in path",
		}
	}
	if strings.HasPrefix(raw, `\\`) || strings.HasPrefix(raw, `//`) {
		return "", &PolicyError{
			Sentinel:  ErrPathTraversal,
			Operation: OpLookup,
			Path:      raw,
			Reason:    "UNC or network path rejected",
		}
	}
	slash := strings.ReplaceAll(raw, "\\", "/")
	if hasWindowsDrivePrefix(slash) {
		return "", &PolicyError{
			Sentinel:  ErrPathTraversal,
			Operation: OpLookup,
			Path:      raw,
			Reason:    "absolute drive path rejected",
		}
	}

	trimmed := strings.TrimPrefix(slash, "/")
	if trimmed == "" || trimmed == "." {
		return "", nil
	}

	parts := strings.Split(trimmed, "/")
	clean := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", &PolicyError{
				Sentinel:  ErrPathTraversal,
				Operation: OpLookup,
				Path:      raw,
				Reason:    "parent directory traversal (..) rejected",
			}
		}
		clean = append(clean, seg)
	}
	return strings.Join(clean, "/"), nil
}

func hasWindowsDrivePrefix(s string) bool {
	if len(s) < 2 || s[1] != ':' {
		return false
	}
	c := s[0]
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

// IsHidden reports whether relPath matches any active hidefs glob.
// Paths containing traversal segments also evaluate cleaned candidates so callers
// cannot conceal sensitive paths via "sub/../.env".
func (e *PolicyEngine) IsHidden(relPath string) bool {
	e.mu.RLock()
	globs := e.globs
	e.mu.RUnlock()

	slash := strings.ReplaceAll(relPath, "\\", "/")
	cleaned := strings.TrimPrefix(path.Clean("/"+slash), "/")
	if cleaned == "." {
		cleaned = ""
	}
	if matchAnyGlob(globs, cleaned) {
		return true
	}
	norm, err := NormalizeRelPath(relPath)
	if err == nil && norm != cleaned && matchAnyGlob(globs, norm) {
		return true
	}
	return false
}

func matchAnyGlob(globs []compiledGlob, normRel string) bool {
	if normRel == "" || normRel == "." {
		return false
	}
	for _, g := range globs {
		if g.matchNormalizedPath(normRel) {
			return true
		}
	}
	return false
}

func (e *PolicyEngine) validatePath(op Operation, relPath string, mode vmproto.MountMode, globs []compiledGlob, rootCanonical string) (string, error) {
	norm, err := NormalizeRelPath(relPath)
	if err != nil {
		var pe *PolicyError
		if errors.As(err, &pe) {
			pe.Operation = op
			pe.Mode = mode
		}
		return "", err
	}

	if matchAnyGlob(globs, norm) {
		return "", &PolicyError{
			Sentinel:  ErrNotFound,
			Operation: op,
			Path:      norm,
			Mode:      mode,
			Reason:    "path hidden by hidefs policy",
		}
	}

	if rootCanonical != "" && norm != "" {
		if err := checkBackingSymlinks(op, norm, mode, globs, rootCanonical, e.rootDir); err != nil {
			return "", err
		}
	}
	return norm, nil
}

// checkBackingSymlinks walks components under rootCanonical to ensure neither
// intermediate nor leaf symlinks escape rootCanonical or resolve to a hidden file.
func checkBackingSymlinks(op Operation, normRel string, mode vmproto.MountMode, globs []compiledGlob, rootCanonical, rootDir string) error {
	cur := rootCanonical
	segs := strings.Split(normRel, "/")
	for i, seg := range segs {
		candidate := filepath.Join(cur, seg)
		fi, err := os.Lstat(candidate)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			if !isWithinRoot(rootCanonical, candidate) {
				return &PolicyError{
					Sentinel:  ErrPathTraversal,
					Operation: op,
					Path:      normRel,
					Mode:      mode,
					Reason:    "path resolves outside root",
				}
			}
			return nil
		}

		if fi.Mode()&os.ModeSymlink != 0 {
			rawTarget, err := os.Readlink(candidate)
			if err != nil {
				return &PolicyError{
					Sentinel:  ErrPathTraversal,
					Operation: op,
					Path:      normRel,
					Mode:      mode,
					Reason:    fmt.Sprintf("unable to read symlink: %v", err),
				}
			}
			var resolvedDirect string
			if filepath.IsAbs(rawTarget) {
				resolvedDirect = filepath.Clean(rawTarget)
			} else {
				resolvedDirect = filepath.Clean(filepath.Join(cur, rawTarget))
			}
			// An absolute link may use the configured root spelling (e.g. a
			// Windows short name or macOS /var). Require canonical proof below.
			aliased := !isWithinRoot(rootCanonical, resolvedDirect)
			if aliased && !isWithinRoot(rootDir, resolvedDirect) {
				return &PolicyError{
					Sentinel:  ErrPathTraversal,
					Operation: op,
					Path:      normRel,
					Mode:      mode,
					Reason:    "symlink escapes share root",
				}
			}

			resolved := resolvedDirect
			eval, err := filepath.EvalSymlinks(candidate)
			if err != nil && aliased {
				return &PolicyError{
					Sentinel:  ErrPathTraversal,
					Operation: op,
					Path:      normRel,
					Mode:      mode,
					Reason:    "unable to resolve aliased symlink target",
				}
			}
			if err == nil {
				resolved = filepath.Clean(eval)
				if !isWithinRoot(rootCanonical, resolved) {
					return &PolicyError{
						Sentinel:  ErrPathTraversal,
						Operation: op,
						Path:      normRel,
						Mode:      mode,
						Reason:    "chained symlink escapes share root",
					}
				}
			}

			if relTarget, err := filepath.Rel(rootCanonical, resolved); err == nil {
				targetSlash := filepath.ToSlash(relTarget)
				if targetSlash == "." {
					targetSlash = ""
				}
				if matchAnyGlob(globs, targetSlash) {
					return &PolicyError{
						Sentinel:  ErrNotFound,
						Operation: op,
						Path:      normRel,
						Mode:      mode,
						Reason:    "symlink resolves to hidefs-hidden target",
					}
				}
				if i+1 < len(segs) {
					tail := strings.Join(segs[i+1:], "/")
					combined := tail
					if targetSlash != "" {
						combined = targetSlash + "/" + tail
					}
					if matchAnyGlob(globs, combined) {
						return &PolicyError{
							Sentinel:  ErrNotFound,
							Operation: op,
							Path:      normRel,
							Mode:      mode,
							Reason:    "symlink traversal resolves to hidefs-hidden target",
						}
					}
				}
			}
			cur = resolved
			continue
		}

		cur = candidate
	}
	return nil
}

func isWithinRoot(rootCanonical, target string) bool {
	rel, err := filepath.Rel(rootCanonical, filepath.Clean(target))
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return false
	}
	return true
}

type stateSnapshot struct {
	sessionID       string
	shareName       string
	mode            vmproto.MountMode
	globs           []compiledGlob
	rootCanonical   string
	onDeleteBlocked func(vmproto.FSDeleteBlockedEvent)
	now             func() time.Time
}

func (e *PolicyEngine) snapshot() stateSnapshot {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return stateSnapshot{
		sessionID:       e.sessionID,
		shareName:       e.shareName,
		mode:            e.mode,
		globs:           e.globs,
		rootCanonical:   e.rootCanonical,
		onDeleteBlocked: e.onDeleteBlocked,
		now:             e.now,
	}
}

func (s stateSnapshot) emitDeleteBlocked(op Operation, normPath, reason string) error {
	if s.onDeleteBlocked != nil {
		s.onDeleteBlocked(vmproto.FSDeleteBlockedEvent{
			SessionID: s.sessionID,
			ShareName: s.shareName,
			Path:      normPath,
			Operation: string(op),
			Mode:      s.mode,
			Reason:    reason,
			Timestamp: s.now().UnixMilli(),
		})
	}
	return &PolicyError{
		Sentinel:  ErrDeleteBlocked,
		Operation: op,
		Path:      normPath,
		Mode:      s.mode,
		Reason:    reason,
	}
}

func (s stateSnapshot) denyOff(op Operation, relPath string) error {
	return &PolicyError{
		Sentinel:  ErrDisabled,
		Operation: op,
		Path:      relPath,
		Mode:      s.mode,
		Reason:    "share access disabled",
	}
}

func (s stateSnapshot) denyReadOnly(op Operation, normPath string) error {
	return &PolicyError{
		Sentinel:  ErrReadOnly,
		Operation: op,
		Path:      normPath,
		Mode:      s.mode,
		Reason:    "write operation denied on read-only share",
	}
}

// CheckRead verifies read/stat access to relPath.
func (e *PolicyEngine) CheckRead(relPath string) error {
	return e.checkReadOp(OpRead, relPath)
}

// CheckLookup verifies lookup access to relPath.
func (e *PolicyEngine) CheckLookup(relPath string) error {
	return e.checkReadOp(OpLookup, relPath)
}

// CheckStat verifies stat/getattr access to relPath.
func (e *PolicyEngine) CheckStat(relPath string) error {
	return e.checkReadOp(OpStat, relPath)
}

// CheckReaddir verifies directory listing access to dirRelPath.
func (e *PolicyEngine) CheckReaddir(dirRelPath string) error {
	return e.checkReadOp(OpReaddir, dirRelPath)
}

func (e *PolicyEngine) checkReadOp(op Operation, relPath string) error {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, relPath)
	}
	_, err := e.validatePath(op, relPath, s.mode, s.globs, s.rootCanonical)
	return err
}

// FilterDirEntries enforces readdir access on dirRelPath and returns only those
// child entry names that are visible (not hidden by hidefs and not escaping root).
func (e *PolicyEngine) FilterDirEntries(dirRelPath string, names []string) ([]string, error) {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return nil, s.denyOff(OpReaddir, dirRelPath)
	}
	normDir, err := e.validatePath(OpReaddir, dirRelPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return nil, err
	}

	visible := make([]string, 0, len(names))
	for _, name := range names {
		if name == "" || name == "." || name == ".." {
			continue
		}
		childRel := name
		if normDir != "" {
			childRel = normDir + "/" + name
		}
		if _, err := e.validatePath(OpLookup, childRel, s.mode, s.globs, s.rootCanonical); err == nil {
			visible = append(visible, name)
		}
	}
	return visible, nil
}

// CheckOpen verifies opening relPath with the requested access semantics.
// In rw mode, opening an existing file with truncate=true is treated as a
// destructive overwrite and blocked with ErrDeleteBlocked + OnDeleteBlocked.
func (e *PolicyEngine) CheckOpen(relPath string, write, create, truncate, exists bool) error {
	op := OpRead
	if truncate && exists {
		op = OpOverwrite
	} else if create && !exists {
		op = OpCreate
	} else if write || create || truncate {
		op = OpWrite
	}

	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, relPath)
	}
	norm, err := e.validatePath(op, relPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}

	mutating := write || create || truncate
	if !mutating {
		return nil
	}

	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(op, norm)
	case vmproto.MountModeRW:
		if truncate && exists {
			return s.emitDeleteBlocked(OpOverwrite, norm, "destructive truncate/overwrite of existing file blocked in rw mode")
		}
		return nil
	case vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(op, norm)
	}
}

// CheckWrite verifies non-destructive write access to relPath.
func (e *PolicyEngine) CheckWrite(relPath string) error {
	return e.checkNonDestructiveMutation(OpWrite, relPath)
}

// CheckCreate verifies creating relPath. If exists is true and mode is rw, it is
// blocked as a destructive overwrite.
func (e *PolicyEngine) CheckCreate(relPath string, exists bool) error {
	return e.CheckOpen(relPath, true, true, exists, exists)
}

// CheckMkdir verifies creating a directory at relPath.
func (e *PolicyEngine) CheckMkdir(relPath string) error {
	return e.checkNonDestructiveMutation(OpMkdir, relPath)
}

// CheckMknod verifies creating a special node at relPath.
func (e *PolicyEngine) CheckMknod(relPath string) error {
	return e.checkNonDestructiveMutation(OpMknod, relPath)
}

// CheckSetattr verifies chmod/chown/utimes/truncate operations on relPath.
// Set truncatesExisting=true when shrinking or truncating an existing non-empty
// file to zero bytes, which is blocked in rw mode as destructive overwrite.
func (e *PolicyEngine) CheckSetattr(relPath string, truncatesExisting bool) error {
	op := OpSetattr
	if truncatesExisting {
		op = OpTruncate
	}
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, relPath)
	}
	norm, err := e.validatePath(op, relPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(op, norm)
	case vmproto.MountModeRW:
		if truncatesExisting {
			return s.emitDeleteBlocked(OpTruncate, norm, "destructive truncate of existing file blocked in rw mode")
		}
		return nil
	case vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(op, norm)
	}
}

// CheckUnlink verifies unlinking (deleting) a file at relPath.
// Blocked in ro (EROFS) and rw (EACCES + OnDeleteBlocked), allowed in rwd.
func (e *PolicyEngine) CheckUnlink(relPath string) error {
	return e.checkDeleteOp(OpUnlink, relPath, "unlink blocked in rw (write-without-delete) mode")
}

// CheckRmdir verifies removing a directory at relPath.
// Blocked in ro (EROFS) and rw (EACCES + OnDeleteBlocked), allowed in rwd.
func (e *PolicyEngine) CheckRmdir(relPath string) error {
	return e.checkDeleteOp(OpRmdir, relPath, "rmdir blocked in rw (write-without-delete) mode")
}

func (e *PolicyEngine) checkDeleteOp(op Operation, relPath, reason string) error {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, relPath)
	}
	norm, err := e.validatePath(op, relPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(op, norm)
	case vmproto.MountModeRW:
		return s.emitDeleteBlocked(op, norm, reason)
	case vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(op, norm)
	}
}

// CheckRename verifies renaming oldRelPath -> newRelPath.
// When dstExists is true in rw mode, rename-over-existing is blocked with
// ErrDeleteBlocked and triggers OnDeleteBlocked.
func (e *PolicyEngine) CheckRename(oldRelPath, newRelPath string, dstExists bool) error {
	op := OpRename
	if dstExists {
		op = OpRenameOverwrite
	}
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, oldRelPath)
	}
	normOld, err := e.validatePath(op, oldRelPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	normNew, err := e.validatePath(op, newRelPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}

	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(op, normOld)
	case vmproto.MountModeRW:
		if dstExists {
			return s.emitDeleteBlocked(OpRenameOverwrite, normNew, fmt.Sprintf("rename %q over existing %q blocked in rw mode", normOld, normNew))
		}
		return nil
	case vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(op, normOld)
	}
}

// CheckLink verifies creating a hard link newRelPath -> existingRelPath.
func (e *PolicyEngine) CheckLink(existingRelPath, newRelPath string) error {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(OpLink, newRelPath)
	}
	if _, err := e.validatePath(OpLink, existingRelPath, s.mode, s.globs, s.rootCanonical); err != nil {
		return err
	}
	normNew, err := e.validatePath(OpLink, newRelPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(OpLink, normNew)
	case vmproto.MountModeRW, vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(OpLink, normNew)
	}
}

// CheckSymlink verifies creating a symlink at linkRelPath pointing to target.
// It rejects absolute targets, targets traversing above share root, and targets
// pointing to hidefs-hidden files.
func (e *PolicyEngine) CheckSymlink(linkRelPath, target string) error {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(OpSymlink, linkRelPath)
	}
	normLink, err := e.validatePath(OpSymlink, linkRelPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(OpSymlink, normLink)
	case vmproto.MountModeRW, vmproto.MountModeRWD:
		if err := validateSymlinkTarget(normLink, target, s.mode, s.globs); err != nil {
			return err
		}
		return nil
	default:
		return s.denyOff(OpSymlink, normLink)
	}
}

func validateSymlinkTarget(normLink, target string, mode vmproto.MountMode, globs []compiledGlob) error {
	if target == "" || strings.ContainsRune(target, '\x00') {
		return &PolicyError{
			Sentinel:  ErrPathTraversal,
			Operation: OpSymlink,
			Path:      normLink,
			Mode:      mode,
			Reason:    "invalid symlink target",
		}
	}
	slashTarget := strings.ReplaceAll(target, "\\", "/")
	if strings.HasPrefix(slashTarget, "/") || hasWindowsDrivePrefix(slashTarget) {
		return &PolicyError{
			Sentinel:  ErrPathTraversal,
			Operation: OpSymlink,
			Path:      normLink,
			Mode:      mode,
			Reason:    "absolute symlink target rejected",
		}
	}

	parent := path.Dir(normLink)
	var stack []string
	if parent != "." && parent != "" {
		stack = strings.Split(parent, "/")
	}
	for _, seg := range strings.Split(slashTarget, "/") {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			if len(stack) == 0 {
				return &PolicyError{
					Sentinel:  ErrPathTraversal,
					Operation: OpSymlink,
					Path:      normLink,
					Mode:      mode,
					Reason:    "relative symlink target escapes share root",
				}
			}
			stack = stack[:len(stack)-1]
			continue
		}
		stack = append(stack, seg)
	}

	resolvedRel := strings.Join(stack, "/")
	if matchAnyGlob(globs, resolvedRel) {
		return &PolicyError{
			Sentinel:  ErrAccessDenied,
			Operation: OpSymlink,
			Path:      normLink,
			Mode:      mode,
			Reason:    "symlink target points to hidefs-hidden path",
		}
	}
	return nil
}

func (e *PolicyEngine) checkNonDestructiveMutation(op Operation, relPath string) error {
	s := e.snapshot()
	if s.mode == vmproto.MountModeOff {
		return s.denyOff(op, relPath)
	}
	norm, err := e.validatePath(op, relPath, s.mode, s.globs, s.rootCanonical)
	if err != nil {
		return err
	}
	switch s.mode {
	case vmproto.MountModeRO:
		return s.denyReadOnly(op, norm)
	case vmproto.MountModeRW, vmproto.MountModeRWD:
		return nil
	default:
		return s.denyOff(op, norm)
	}
}
