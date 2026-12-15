package sftp

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const staleArchiveTempAge = 15 * time.Minute

var alreadyCompressedExts = map[string]bool{
	".zip": true, ".gz": true, ".tgz": true, ".zst": true, ".xz": true,
	".bz2": true, ".7z": true, ".rar": true, ".jpg": true, ".jpeg": true,
	".png": true, ".webp": true, ".gif": true, ".mp4": true, ".mkv": true,
	".mov": true, ".mp3": true, ".aac": true, ".pdf": true, ".woff2": true,
}

// ShouldSkipCompression reports whether a file extension is already compressed.
func ShouldSkipCompression(filePath string) bool {
	return alreadyCompressedExts[strings.ToLower(filepath.Ext(filePath))]
}

type localWalkEntry struct {
	absPath string
	relPath string
	info    os.FileInfo
}

// collectLocalArchiveEntries walks srcRoot while strictly enforcing symlinkPolicy ("reject"|"skip").
func collectLocalArchiveEntries(srcRoot, symlinkPolicy string) ([]localWalkEntry, int64, bool, error) {
	if symlinkPolicy == "" {
		symlinkPolicy = "reject"
	}
	var (
		entries        []localWalkEntry
		totalBytes     int64
		compressedByte int64
	)

	err := filepath.Walk(srcRoot, func(curr string, fi os.FileInfo, wErr error) error {
		if wErr != nil {
			return wErr
		}
		lfi, err := os.Lstat(curr)
		if err != nil {
			return err
		}
		if lfi.Mode()&os.ModeSymlink != 0 {
			if symlinkPolicy == "skip" {
				return nil
			}
			return types.NewError(types.ErrCodeInvalid, "symlink rejected by symlinkPolicy=reject: "+curr)
		}
		rel, err := filepath.Rel(filepath.Dir(srcRoot), curr)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		if relSlash == "." || strings.HasPrefix(relSlash, "..") {
			return types.NewError(types.ErrCodeInvalid, "invalid relative archive path: "+relSlash)
		}
		entries = append(entries, localWalkEntry{
			absPath: curr,
			relPath: relSlash,
			info:    lfi,
		})
		if lfi.Mode().IsRegular() {
			totalBytes += lfi.Size()
			if ShouldSkipCompression(curr) {
				compressedByte += lfi.Size()
			}
		}
		return nil
	})
	if err != nil {
		return nil, 0, false, err
	}
	useGzip := totalBytes > 0 && compressedByte*2 < totalBytes
	return entries, totalBytes, useGzip, nil
}

