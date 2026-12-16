package daemon

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unicode/utf8"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	defaultSessionsRoot = "/sessions"
	defaultFSReadBytes  = 1024 * 1024     // 1 MiB
	maxFSReadBytes      = 8 * 1024 * 1024 // 8 MiB
	maxSymlinkDepth     = 40
)

func pathBlockedErr(msg string) *vmproto.RPCError {
	return &vmproto.RPCError{
		Code:    vmproto.ErrCodePathBlocked,
		Message: msg,
	}
}

func marshalErrnoData(errno string) json.RawMessage {
	if errno == "" {
		return nil
	}
	b, _ := json.Marshal(map[string]string{"errno": errno})
	return b
}

// isBlockedBackingPath reports whether raw targets the raw Plan9 (/run/navis/9p)
// or VirtioFS (/mnt/host) host backing mount trees that bypass fsguard FUSE.
func isBlockedBackingPath(raw string) bool {
	if raw == "" {
		return false
	}
	slash := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	cleaned := path.Clean(slash)
	lower := strings.ToLower(cleaned)
	if lower == "/run/navis/9p" || strings.HasPrefix(lower, "/run/navis/9p/") {
		return true
	}
	if lower == "/mnt/host" || strings.HasPrefix(lower, "/mnt/host/") {
		return true
	}
	return false
}

func relWithinRoot(root, target string) (string, bool) {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return "", false
	}
	if rel == "." {
		return ".", true
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || filepath.IsAbs(rel) {
		return "", false
	}
	return rel, true
}

// resolveSessionPath normalizes rawPath and verifies that neither the lexical
// path nor any symlink component (including dangling symlinks) escapes
// d.sessionsRoot or reaches blocked host backing directories (/run/navis/9p, /mnt/host).
func (d *Daemon) resolveSessionPath(rawPath string) (string, error) {
	if rawPath == "" {
		return "", invalidParamsErr("path is required")
	}
	if strings.ContainsRune(rawPath, 0) {
		return "", pathBlockedErr("path contains NUL byte")
	}
	if isBlockedBackingPath(rawPath) {
		return "", pathBlockedErr(fmt.Sprintf("access to host backing path %q is blocked; paths must reside within %s", rawPath, d.sessionsRoot))
	}

	rootRaw := d.sessionsRoot
	if rootRaw == "" {
		rootRaw = defaultSessionsRoot
	}

	// On Windows when SessionsRoot uses the POSIX default "/sessions" (without a
	// drive prefix), perform strict POSIX containment validation before touching OS paths.
	if runtime.GOOS == "windows" && strings.HasPrefix(rootRaw, "/") {
		rawSlash := strings.ReplaceAll(rawPath, "\\", "/")
		if !strings.HasPrefix(rawSlash, "/") {
			return "", pathBlockedErr(fmt.Sprintf("path %q must be an absolute path within %s", rawPath, rootRaw))
		}
		cleanSlash := path.Clean(rawSlash)
		rootSlash := path.Clean(rootRaw)
		if isBlockedBackingPath(cleanSlash) {
			return "", pathBlockedErr(fmt.Sprintf("access to host backing path %q is blocked", rawPath))
		}
		if cleanSlash != rootSlash && !strings.HasPrefix(cleanSlash, rootSlash+"/") {
			return "", pathBlockedErr(fmt.Sprintf("path %q escapes sessions root %s", rawPath, rootSlash))
		}
		return filepath.FromSlash(cleanSlash), nil
	}

	if !filepath.IsAbs(rawPath) {
		return "", pathBlockedErr(fmt.Sprintf("path %q must be an absolute path within %s", rawPath, rootRaw))
	}

	cleanRoot := filepath.Clean(rootRaw)
	cleanTarget := filepath.Clean(rawPath)
	if isBlockedBackingPath(cleanTarget) {
		return "", pathBlockedErr(fmt.Sprintf("access to host backing path %q is blocked", rawPath))
	}

	rel, ok := relWithinRoot(cleanRoot, cleanTarget)
	if !ok {
		return "", pathBlockedErr(fmt.Sprintf("path %q escapes sessions root %s", rawPath, cleanRoot))
	}

	evalRoot := cleanRoot
	if resolvedRoot, err := filepath.EvalSymlinks(cleanRoot); err == nil {
		evalRoot = filepath.Clean(resolvedRoot)
	}

	return resolveWithinRoot(evalRoot, rel)
}

