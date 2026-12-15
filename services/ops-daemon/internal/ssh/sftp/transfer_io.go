package sftp

import (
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

func (m *TransferManager) runFileUpload(ctx context.Context, aj *activeJob) error {
	snap := m.jobSnapshot(aj)
	lf, err := os.Open(snap.LocalPath)
	if err != nil {
		return types.WrapError(types.ErrCodeNotFound, "open local file", err)
	}
	defer lf.Close()

	lStat, err := lf.Stat()
	if err != nil {
		return err
	}
	localSize := lStat.Size()
	m.updateJob(snap.ID, func(j *TransferJob) { j.BytesTotal = localSize }, false)

	pc, err := m.pool.Acquire(ctx, snap.HostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()
	sc := pc.Client()

	targetPath := snap.RemotePath
	remoteDir := path.Dir(targetPath)
	if remoteDir != "" && remoteDir != "." {
		_ = sc.MkdirAll(remoteDir)
	}

	var (
		hasExisting  bool
		existingPerm os.FileMode
	)
	if existing, sErr := sc.Stat(targetPath); sErr == nil {
		hasExisting = true
		existingPerm = existing.Mode() & 0o7777
		resolvedPath, skip, cErr := m.resolveConflict(ctx, aj, targetPath, existing.Size(), localSize, func(cand string) bool {
			_, e := sc.Stat(cand)
			return e == nil
		})
		if cErr != nil {
			return cErr
		}
		if skip {
			m.updateJob(snap.ID, func(j *TransferJob) { j.BytesDone = localSize }, true)
			return nil
		}
		if resolvedPath != targetPath {
			targetPath = resolvedPath
			hasExisting = false
		}
	}

	partPath := path.Join(path.Dir(targetPath), ".navis-part-"+snap.ID)
	var resumeOffset int64
	if pStat, pErr := sc.Stat(partPath); pErr == nil {
		if pStat.Size() > localSize {
			return types.NewError(
				types.ErrCodeInvalid,
				fmt.Sprintf("cannot resume upload: remote partial file (%d bytes) exceeds local size (%d bytes)", pStat.Size(), localSize),
			)
		}
		resumeOffset = pStat.Size()
	}

	if resumeOffset > 0 {
		if _, err := lf.Seek(resumeOffset, io.SeekStart); err != nil {
			return err
		}
	}

	flags := os.O_WRONLY | os.O_CREATE
	if resumeOffset == 0 {
		flags |= os.O_TRUNC
	}
	rf, err := sc.OpenFile(partPath, flags)
	if err != nil {
		opErr = err
		return classifySftpErr(err, partPath)
	}
	if resumeOffset > 0 {
		if _, err := rf.Seek(resumeOffset, io.SeekStart); err != nil {
			_ = rf.Close()
			opErr = err
			return classifySftpErr(err, partPath)
		}
	}

	bytesDone := resumeOffset
	m.updateJob(snap.ID, func(j *TransferJob) { j.BytesDone = bytesDone }, true)

	buf := make([]byte, transferChunkSize)
	lastEmit := time.Now()
	lastBytes := bytesDone

	for {
		if err := ctx.Err(); err != nil {
			_ = rf.Close()
			if m.isCancelRequested(aj) {
				_ = sc.Remove(partPath)
			}
			return err
		}
		n, rErr := lf.Read(buf)
		if n > 0 {
			written, wErr := rf.Write(buf[:n])
			if wErr != nil {
				_ = rf.Close()
				opErr = wErr
				return classifySftpErr(wErr, partPath)
			}
			bytesDone += int64(written)
			now := time.Now()
			if dt := now.Sub(lastEmit); dt >= progressEmitInterval {
				bps := int64(float64(bytesDone-lastBytes) / dt.Seconds())
				lastEmit = now
				lastBytes = bytesDone
				m.updateJob(snap.ID, func(j *TransferJob) {
					j.BytesDone = bytesDone
					j.SpeedBps = bps
				}, true)
			}
		}
		if errors.Is(rErr, io.EOF) {
			break
		}
		if rErr != nil {
			_ = rf.Close()
			return rErr
		}
	}

	if err := rf.Close(); err != nil {
		opErr = err
		return classifySftpErr(err, partPath)
	}

	// Verify final remote partial file size equals localSize before atomic swap.
	vStat, err := sc.Stat(partPath)
	if err != nil {
		opErr = err
		return classifySftpErr(err, partPath)
	}
	if vStat.Size() != localSize {
		return types.NewError(
			types.ErrCodeInternal,
			fmt.Sprintf("uploaded size mismatch: remote=%d local=%d", vStat.Size(), localSize),
		)
	}

	if hasExisting {
		_ = sc.Chmod(partPath, existingPerm)
	}
	if err := atomicRename(sc, partPath, targetPath); err != nil {
		opErr = err
		return classifySftpErr(err, targetPath)
	}
	m.updateJob(snap.ID, func(j *TransferJob) {
		j.RemotePath = targetPath
		j.BytesDone = localSize
	}, false)
	return nil
}

func (m *TransferManager) runFileDownload(ctx context.Context, aj *activeJob) error {
	snap := m.jobSnapshot(aj)
	pc, err := m.pool.Acquire(ctx, snap.HostID)
	if err != nil {
		return err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()
	sc := pc.Client()

	rStat, err := sc.Stat(snap.RemotePath)
	if err != nil {
		opErr = err
		return classifySftpErr(err, snap.RemotePath)
	}
	if rStat.IsDir() {
		return m.runArchiveDownload(ctx, aj)
	}
	remoteSize := rStat.Size()
	m.updateJob(snap.ID, func(j *TransferJob) { j.BytesTotal = remoteSize }, false)

	localTarget := snap.LocalPath
	if err := os.MkdirAll(filepath.Dir(localTarget), 0o755); err != nil {
		return err
	}

	if existing, err := os.Stat(localTarget); err == nil {
		resolved, skip, cErr := m.resolveConflict(ctx, aj, localTarget, existing.Size(), remoteSize, func(cand string) bool {
			_, e := os.Stat(cand)
			return e == nil
		})
		if cErr != nil {
			return cErr
		}
		if skip {
			m.updateJob(snap.ID, func(j *TransferJob) { j.BytesDone = remoteSize }, true)
			return nil
		}
		localTarget = resolved
	}

	partPath := filepath.Join(filepath.Dir(localTarget), ".navis-part-"+snap.ID)
	var resumeOffset int64
	if pStat, pErr := os.Stat(partPath); pErr == nil {
		if pStat.Size() > remoteSize {
			return types.NewError(types.ErrCodeInvalid, "cannot resume download: local partial exceeds remote size")
		}
		resumeOffset = pStat.Size()
	}

	rf, err := sc.Open(snap.RemotePath)
	if err != nil {
		opErr = err
		return classifySftpErr(err, snap.RemotePath)
	}
	defer rf.Close()
	if resumeOffset > 0 {
		if _, err := rf.Seek(resumeOffset, io.SeekStart); err != nil {
			return err
		}
	}

	flags := os.O_WRONLY | os.O_CREATE
	if resumeOffset == 0 {
		flags |= os.O_TRUNC
	}
	lf, err := os.OpenFile(partPath, flags, 0o644)
	if err != nil {
		return err
	}
	if resumeOffset > 0 {
		if _, err := lf.Seek(resumeOffset, io.SeekStart); err != nil {
			_ = lf.Close()
			return err
		}
	}

	bytesDone := resumeOffset
	buf := make([]byte, transferChunkSize)
	lastEmit := time.Now()
	lastBytes := bytesDone

	for {
		if err := ctx.Err(); err != nil {
			_ = lf.Close()
			if m.isCancelRequested(aj) {
				_ = os.Remove(partPath)
			}
			return err
		}
		n, rErr := rf.Read(buf)
		if n > 0 {
			written, wErr := lf.Write(buf[:n])
			if wErr != nil {
				_ = lf.Close()
				return wErr
			}
			bytesDone += int64(written)
			now := time.Now()
			if dt := now.Sub(lastEmit); dt >= progressEmitInterval {
				bps := int64(float64(bytesDone-lastBytes) / dt.Seconds())
				lastEmit = now
				lastBytes = bytesDone
				m.updateJob(snap.ID, func(j *TransferJob) {
					j.BytesDone = bytesDone
					j.SpeedBps = bps
				}, true)
			}
		}
		if errors.Is(rErr, io.EOF) {
			break
		}
		if rErr != nil {
			_ = lf.Close()
			opErr = rErr
			return classifySftpErr(rErr, snap.RemotePath)
		}
	}

	if err := lf.Close(); err != nil {
		return err
	}
	if err := os.Rename(partPath, localTarget); err != nil {
		_ = os.Remove(localTarget)
		if err2 := os.Rename(partPath, localTarget); err2 != nil {
			return err2
		}
	}
	m.updateJob(snap.ID, func(j *TransferJob) {
		j.LocalPath = localTarget
		j.BytesDone = remoteSize
	}, false)
	return nil
}

func (m *TransferManager) resolveConflict(
	ctx context.Context,
	aj *activeJob,
	targetPath string,
	existingSize, incomingSize int64,
	existsFn func(string) bool,
) (string, bool, error) {
	snap := m.jobSnapshot(aj)
	policy := snap.ConflictPolicy

	if policy == "ask" {
		conflictID := "cf_" + randHex(8)
		ch := make(chan conflictReply, 1)
		m.mu.Lock()
		m.conflicts[conflictID] = ch
		m.mu.Unlock()
		defer func() {
			m.mu.Lock()
			delete(m.conflicts, conflictID)
			m.mu.Unlock()
		}()

		m.updateJob(snap.ID, func(j *TransferJob) { j.Status = "conflict" }, true)
		m.emitFrame(snap.HostID, types.WsServerFrame{
			Op:           "sftp.transfer.conflict",
			ConflictID:   conflictID,
			JobID:        snap.ID,
			Path:         targetPath,
			ExistingSize: existingSize,
			IncomingSize: incomingSize,
		})

		timer := time.NewTimer(conflictWaitTimeout)
		defer timer.Stop()

		select {
		case reply := <-ch:
			policy = reply.decision
			if reply.applyAll && (policy == "overwrite" || policy == "skip" || policy == "rename") {
				m.updateJob(snap.ID, func(j *TransferJob) { j.ConflictPolicy = policy }, false)
			}
			m.updateJob(snap.ID, func(j *TransferJob) { j.Status = "running" }, true)
		case <-timer.C:
			return "", false, types.NewError(types.ErrCodeTimeout, "transfer conflict resolution timed out")
		case <-ctx.Done():
			return "", false, ctx.Err()
		}
	}

	switch policy {
	case "overwrite":
		return targetPath, false, nil
	case "skip":
		return targetPath, true, nil
	case "rename":
		return uniqueConflictPath(targetPath, existsFn), false, nil
	case "cancel":
		m.mu.Lock()
		aj.cancelReq = true
		m.mu.Unlock()
		return "", false, context.Canceled
	default:
		return targetPath, false, nil
	}
}

func uniqueConflictPath(p string, exists func(string) bool) string {
	ext := path.Ext(p)
	base := strings.TrimSuffix(p, ext)
	for i := 1; i < 1000; i++ {
		cand := fmt.Sprintf("%s (%d)%s", base, i, ext)
		if !exists(cand) {
			return cand
		}
	}
	return fmt.Sprintf("%s-%s%s", base, randHex(4), ext)
}
