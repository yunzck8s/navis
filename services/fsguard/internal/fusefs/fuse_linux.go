//go:build linux

// Package fusefs provides the Linux FUSE v2 filesystem wrapper that enforces
// fsguard.PolicyEngine over a backing directory using github.com/hanwen/go-fuse/v2.
package fusefs

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"syscall"
	"time"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"
	"github.com/yunzck8s/navis/services/fsguard/pkg/policy"
)

// ErrFUSEUnsupported is returned on platforms where Linux FUSE is unavailable.
var ErrFUSEUnsupported = errors.New("fusefs: Linux FUSE is only supported on Linux")

// Linux renameat2 flag that swaps two existing entries destructively.
const renameExchangeFlag uint32 = 2

// Server represents a mounted fsguard FUSE filesystem instance.
type Server struct {
	fuseSrv *fuse.Server
	engine  *policy.PolicyEngine
}

// Mount mounts a policy-enforcing FUSE loopback filesystem backed by sourceDir
// onto mountPoint using engine.
func Mount(sourceDir, mountPoint string, engine *policy.PolicyEngine, debug bool) (*Server, error) {
	if engine == nil {
		return nil, fmt.Errorf("fusefs: policy engine is required")
	}
	if sourceDir == "" || mountPoint == "" {
		return nil, fmt.Errorf("fusefs: sourceDir and mountPoint are required")
	}

	absSource, err := filepath.Abs(sourceDir)
	if err != nil {
		return nil, fmt.Errorf("fusefs: resolve source dir: %w", err)
	}
	if eval, err := filepath.EvalSymlinks(absSource); err == nil {
		absSource = eval
	}
	fi, err := os.Stat(absSource)
	if err != nil {
		return nil, fmt.Errorf("fusefs: stat source dir %q: %w", absSource, err)
	}
	if !fi.IsDir() {
		return nil, fmt.Errorf("fusefs: source %q is not a directory", absSource)
	}

	if err := os.MkdirAll(mountPoint, 0o755); err != nil {
		return nil, fmt.Errorf("fusefs: ensure mountpoint %q: %w", mountPoint, err)
	}

	lbRootRaw, err := fs.NewLoopbackRoot(absSource)
	if err != nil {
		return nil, fmt.Errorf("fusefs: init loopback root: %w", err)
	}
	lbRoot, ok := lbRootRaw.(*fs.LoopbackNode)
	if !ok {
		return nil, fmt.Errorf("fusefs: unexpected loopback root node type %T", lbRootRaw)
	}

	root := &guardedNode{
		LoopbackNode: lbRoot,
		engine:       engine,
		sourceRoot:   absSource,
	}
	lbRoot.RootData.RootNode = root

	// Zero timeouts ensure live SetMode hot-switches and hidefs changes apply
	// immediately without stale kernel dentry/attribute cache entries.
	zeroTimeout := time.Duration(0)
	opts := &fs.Options{
		MountOptions: fuse.MountOptions{
			AllowOther: true,
			FsName:     "navis-fsguard",
			Name:       "fsguard",
			Debug:      debug,
		},
		EntryTimeout:    &zeroTimeout,
		AttrTimeout:     &zeroTimeout,
		NegativeTimeout: &zeroTimeout,
	}

	srv, err := fs.Mount(mountPoint, root, opts)
	if err != nil {
		return nil, fmt.Errorf("fusefs: mount %q on %q: %w", absSource, mountPoint, err)
	}
	return &Server{fuseSrv: srv, engine: engine}, nil
}

// Engine returns the PolicyEngine attached to this mounted FUSE server.
func (s *Server) Engine() *policy.PolicyEngine {
	if s == nil {
		return nil
	}
	return s.engine
}

// Wait blocks until the FUSE filesystem is unmounted.
func (s *Server) Wait() {
	if s != nil && s.fuseSrv != nil {
		s.fuseSrv.Wait()
	}
}

// Unmount unmounts the FUSE filesystem cleanly.
func (s *Server) Unmount() error {
	if s == nil || s.fuseSrv == nil {
		return nil
	}
	return s.fuseSrv.Unmount()
}