func resolveWithinRoot(evalRoot, rel string) (string, error) {
	var queue []string
	if rel != "." && rel != "" {
		queue = strings.Split(rel, string(os.PathSeparator))
	}

	cur := evalRoot
	symlinksFollowed := 0

	for len(queue) > 0 {
		part := queue[0]
		queue = queue[1:]
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			parent := filepath.Dir(cur)
			if _, ok := relWithinRoot(evalRoot, parent); !ok {
				return "", pathBlockedErr("path escapes sessions root")
			}
			cur = parent
			continue
		}

		next := filepath.Join(cur, part)
		if isBlockedBackingPath(next) {
			return "", pathBlockedErr(fmt.Sprintf("path %q targets blocked host backing directory", next))
		}
		if _, ok := relWithinRoot(evalRoot, next); !ok {
			return "", pathBlockedErr("path escapes sessions root")
		}

		fi, err := os.Lstat(next)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				// Remaining path components do not exist yet; verify lexical containment.
				rem := next
				for _, r := range queue {
					rem = filepath.Join(rem, r)
				}
				rem = filepath.Clean(rem)
				if isBlockedBackingPath(rem) {
					return "", pathBlockedErr(fmt.Sprintf("path %q targets blocked host backing directory", rem))
				}
				if _, ok := relWithinRoot(evalRoot, rem); !ok {
					return "", pathBlockedErr("path escapes sessions root")
				}
				return rem, nil
			}
			// Propagate EACCES / EROFS / ENOTDIR from FUSE or OS to caller's error mapper.
			return "", err
		}

		if fi.Mode()&os.ModeSymlink != 0 {
			symlinksFollowed++
			if symlinksFollowed > maxSymlinkDepth {
				return "", pathBlockedErr("too many levels of symbolic links")
			}
			linkTarget, err := os.Readlink(next)
			if err != nil {
				return "", err
			}
			if isBlockedBackingPath(linkTarget) {
				return "", pathBlockedErr(fmt.Sprintf("symlink %q targets blocked host backing directory %q", next, linkTarget))
			}

			var targetPath string
			if filepath.IsAbs(linkTarget) {
				targetPath = filepath.Clean(linkTarget)
			} else {
				targetPath = filepath.Clean(filepath.Join(cur, linkTarget))
			}
			if isBlockedBackingPath(targetPath) {
				return "", pathBlockedErr(fmt.Sprintf("symlink %q resolves to blocked host backing directory %q", next, targetPath))
			}

			targetRel, ok := relWithinRoot(evalRoot, targetPath)
			if !ok {
				return "", pathBlockedErr(fmt.Sprintf("symlink %q resolves outside sessions root", next))
			}

			// Re-walk resolved symlink target from evalRoot followed by remaining components.
			cur = evalRoot
			var nextQueue []string
			if targetRel != "." && targetRel != "" {
				nextQueue = strings.Split(targetRel, string(os.PathSeparator))
			}
			queue = append(nextQueue, queue...)
			continue
		}

		cur = next
	}

	if isBlockedBackingPath(cur) {
		return "", pathBlockedErr(fmt.Sprintf("path %q targets blocked host backing directory", cur))
	}
	if _, ok := relWithinRoot(evalRoot, cur); !ok {
		return "", pathBlockedErr("path escapes sessions root")
	}
	return cur, nil
}

// MapFSError translates OS/FUSE filesystem errors into structured vmproto RPC
// errors so upper layers can accurately distinguish read-only mounts (EROFS),
// rw delete-protected overwrites (EACCES), and blocked paths.
func MapFSError(op string, err error, existed bool) *vmproto.RPCError {
	if err == nil {
		return nil
	}
	var rpcErr *vmproto.RPCError
	if errors.As(err, &rpcErr) {
		return rpcErr
	}
	switch {
	case errors.Is(err, syscall.EROFS):
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeReadOnly,
			Message: fmt.Sprintf("%s: read-only filesystem (EROFS): %v", op, err),
			Data:    marshalErrnoData("EROFS"),
		}
	case errors.Is(err, syscall.EACCES), errors.Is(err, syscall.EPERM), errors.Is(err, os.ErrPermission):
		if op == "fsWrite" && existed {
			return &vmproto.RPCError{
				Code:    vmproto.ErrCodeDeleteBlocked,
				Message: fmt.Sprintf("%s: overwrite blocked or permission denied (EACCES): %v", op, err),
				Data:    marshalErrnoData("EACCES"),
			}
		}
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodePathBlocked,
			Message: fmt.Sprintf("%s: permission denied (EACCES): %v", op, err),
			Data:    marshalErrnoData("EACCES"),
		}
	case errors.Is(err, os.ErrExist), errors.Is(err, syscall.EEXIST):
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: fmt.Sprintf("%s: file already exists: %v", op, err),
			Data:    marshalErrnoData("EEXIST"),
		}
	case errors.Is(err, os.ErrNotExist), errors.Is(err, syscall.ENOENT):
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInternalError,
			Message: fmt.Sprintf("%s: not found: %v", op, err),
			Data:    marshalErrnoData("ENOENT"),
		}
	default:
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInternalError,
			Message: fmt.Sprintf("%s: %v", op, err),
		}
	}
}

