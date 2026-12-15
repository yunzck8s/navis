package sftp

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"strings"
	"time"

	"github.com/pkg/sftp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// StartCrossTransfer streams files or directories directly from sourceHostId to targetHostId
// via paired SFTP channels (zero temporary files written to the local host).
func (m *TransferManager) StartCrossTransfer(ctx context.Context, req StartCrossTransferRequest) ([]TransferJob, error) {
	if strings.TrimSpace(req.SourceHostID) == "" || strings.TrimSpace(req.TargetHostID) == "" ||
		len(req.SourcePaths) == 0 || strings.TrimSpace(req.TargetDir) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "sourceHostId, targetHostId, sourcePaths, and targetDir are required")
	}
	if err := validateRemotePath(req.TargetDir, false); err != nil {
		return nil, err
	}
	policy := normalizeConflictPolicy(req.ConflictPolicy)

	now := time.Now().UTC().Format(time.RFC3339)
	created := make([]TransferJob, 0, len(req.SourcePaths))
	for _, sp := range req.SourcePaths {
		if err := validateRemotePath(sp, true); err != nil {
			return nil, err
		}
		dstPath := path.Join(req.TargetDir, path.Base(sp))
		job := TransferJob{
			ID:             "tx_" + randHex(8),
			HostID:         req.SourceHostID,
			TargetHostID:   req.TargetHostID,
			Direction:      "cross",
			Mode:           "cross",
			LocalPath:      sp,      // source remote path
			RemotePath:     dstPath, // destination remote path
			Status:         "queued",
			CurrentFile:    path.Base(sp),
			ConflictPolicy: policy,
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if err := m.enqueueJob(job, "reject"); err != nil {
			return nil, err
		}
		created = append(created, job)
	}
	return created, nil
}

func (m *TransferManager) runCrossTransfer(ctx context.Context, aj *activeJob) error {
	snap := m.jobSnapshot(aj)
	srcPC, err := m.pool.Acquire(ctx, snap.HostID)
	if err != nil {
		return err
	}
	var srcErr error
	defer func() { srcPC.Release(srcErr) }()

	dstPC, err := m.pool.Acquire(ctx, snap.TargetHostID)
	if err != nil {
		return err
	}
	var dstErr error
	defer func() { dstPC.Release(dstErr) }()

	src := srcPC.Client()
	dst := dstPC.Client()

	return m.crossCopyNode(ctx, aj, snap.ID, src, dst, snap.LocalPath, snap.RemotePath, &srcErr, &dstErr)
}

func (m *TransferManager) crossCopyNode(
	ctx context.Context,
	aj *activeJob,
	jobID string,
	src, dst *sftp.Client,
	srcPath, dstPath string,
	srcErr, dstErr *error,
) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	fi, err := src.Lstat(srcPath)
	if err != nil {
		*srcErr = err
		return classifySftpErr(err, srcPath)
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return types.NewError(types.ErrCodeInvalid, "symlink rejected during cross-host transfer: "+srcPath)
	}
	if fi.IsDir() {
		if err := dst.MkdirAll(dstPath); err != nil {
			*dstErr = err
			return classifySftpErr(err, dstPath)
		}
		children, err := src.ReadDir(srcPath)
		if err != nil {
			*srcErr = err
			return classifySftpErr(err, srcPath)
		}
		for _, ch := range children {
			if ch.Name() == "." || ch.Name() == ".." {
				continue
			}
			if err := m.crossCopyNode(ctx, aj, jobID, src, dst, path.Join(srcPath, ch.Name()), path.Join(dstPath, ch.Name()), srcErr, dstErr); err != nil {
				return err
			}
		}
		return nil
	}

	srcSize := fi.Size()
	m.updateJob(jobID, func(j *TransferJob) {
		j.BytesTotal = srcSize
		j.CurrentFile = path.Base(srcPath)
	}, false)

	dstDir := path.Dir(dstPath)
	if dstDir != "" && dstDir != "." {
		_ = dst.MkdirAll(dstDir)
	}

	var (
		hasExisting  bool
		existingPerm os.FileMode
	)
	if existing, eErr := dst.Stat(dstPath); eErr == nil {
		hasExisting = true
		existingPerm = existing.Mode() & 0o7777
		resolved, skip, cErr := m.resolveConflict(ctx, aj, dstPath, existing.Size(), srcSize, func(cand string) bool {
			_, e := dst.Stat(cand)
			return e == nil
		})
		if cErr != nil {
			return cErr
		}
		if skip {
			m.updateJob(jobID, func(j *TransferJob) { j.BytesDone = srcSize }, true)
			return nil
		}
		if resolved != dstPath {
			dstPath = resolved
			hasExisting = false
		}
	}

	sf, err := src.Open(srcPath)
	if err != nil {
		*srcErr = err
		return classifySftpErr(err, srcPath)
	}
	defer sf.Close()

	partPath := path.Join(path.Dir(dstPath), ".navis-part-"+jobID)
	df, err := dst.OpenFile(partPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		*dstErr = err
		return classifySftpErr(err, partPath)
	}

	buf := make([]byte, transferChunkSize)
	var (
		bytesDone int64
		lastEmit  = time.Now()
		lastBytes int64
	)

	for {
		if err := ctx.Err(); err != nil {
			_ = df.Close()
			if m.isCancelRequested(aj) {
				_ = dst.Remove(partPath)
			}
			return err
		}
		n, rErr := sf.Read(buf)
		if n > 0 {
			written, wErr := df.Write(buf[:n])
			if wErr != nil {
				_ = df.Close()
				*dstErr = wErr
				return classifySftpErr(wErr, partPath)
			}
			bytesDone += int64(written)
			now := time.Now()
			if dt := now.Sub(lastEmit); dt >= progressEmitInterval {
				bps := int64(float64(bytesDone-lastBytes) / dt.Seconds())
				lastEmit = now
				lastBytes = bytesDone
				m.updateJob(jobID, func(j *TransferJob) {
					j.BytesDone = bytesDone
					j.SpeedBps = bps
				}, true)
			}
		}
		if errors.Is(rErr, io.EOF) {
			break
		}
		if rErr != nil {
			_ = df.Close()
			*srcErr = rErr
			return classifySftpErr(rErr, srcPath)
		}
	}

	if err := df.Close(); err != nil {
		*dstErr = err
		return classifySftpErr(err, partPath)
	}
	if hasExisting {
		_ = dst.Chmod(partPath, existingPerm)
	} else {
		_ = dst.Chmod(partPath, fi.Mode()&0o7777)
	}
	if err := atomicRename(dst, partPath, dstPath); err != nil {
		*dstErr = err
		return classifySftpErr(err, dstPath)
	}

	m.updateJob(jobID, func(j *TransferJob) {
		j.RemotePath = dstPath
		j.BytesDone = bytesDone
	}, false)
	return nil
}