type guardedNode struct {
	*fs.LoopbackNode
	engine     *policy.PolicyEngine
	sourceRoot string
}

var (
	_ fs.NodeWrapChilder    = (*guardedNode)(nil)
	_ fs.NodeLookuper       = (*guardedNode)(nil)
	_ fs.NodeGetattrer      = (*guardedNode)(nil)
	_ fs.NodeStatxer        = (*guardedNode)(nil)
	_ fs.NodeReadlinker     = (*guardedNode)(nil)
	_ fs.NodeOpener         = (*guardedNode)(nil)
	_ fs.NodeCreater        = (*guardedNode)(nil)
	_ fs.NodeMkdirer        = (*guardedNode)(nil)
	_ fs.NodeMknoder        = (*guardedNode)(nil)
	_ fs.NodeSymlinker      = (*guardedNode)(nil)
	_ fs.NodeLinker         = (*guardedNode)(nil)
	_ fs.NodeUnlinker       = (*guardedNode)(nil)
	_ fs.NodeRmdirer        = (*guardedNode)(nil)
	_ fs.NodeRenamer        = (*guardedNode)(nil)
	_ fs.NodeSetattrer      = (*guardedNode)(nil)
	_ fs.NodeSetxattrer     = (*guardedNode)(nil)
	_ fs.NodeRemovexattrer  = (*guardedNode)(nil)
	_ fs.NodeTmpfiler       = (*guardedNode)(nil)
	_ fs.NodeCopyFileRanger = (*guardedNode)(nil)
	_ fs.NodeReaddirer      = (*guardedNode)(nil)
	_ fs.NodeOpendirHandler = (*guardedNode)(nil)
	_ fs.NodeStatfser       = (*guardedNode)(nil)
)

func (n *guardedNode) WrapChild(ctx context.Context, ops fs.InodeEmbedder) fs.InodeEmbedder {
	if lb, ok := ops.(*fs.LoopbackNode); ok {
		return &guardedNode{
			LoopbackNode: lb,
			engine:       n.engine,
			sourceRoot:   n.sourceRoot,
		}
	}
	return ops
}

func (n *guardedNode) relPath() string {
	var rootInode *fs.Inode
	if n.RootData != nil && n.RootData.RootNode != nil {
		rootInode = n.RootData.RootNode.EmbeddedInode()
	} else {
		rootInode = n.Root()
	}
	rel := n.Path(rootInode)
	if rel == "." {
		return ""
	}
	return rel
}

func (n *guardedNode) childRelPath(name string) string {
	base := n.relPath()
	if base == "" {
		return name
	}
	return path.Join(base, name)
}

func (n *guardedNode) fullPath() string {
	rel := n.relPath()
	if rel == "" {
		return n.sourceRoot
	}
	return filepath.Join(n.sourceRoot, filepath.FromSlash(rel))
}

func errnoFromErr(err error) syscall.Errno {
	if err == nil {
		return fs.OK
	}
	switch {
	case errors.Is(err, policy.ErrNotFound):
		return syscall.ENOENT
	case errors.Is(err, policy.ErrReadOnly):
		return syscall.EROFS
	case errors.Is(err, policy.ErrDeleteBlocked):
		return syscall.EACCES
	case errors.Is(err, policy.ErrAccessDenied):
		return syscall.EACCES
	default:
		return syscall.EACCES
	}
}

func (n *guardedNode) Statfs(ctx context.Context, out *fuse.StatfsOut) syscall.Errno {
	if err := n.engine.CheckRead(n.relPath()); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Statfs(ctx, out)
}

func (n *guardedNode) Lookup(ctx context.Context, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	if err := n.engine.CheckLookup(n.childRelPath(name)); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Lookup(ctx, name, out)
}

func (n *guardedNode) Getattr(ctx context.Context, f fs.FileHandle, out *fuse.AttrOut) syscall.Errno {
	if err := n.engine.CheckStat(n.relPath()); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Getattr(ctx, f, out)
}

func (n *guardedNode) Statx(ctx context.Context, f fs.FileHandle, flags uint32, mask uint32, out *fuse.StatxOut) syscall.Errno {
	if err := n.engine.CheckStat(n.relPath()); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Statx(ctx, f, flags, mask, out)
}