func (m *TransferManager) runArchiveUpload(ctx context.Context, aj *activeJob, symlinkPolicy string) error {
	snap := m.jobSnapshot(aj)
	entries, totalBytes, useGzip, err := collectLocalArchiveEntries(snap.LocalPath, symlinkPolicy)
	if err != nil {
		return err
	}
	m.updateJob(snap.ID, func(j *TransferJob) { j.BytesTotal = totalBytes }, true)

	pc, err := m.pool.Acquire(ctx, snap.HostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()
	sc := pc.Client()

	destParent := path.Dir(snap.RemotePath)
	if destParent != "" && destParent != "." {
		_ = sc.MkdirAll(destParent)
	}

	ext := ".tar"
	if useGzip {
		ext = ".tar.gz"
	}
	remoteArchive := path.Join(destParent, ".navis-transfer-"+snap.ID+ext)
	defer func() { _ = sc.Remove(remoteArchive) }()

	rf, err := sc.OpenFile(remoteArchive, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		opErr = err
		return classifySftpErr(err, remoteArchive)
	}

	var (
		outW io.Writer = rf
		gzW  *gzip.Writer
	)
	if useGzip {
		gzW = gzip.NewWriter(rf)
		outW = gzW
	}
	tw := tar.NewWriter(outW)

	var (
		bytesDone int64
		lastEmit  = time.Now()
		lastBytes int64
		buf       = make([]byte, transferChunkSize)
	)

	for _, ent := range entries {
		if err := ctx.Err(); err != nil {
			_ = tw.Close()
			if gzW != nil {
				_ = gzW.Close()
			}
			_ = rf.Close()
			return err
		}
		hdr, err := tar.FileInfoHeader(ent.info, "")
		if err != nil {
			_ = tw.Close()
			if gzW != nil {
				_ = gzW.Close()
			}
			_ = rf.Close()
			return err
		}
		hdr.Name = ent.relPath
		if ent.info.IsDir() && !strings.HasSuffix(hdr.Name, "/") {
			hdr.Name += "/"
		}
		if err := tw.WriteHeader(hdr); err != nil {
			opErr = err
			_ = tw.Close()
			if gzW != nil {
				_ = gzW.Close()
			}
			_ = rf.Close()
			return classifySftpErr(err, remoteArchive)
		}
		if !ent.info.Mode().IsRegular() {
			continue
		}

		f, err := os.Open(ent.absPath)
		if err != nil {
			_ = tw.Close()
			if gzW != nil {
				_ = gzW.Close()
			}
			_ = rf.Close()
			return err
		}
		for {
			if err := ctx.Err(); err != nil {
				_ = f.Close()
				_ = tw.Close()
				if gzW != nil {
					_ = gzW.Close()
				}
				_ = rf.Close()
				return err
			}
			n, rErr := f.Read(buf)
			if n > 0 {
				if _, wErr := tw.Write(buf[:n]); wErr != nil {
					_ = f.Close()
					opErr = wErr
					_ = tw.Close()
					if gzW != nil {
						_ = gzW.Close()
					}
					_ = rf.Close()
					return classifySftpErr(wErr, remoteArchive)
				}
				bytesDone += int64(n)
				now := time.Now()
				if dt := now.Sub(lastEmit); dt >= progressEmitInterval {
					bps := int64(float64(bytesDone-lastBytes) / dt.Seconds())
					lastEmit = now
					lastBytes = bytesDone
					m.updateJob(snap.ID, func(j *TransferJob) {
						j.BytesDone = bytesDone
						j.SpeedBps = bps
						j.CurrentFile = ent.relPath
					}, true)
				}
			}
			if errors.Is(rErr, io.EOF) {
				break
			}
			if rErr != nil {
				_ = f.Close()
				_ = tw.Close()
				if gzW != nil {
					_ = gzW.Close()
				}
				_ = rf.Close()
				return rErr
			}
		}
		_ = f.Close()
	}

	if err := tw.Close(); err != nil {
		if gzW != nil {
			_ = gzW.Close()
		}
		_ = rf.Close()
		return err
	}
	if gzW != nil {
		if err := gzW.Close(); err != nil {
			_ = rf.Close()
			return err
		}
	}
	if err := rf.Close(); err != nil {
		opErr = err
		return classifySftpErr(err, remoteArchive)
	}

	// Extract uploaded tar stream on the remote host if exec is available;
	// fallback cleanly to direct SFTP directory upload when exec is rejected.
	if m.acquirer != nil {
		mc, releaseSSH, err := m.acquirer.Acquire(ctx, snap.HostID)
		if err == nil {
			flag := "-xf"
			if useGzip {
				flag = "-xzf"
			}
			cmd := fmt.Sprintf("mkdir -p -- %s && tar %s %s -C %s", shellQuote(destParent), flag, shellQuote(remoteArchive), shellQuote(destParent))
			_, execErr := execSSHCommand(ctx, mc.Client, cmd, nil, 5*time.Minute)
			releaseSSH()
			if execErr == nil {
				m.updateJob(snap.ID, func(j *TransferJob) { j.BytesDone = totalBytes }, false)
				return nil
			}
		}
	}

	// Fallback: upload each walked directory/file directly via SFTP.
	for _, ent := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		destPath := path.Join(destParent, ent.relPath)
		if ent.info.IsDir() {
			if err := sc.MkdirAll(destPath); err != nil {
				opErr = err
				return classifySftpErr(err, destPath)
			}
			continue
		}
		if !ent.info.Mode().IsRegular() {
			continue
		}
		lf, err := os.Open(ent.absPath)
		if err != nil {
			return err
		}
		dstFile, err := sc.OpenFile(destPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
		if err != nil {
			_ = lf.Close()
			opErr = err
			return classifySftpErr(err, destPath)
		}
		_, cErr := io.CopyBuffer(dstFile, lf, buf)
		_ = lf.Close()
		closeErr := dstFile.Close()
		if cErr != nil {
			opErr = cErr
			return classifySftpErr(cErr, destPath)
		}
		if closeErr != nil {
			opErr = closeErr
			return classifySftpErr(closeErr, destPath)
		}
	}
	m.updateJob(snap.ID, func(j *TransferJob) { j.BytesDone = totalBytes }, false)
	return nil
}

func (m *TransferManager) runArchiveDownload(ctx context.Context, aj *activeJob) error {
	snap := m.jobSnapshot(aj)
	localDestRoot := filepath.Dir(snap.LocalPath)
	if err := os.MkdirAll(localDestRoot, 0o755); err != nil {
		return err
	}

	// Prefer pure-SFTP recursive download with symlink rejection so it works even without remote tar/exec.
	pc, err := m.pool.Acquire(ctx, snap.HostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()
	sc := pc.Client()

	var bytesDone int64
	buf := make([]byte, transferChunkSize)
	var walk func(remoteCurr, localCurr string) error
	walk = func(remoteCurr, localCurr string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		fi, err := sc.Lstat(remoteCurr)
		if err != nil {
			opErr = err
			return classifySftpErr(err, remoteCurr)
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return types.NewError(types.ErrCodeInvalid, "remote symlink rejected during archive download: "+remoteCurr)
		}
		if fi.IsDir() {
			if err := os.MkdirAll(localCurr, 0o755); err != nil {
				return err
			}
			children, err := sc.ReadDir(remoteCurr)
			if err != nil {
				opErr = err
				return classifySftpErr(err, remoteCurr)
			}
			for _, child := range children {
				if child.Name() == "." || child.Name() == ".." {
					continue
				}
				cleanChild := path.Clean(child.Name())
				if strings.Contains(cleanChild, "/") || strings.Contains(cleanChild, "..") {
					return types.NewError(types.ErrCodeInvalid, "unsafe remote entry name: "+child.Name())
				}
				if err := walk(path.Join(remoteCurr, child.Name()), filepath.Join(localCurr, child.Name())); err != nil {
					return err
				}
			}
			return nil
		}

		rf, err := sc.Open(remoteCurr)
		if err != nil {
			opErr = err
			return classifySftpErr(err, remoteCurr)
		}
		lf, err := os.OpenFile(localCurr, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
		if err != nil {
			_ = rf.Close()
			return err
		}
		n, cErr := io.CopyBuffer(lf, rf, buf)
		_ = rf.Close()
		closeErr := lf.Close()
		if cErr != nil {
			opErr = cErr
			return classifySftpErr(cErr, remoteCurr)
		}
		if closeErr != nil {
			return closeErr
		}
		bytesDone += n
		m.updateJob(snap.ID, func(j *TransferJob) {
			j.BytesDone = bytesDone
			j.BytesTotal = bytesDone
			j.CurrentFile = path.Base(remoteCurr)
		}, true)
		return nil
	}

	return walk(snap.RemotePath, snap.LocalPath)
}

// ExtractTarSafely extracts a tar stream into destDir while strictly rejecting
// path traversal (".."), absolute paths, and symlinks/hardlinks.
func ExtractTarSafely(r io.Reader, destDir string) error {
	cleanRoot, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return types.NewError(types.ErrCodeInvalid, "symlink/hardlink rejected during tar extraction: "+hdr.Name)
		}
		if strings.HasPrefix(hdr.Name, "/") || strings.HasPrefix(hdr.Name, `\`) {
			return types.NewError(types.ErrCodeInvalid, "absolute path rejected during tar extraction: "+hdr.Name)
		}
		target := filepath.Join(cleanRoot, filepath.FromSlash(hdr.Name))
		rel, err := filepath.Rel(cleanRoot, target)
		if err != nil || strings.HasPrefix(rel, "..") {
			return types.NewError(types.ErrCodeInvalid, "path traversal rejected during tar extraction: "+hdr.Name)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, os.FileMode(hdr.Mode)&0o777)
			if err != nil {
				return err
			}
			_, cErr := io.Copy(f, tr)
			closeErr := f.Close()
			if cErr != nil {
				return cErr
			}
			if closeErr != nil {
				return closeErr
			}
		}
	}
}

// CleanupStaleRemoteArchiveTemps deletes leftover .navis-transfer-* temp files older than 15m.
func (s *Service) CleanupStaleRemoteArchiveTemps(ctx context.Context, hostID, remoteDir string) (int, error) {
	pc, err := s.pool.Acquire(ctx, hostID)
	if err != nil {
		return 0, err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()
	sc := pc.Client()

	entries, err := sc.ReadDir(remoteDir)
	if err != nil {
		opErr = err
		return 0, classifySftpErr(err, remoteDir)
	}
	removed := 0
	now := time.Now()
	for _, fi := range entries {
		if strings.HasPrefix(fi.Name(), ".navis-transfer-") && now.Sub(fi.ModTime()) >= staleArchiveTempAge {
			if err := sc.Remove(path.Join(remoteDir, fi.Name())); err == nil {
				removed++
			}
		}
	}
	return removed, nil
}