func (d *Daemon) handleFSRead(raw json.RawMessage) (any, error) {
	var params vmproto.FSReadParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode fsRead params: %v", err))
	}
	if strings.TrimSpace(params.Path) == "" {
		return nil, invalidParamsErr("fsRead: path is required")
	}
	if params.Offset < 0 {
		return nil, invalidParamsErr("fsRead: offset must be non-negative")
	}

	maxBytes := params.MaxBytes
	if maxBytes <= 0 {
		maxBytes = defaultFSReadBytes
	}
	if maxBytes > maxFSReadBytes {
		maxBytes = maxFSReadBytes
	}

	resolved, err := d.resolveSessionPath(params.Path)
	if err != nil {
		return nil, MapFSError("fsRead", err, false)
	}

	fi, err := os.Stat(resolved)
	if err != nil {
		return nil, MapFSError("fsRead", err, false)
	}
	if fi.IsDir() {
		return vmproto.FSReadResult{
			Content:   "",
			Encoding:  "utf8",
			SizeBytes: fi.Size(),
			Truncated: false,
			IsDir:     true,
			MtimeMs:   fi.ModTime().UnixMilli(),
		}, nil
	}

	f, err := os.Open(resolved)
	if err != nil {
		return nil, MapFSError("fsRead", err, true)
	}
	defer f.Close()

	sizeBytes := fi.Size()
	mtimeMs := fi.ModTime().UnixMilli()
	if fStat, statErr := f.Stat(); statErr == nil {
		sizeBytes = fStat.Size()
		mtimeMs = fStat.ModTime().UnixMilli()
	}

	if params.Offset > 0 {
		if params.Offset >= sizeBytes {
			return vmproto.FSReadResult{
				Content:   "",
				Encoding:  "utf8",
				SizeBytes: sizeBytes,
				Truncated: false,
				IsDir:     false,
				MtimeMs:   mtimeMs,
			}, nil
		}
		if _, err := f.Seek(params.Offset, io.SeekStart); err != nil {
			return nil, MapFSError("fsRead", err, true)
		}
	}

	buf, err := io.ReadAll(io.LimitReader(f, int64(maxBytes)+1))
	if err != nil {
		return nil, MapFSError("fsRead", err, true)
	}

	truncated := false
	if len(buf) > maxBytes {
		buf = buf[:maxBytes]
		truncated = true
	} else if params.Offset+int64(len(buf)) < sizeBytes {
		truncated = true
	}

	encoding := "utf8"
	content := string(buf)
	if !utf8.Valid(buf) || bytes.IndexByte(buf, 0) >= 0 {
		encoding = "base64"
		content = base64.StdEncoding.EncodeToString(buf)
	}

	return vmproto.FSReadResult{
		Content:   content,
		Encoding:  encoding,
		SizeBytes: sizeBytes,
		Truncated: truncated,
		IsDir:     false,
		MtimeMs:   mtimeMs,
	}, nil
}

func (d *Daemon) handleFSWrite(raw json.RawMessage) (any, error) {
	var params vmproto.FSWriteParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode fsWrite params: %v", err))
	}
	if strings.TrimSpace(params.Path) == "" {
		return nil, invalidParamsErr("fsWrite: path is required")
	}

	var data []byte
	enc := strings.ToLower(strings.TrimSpace(params.Encoding))
	switch enc {
	case "", "utf8", "utf-8":
		data = []byte(params.Content)
	case "base64":
		decoded, err := base64.StdEncoding.DecodeString(params.Content)
		if err != nil {
			return nil, invalidParamsErr(fmt.Sprintf("fsWrite invalid base64: %v", err))
		}
		data = decoded
	default:
		return nil, invalidParamsErr(fmt.Sprintf("fsWrite unsupported encoding %q", params.Encoding))
	}

	resolved, err := d.resolveSessionPath(params.Path)
	if err != nil {
		return nil, MapFSError("fsWrite", err, false)
	}

	// Refuse writing directly onto the sessions root directory itself.
	rootClean := filepath.Clean(d.sessionsRoot)
	evalRoot := rootClean
	if r, evalErr := filepath.EvalSymlinks(rootClean); evalErr == nil {
		evalRoot = filepath.Clean(r)
	}
	if resolved == rootClean || resolved == evalRoot {
		return nil, pathBlockedErr("fsWrite: cannot overwrite sessions root directory")
	}

	existed := false
	if fi, lstatErr := os.Lstat(resolved); lstatErr == nil {
		existed = true
		if fi.IsDir() {
			return nil, invalidParamsErr(fmt.Sprintf("fsWrite: target %q is a directory", params.Path))
		}
	} else if !errors.Is(lstatErr, os.ErrNotExist) {
		return nil, MapFSError("fsWrite", lstatErr, false)
	}

	if params.CreateDirs {
		parent := filepath.Dir(resolved)
		if err := os.MkdirAll(parent, 0o755); err != nil {
			return nil, MapFSError("fsWrite", err, false)
		}
	}

	allowOverwrite := true
	if params.AllowOverwrite != nil {
		allowOverwrite = *params.AllowOverwrite
	}

	flags := os.O_WRONLY | os.O_CREATE
	if allowOverwrite {
		flags |= os.O_TRUNC
	} else {
		flags |= os.O_EXCL
	}

	f, err := os.OpenFile(resolved, flags, 0o644)
	if err != nil {
		return nil, MapFSError("fsWrite", err, existed)
	}

	written, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil {
		return nil, MapFSError("fsWrite", writeErr, existed)
	}
	if closeErr != nil {
		return nil, MapFSError("fsWrite", closeErr, existed)
	}

	return vmproto.FSWriteResult{
		Path:         resolved,
		BytesWritten: written,
	}, nil
}