func (n *guardedNode) Readlink(ctx context.Context) ([]byte, syscall.Errno) {
	if err := n.engine.CheckRead(n.relPath()); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Readlink(ctx)
}

func (n *guardedNode) Open(ctx context.Context, flags uint32) (fs.FileHandle, uint32, syscall.Errno) {
	accMode := flags & syscall.O_ACCMODE
	isWrite := accMode == syscall.O_WRONLY || accMode == syscall.O_RDWR || flags&syscall.O_APPEND != 0
	isCreate := flags&syscall.O_CREAT != 0
	isTrunc := flags&syscall.O_TRUNC != 0

	exists := false
	if _, err := os.Lstat(n.fullPath()); err == nil {
		exists = true
	}
	if err := n.engine.CheckOpen(n.relPath(), isWrite, isCreate, isTrunc, exists); err != nil {
		return nil, 0, errnoFromErr(err)
	}
	return n.LoopbackNode.Open(ctx, flags)
}

func (n *guardedNode) Create(ctx context.Context, name string, flags uint32, mode uint32, out *fuse.EntryOut) (*fs.Inode, fs.FileHandle, uint32, syscall.Errno) {
	childRel := n.childRelPath(name)
	exists := false
	if _, err := os.Lstat(filepath.Join(n.fullPath(), name)); err == nil {
		exists = true
	}
	isTrunc := flags&syscall.O_TRUNC != 0
	if err := n.engine.CheckOpen(childRel, true, true, isTrunc, exists); err != nil {
		return nil, nil, 0, errnoFromErr(err)
	}
	return n.LoopbackNode.Create(ctx, name, flags, mode, out)
}

func (n *guardedNode) Mkdir(ctx context.Context, name string, mode uint32, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	if err := n.engine.CheckMkdir(n.childRelPath(name)); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Mkdir(ctx, name, mode, out)
}

func (n *guardedNode) Mknod(ctx context.Context, name string, mode, rdev uint32, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	if err := n.engine.CheckMknod(n.childRelPath(name)); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Mknod(ctx, name, mode, rdev, out)
}

func (n *guardedNode) Symlink(ctx context.Context, target, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	if err := n.engine.CheckSymlink(n.childRelPath(name), target); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Symlink(ctx, target, name, out)
}

func (n *guardedNode) Link(ctx context.Context, target fs.InodeEmbedder, name string, out *fuse.EntryOut) (*fs.Inode, syscall.Errno) {
	var targetRel string
	delegateTarget := target
	if gn, ok := target.(*guardedNode); ok {
		targetRel = gn.relPath()
		delegateTarget = gn.LoopbackNode
	} else {
		targetRel = target.EmbeddedInode().Path(n.Root())
	}
	if err := n.engine.CheckLink(targetRel, n.childRelPath(name)); err != nil {
		return nil, errnoFromErr(err)
	}
	return n.LoopbackNode.Link(ctx, delegateTarget, name, out)
}

func (n *guardedNode) Unlink(ctx context.Context, name string) syscall.Errno {
	if err := n.engine.CheckUnlink(n.childRelPath(name)); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Unlink(ctx, name)
}

func (n *guardedNode) Rmdir(ctx context.Context, name string) syscall.Errno {
	if err := n.engine.CheckRmdir(n.childRelPath(name)); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Rmdir(ctx, name)
}

func (n *guardedNode) Rename(ctx context.Context, name string, newParent fs.InodeEmbedder, newName string, flags uint32) syscall.Errno {
	oldRel := n.childRelPath(name)

	var newParentRel string
	var newParentFull string
	delegateParent := newParent
	if gn, ok := newParent.(*guardedNode); ok {
		newParentRel = gn.relPath()
		newParentFull = gn.fullPath()
		delegateParent = gn.LoopbackNode
	} else {
		newParentRel = newParent.EmbeddedInode().Path(n.Root())
		if newParentRel == "." {
			newParentRel = ""
		}
		newParentFull = filepath.Join(n.sourceRoot, filepath.FromSlash(newParentRel))
	}

	newRel := newName
	if newParentRel != "" {
		newRel = path.Join(newParentRel, newName)
	}

	dstExists := false
	if _, err := os.Lstat(filepath.Join(newParentFull, newName)); err == nil {
		dstExists = true
	}
	// RENAME_EXCHANGE atomically replaces both entries; treat as overwrite if dst exists.
	if flags&renameExchangeFlag != 0 {
		dstExists = true
	}

	if err := n.engine.CheckRename(oldRel, newRel, dstExists); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Rename(ctx, name, delegateParent, newName, flags)
}

