package sftp

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

var validUnixIdentityRe = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)

// Service executes SFTP metadata, inline edit, permission, and extraction operations.
type Service struct {
	pool     *Pool
	acquirer ConnAcquirer
}

// NewService constructs an SFTP Service backed by pool and acquirer.
func NewService(pool *Pool, acquirer ConnAcquirer) *Service {
	return &Service{pool: pool, acquirer: acquirer}
}

// Pool returns the underlying SFTP client pool.
func (s *Service) Pool() *Pool { return s.pool }

// List returns directory entries at remotePath (defaults to "."), sorted dirs-first.
func (s *Service) List(ctx context.Context, hostID, remotePath string, showHidden bool) (ListResult, error) {
	if strings.TrimSpace(remotePath) == "" {
		remotePath = "."
	}
	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return ListResult{}, err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	sc := pc.Client()
	realPath, err := sc.RealPath(remotePath)
	if err != nil {
		opErr = err
		return ListResult{}, classifySftpErr(err, remotePath)
	}
	infos, err := sc.ReadDir(realPath)
	if err != nil {
		opErr = err
		return ListResult{}, classifySftpErr(err, realPath)
	}

	entries := make([]Entry, 0, len(infos))
	for _, fi := range infos {
		name := fi.Name()
		if name == "." || name == ".." {
			continue
		}
		hidden := strings.HasPrefix(name, ".")
		if hidden && !showHidden {
			continue
		}
		fullPath := path.Join(realPath, name)
		entries = append(entries, buildEntry(sc, fullPath, fi))
	}

	sort.Slice(entries, func(i, j int) bool {
		di := entries[i].Kind == "dir"
		dj := entries[j].Kind == "dir"
		if di != dj {
			return di
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	return ListResult{
		Path:     remotePath,
		RealPath: realPath,
		Entries:  entries,
		Elevated: pc.Elevated(),
	}, nil
}

// Stat returns metadata for a single remote path.
func (s *Service) Stat(ctx context.Context, hostID, remotePath string) (Entry, error) {
	if err := validateRemotePath(remotePath, false); err != nil {
		return Entry{}, err
	}
	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return Entry{}, err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	sc := pc.Client()
	fi, err := sc.Lstat(remotePath)
	if err != nil {
		opErr = err
		return Entry{}, classifySftpErr(err, remotePath)
	}
	return buildEntry(sc, remotePath, fi), nil
}

// Mkdir creates a directory (recursively when recursive is true).
func (s *Service) Mkdir(ctx context.Context, hostID, remotePath string, recursive bool) error {
	if err := validateRemotePath(remotePath, true); err != nil {
		return err
	}
	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	if recursive {
		opErr = pc.Client().MkdirAll(remotePath)
	} else {
		opErr = pc.Client().Mkdir(remotePath)
	}
	return classifySftpErr(opErr, remotePath)
}

// Rename renames or moves oldPath to newPath, preferring atomic posix-rename@openssh.com.
func (s *Service) Rename(ctx context.Context, hostID, oldPath, newPath string) error {
	if err := validateRemotePath(oldPath, true); err != nil {
		return err
	}
	if err := validateRemotePath(newPath, true); err != nil {
		return err
	}
	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	opErr = atomicRename(pc.Client(), oldPath, newPath)
	return classifySftpErr(opErr, newPath)
}

// Delete removes one or more remote files or directories, strictly rejecting "/" or empty paths.
func (s *Service) Delete(ctx context.Context, hostID string, paths []string, recursive bool) error {
	if len(paths) == 0 {
		return types.NewError(types.ErrCodeInvalid, "at least one path is required")
	}
	for _, p := range paths {
		if err := validateRemotePath(p, true); err != nil {
			return err
		}
	}

	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	sc := pc.Client()
	for _, p := range paths {
		if err := deleteOne(sc, p, recursive); err != nil {
			opErr = err
			return classifySftpErr(err, p)
		}
	}
	return nil
}

func deleteOne(sc *sftp.Client, p string, recursive bool) error {
	fi, err := sc.Lstat(p)
	if err != nil {
		return err
	}
	if !fi.IsDir() || fi.Mode()&os.ModeSymlink != 0 {
		return sc.Remove(p)
	}
	if !recursive {
		return sc.RemoveDirectory(p)
	}
	entries, err := sc.ReadDir(p)
	if err != nil {
		return err
	}
	for _, child := range entries {
		if child.Name() == "." || child.Name() == ".." {
			continue
		}
		if err := deleteOne(sc, path.Join(p, child.Name()), true); err != nil {
			return err
		}
	}
	return sc.RemoveDirectory(p)
}

// ChmodChown applies Unix mode bits and/or owner:group changes, optionally recursive or via sudo.
func (s *Service) ChmodChown(ctx context.Context, req ChmodChownRequest) error {
	if err := validateRemotePath(req.Path, req.Recursive); err != nil {
		return err
	}
	owner := strings.TrimSpace(req.Owner)
	group := strings.TrimSpace(req.Group)
	if req.Mode == nil && owner == "" && group == "" {
		return types.NewError(types.ErrCodeInvalid, "at least one of mode, owner, or group must be provided")
	}
	if req.Mode != nil && *req.Mode > 0o7777 {
		return types.NewError(types.ErrCodeInvalid, "mode must be between 0000 and 7777")
	}
	if owner != "" && !validUnixIdentityRe.MatchString(owner) {
		return types.NewError(types.ErrCodeInvalid, "invalid owner identifier")
	}
	if group != "" && !validUnixIdentityRe.MatchString(group) {
		return types.NewError(types.ErrCodeInvalid, "invalid group identifier")
	}

	// Fast pure-SFTP path for non-recursive chmod without chown/sudo.
	if req.Mode != nil && owner == "" && group == "" && !req.Recursive && !req.UseSudo {
		pc, err := s.pool.Acquire(ctx, req.HostID)
		if err != nil {
			return err
		}
		var opErr error
		defer func() { pc.Release(opErr) }()
		opErr = pc.Client().Chmod(req.Path, os.FileMode(*req.Mode))
		return classifySftpErr(opErr, req.Path)
	}

	if s.acquirer == nil {
		return types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}
	mc, releaseSSH, err := s.acquirer.Acquire(ctx, req.HostID)
	if err != nil {
		return err
	}
	defer releaseSSH()

	prefix := ""
	if req.UseSudo {
		prefix = "sudo -n "
	}
	recFlag := ""
	if req.Recursive {
		recFlag = "-R "
	}

	var cmds []string
	if req.Mode != nil {
		cmds = append(cmds, fmt.Sprintf("%schmod %s%04o -- %s", prefix, recFlag, *req.Mode, shellQuote(req.Path)))
	}
	if owner != "" || group != "" {
		spec := owner
		if group != "" {
			spec = owner + ":" + group
		}
		cmds = append(cmds, fmt.Sprintf("%schown %s%s -- %s", prefix, recFlag, shellQuote(spec), shellQuote(req.Path)))
	}

	if _, err := execSSHCommand(ctx, mc.Client, strings.Join(cmds, " && "), nil, 30*time.Second); err != nil {
		low := strings.ToLower(err.Error())
		if req.UseSudo && (strings.Contains(low, "password") || strings.Contains(low, "sudo")) {
			return types.WrapError(types.ErrCodeSudoDenied, "sudo permission denied", err)
		}
		if strings.Contains(low, "permission denied") || strings.Contains(low, "operation not permitted") {
			return types.WrapError(types.ErrCodePermissionDenied, "permission denied", err)
		}
		return types.WrapError(types.ErrCodeInternal, "chmod/chown failed", err)
	}
	return nil
}

func atomicRename(sc *sftp.Client, oldPath, newPath string) error {
	if err := sc.PosixRename(oldPath, newPath); err == nil {
		return nil
	}
	if err := sc.Rename(oldPath, newPath); err == nil {
		return nil
	}
	// Fallback for SFTP servers lacking posix-rename@openssh.com when destination exists.
	_ = sc.Remove(newPath)
	return sc.Rename(oldPath, newPath)
}

func buildEntry(sc *sftp.Client, fullPath string, fi os.FileInfo) Entry {
	mode := fi.Mode()
	kind := "other"
	switch {
	case mode&os.ModeSymlink != 0:
		kind = "symlink"
	case mode.IsDir():
		kind = "dir"
	case mode.IsRegular():
		kind = "file"
	}

	var (
		uid, gid   uint32
		owner, grp string
		linkTarget string
	)
	if st, ok := fi.Sys().(*sftp.FileStat); ok && st != nil {
		uid = st.UID
		gid = st.GID
		owner = strconv.FormatUint(uint64(st.UID), 10)
		grp = strconv.FormatUint(uint64(st.GID), 10)
	}
	if kind == "symlink" && sc != nil {
		if target, err := sc.ReadLink(fullPath); err == nil {
			linkTarget = target
		}
	}

	name := fi.Name()
	hidden := strings.HasPrefix(name, ".")
	modTime := fi.ModTime().UTC()
	modeStr := mode.String()

	return Entry{
		Name:       name,
		Path:       fullPath,
		Kind:       kind,
		Size:       fi.Size(),
		Mode:       uint32(mode & 0o7777),
		ModeText:   modeStr,
		ModeString: modeStr,
		UID:        uid,
		GID:        gid,
		Owner:      owner,
		Group:      grp,
		ModifiedAt: modTime.Format(time.RFC3339),
		MtimeMs:    modTime.UnixMilli(),
		LinkTarget: linkTarget,
		IsHidden:   hidden,
		Hidden:     hidden,
	}
}

func validateRemotePath(p string, forbidRoot bool) error {
	trimmed := strings.TrimSpace(p)
	if trimmed == "" || strings.ContainsRune(trimmed, 0) {
		return types.NewError(types.ErrCodeInvalid, "remote path is required and must not contain NUL bytes")
	}
	cleaned := path.Clean(trimmed)
	if forbidRoot && (cleaned == "/" || cleaned == "." || cleaned == "..") {
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("refusing unsafe remote path %q", p))
	}
	return nil
}

func classifySftpErr(err error, remotePath string) error {
	if err == nil {
		return nil
	}
	if se, ok := types.AsError(err); ok {
		return se
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, sftp.ErrSSHFxNoSuchFile) {
		return types.WrapError(types.ErrCodeNotFound, "remote path not found: "+remotePath, err)
	}
	if errors.Is(err, os.ErrPermission) || errors.Is(err, sftp.ErrSSHFxPermissionDenied) {
		return types.WrapError(types.ErrCodePermissionDenied, "permission denied: "+remotePath, err)
	}
	if errors.Is(err, sftp.ErrSSHFxOpUnsupported) {
		return types.WrapError(types.ErrCodeSftpUnavailable, "operation unsupported by remote SFTP server", err)
	}
	return types.WrapError(types.ErrCodeInternal, "SFTP operation failed", err)
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