func (n *guardedNode) Setattr(ctx context.Context, f fs.FileHandle, in *fuse.SetAttrIn, out *fuse.AttrOut) syscall.Errno {
	truncatesExisting := false
	if sz, ok := in.GetSize(); ok {
		if st, err := os.Lstat(n.fullPath()); err == nil {
			if sz == 0 && st.Size() > 0 {
				truncatesExisting = true
			}
		}
	}
	if err := n.engine.CheckSetattr(n.relPath(), truncatesExisting); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Setattr(ctx, f, in, out)
}

func (n *guardedNode) Setxattr(ctx context.Context, attr string, data []byte, flags uint32) syscall.Errno {
	if err := n.engine.CheckWrite(n.relPath()); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Setxattr(ctx, attr, data, flags)
}

func (n *guardedNode) Removexattr(ctx context.Context, attr string) syscall.Errno {
	if err := n.engine.CheckWrite(n.relPath()); err != nil {
		return errnoFromErr(err)
	}
	return n.LoopbackNode.Removexattr(ctx, attr)
}

func (n *guardedNode) Tmpfile(ctx context.Context, flags uint32, mode uint32, out *fuse.EntryOut) (*fs.Inode, fs.FileHandle, uint32, syscall.Errno) {
	if err := n.engine.CheckCreate(n.relPath(), false); err != nil {
		return nil, nil, 0, errnoFromErr(err)
	}
	return n.LoopbackNode.Tmpfile(ctx, flags, mode, out)
}

func (n *guardedNode) CopyFileRange(ctx context.Context, fhIn fs.FileHandle, offIn uint64, out *fs.Inode, fhOut fs.FileHandle, offOut uint64, len uint64, flags uint64) (uint32, syscall.Errno) {
	if err := n.engine.CheckRead(n.relPath()); err != nil {
		return 0, errnoFromErr(err)
	}
	outRel := out.Path(n.Root())
	if err := n.engine.CheckWrite(outRel); err != nil {
		return 0, errnoFromErr(err)
	}
	return n.LoopbackNode.CopyFileRange(ctx, fhIn, offIn, out, fhOut, offOut, len, flags)
}

func (n *guardedNode) filteredDirStream() (fs.DirStream, syscall.Errno) {
	dirRel := n.relPath()
	if err := n.engine.CheckReaddir(dirRel); err != nil {
		return nil, errnoFromErr(err)
	}
	fullDir := n.fullPath()
	rawEntries, err := os.ReadDir(fullDir)
	if err != nil {
		return nil, fs.ToErrno(err)
	}

	filtered := make([]fuse.DirEntry, 0, len(rawEntries))
	for _, de := range rawEntries {
		name := de.Name()
		childRel := n.childRelPath(name)
		if err := n.engine.CheckLookup(childRel); err != nil {
			// Hide entries matching hidefs globs or symlinks escaping root.
			continue
		}
		var st syscall.Stat_t
		if err := syscall.Lstat(filepath.Join(fullDir, name), &st); err != nil {
			continue
		}
		filtered = append(filtered, fuse.DirEntry{
			Name: name,
			Mode: uint32(st.Mode) & syscall.S_IFMT,
			Ino:  st.Ino,
		})
	}
	return fs.NewListDirStream(filtered), fs.OK
}

func (n *guardedNode) Readdir(ctx context.Context) (fs.DirStream, syscall.Errno) {
	return n.filteredDirStream()
}

func (n *guardedNode) OpendirHandle(ctx context.Context, flags uint32) (fs.FileHandle, uint32, syscall.Errno) {
	ds, errno := n.filteredDirStream()
	if errno != fs.OK {
		return nil, 0, errno
	}
	return ds, 0, fs.OK
}
