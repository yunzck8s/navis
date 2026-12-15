package sftp

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	transferChunkSize     = 64 * 1024
	progressEmitInterval  = 200 * time.Millisecond
	conflictWaitTimeout   = 10 * time.Minute
	maxConcurrentTransfer = 4
)

type conflictReply struct {
	decision string
	applyAll bool
}

type activeJob struct {
	job           TransferJob
	symlinkPolicy string
	cancel        context.CancelFunc
	pauseReq      bool
	cancelReq     bool
	doneCh        chan struct{}
}

type transferSub struct {
	hostID string
	send   func(types.WsServerFrame)
}

// TransferManager coordinates resumable SFTP uploads, downloads, tar archive
// transfers, and direct cross-host streaming persisted in SQLite ssh_transfer_jobs.
type TransferManager struct {
	pool     *Pool
	acquirer ConnAcquirer
	store    *store.Store
	sem      chan struct{}

	mu        sync.Mutex
	jobs      map[string]*activeJob
	conflicts map[string]chan conflictReply
	subs      map[string]*transferSub
	broadcast func(hostID string, frame types.WsServerFrame)
	closed    bool
	wg        sync.WaitGroup
}

// NewTransferManager creates a TransferManager and recovers any previously interrupted jobs as paused.
func NewTransferManager(pool *Pool, acquirer ConnAcquirer, st *store.Store) *TransferManager {
	if st != nil {
		_ = st.ResetRunningTransferJobsToPaused(context.Background())
	}
	return &TransferManager{
		pool:      pool,
		acquirer:  acquirer,
		store:     st,
		sem:       make(chan struct{}, maxConcurrentTransfer),
		jobs:      make(map[string]*activeJob),
		conflicts: make(map[string]chan conflictReply),
		subs:      make(map[string]*transferSub),
	}
}

// SetBroadcaster attaches a global WS frame broadcaster (e.g. stream.WSHub.BroadcastFrame).
func (m *TransferManager) SetBroadcaster(fn func(hostID string, frame types.WsServerFrame)) {
	m.mu.Lock()
	m.broadcast = fn
	m.mu.Unlock()
}

// Close cancels active transfer workers (marking them paused) and waits for exit.
func (m *TransferManager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	for _, aj := range m.jobs {
		if aj.cancel != nil {
			aj.pauseReq = true
			aj.cancel()
		}
	}
	m.mu.Unlock()
	m.wg.Wait()
}

// HandleSubscribe implements types.TransferFrameHandler for /ws/ssh sftp.transfer.sub.
func (m *TransferManager) HandleSubscribe(ctx context.Context, reqID, hostID string, send func(types.WsServerFrame)) error {
	subKey := reqID + ":" + randHex(4)
	m.mu.Lock()
	m.subs[subKey] = &transferSub{hostID: hostID, send: send}
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		delete(m.subs, subKey)
		m.mu.Unlock()
	}()

	<-ctx.Done()
	return nil
}

// HandleConflictDecision resolves a pending sftp.transfer.conflict prompt.
func (m *TransferManager) HandleConflictDecision(conflictID, decision string, applyAll bool) error {
	switch decision {
	case "overwrite", "skip", "rename", "cancel":
	default:
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("invalid conflict decision %q", decision))
	}
	m.mu.Lock()
	ch, ok := m.conflicts[conflictID]
	if ok {
		delete(m.conflicts, conflictID)
	}
	m.mu.Unlock()
	if !ok {
		return types.NewError(types.ErrCodeNotFound, "transfer conflict prompt not found or already resolved")
	}
	select {
	case ch <- conflictReply{decision: decision, applyAll: applyAll}:
	default:
	}
	return nil
}

// ListTransfers returns persisted and active transfer jobs filtered by hostId and status.
func (m *TransferManager) ListTransfers(ctx context.Context, hostID, statusFilter string) ([]TransferJob, error) {
	byID := make(map[string]TransferJob)
	if m.store != nil {
		recs, err := m.store.ListSSHTransferJobs(ctx, hostID, 200)
		if err != nil {
			return nil, err
		}
		for _, r := range recs {
			byID[r.ID] = storeToTransferJob(r)
		}
	}

	m.mu.Lock()
	for id, aj := range m.jobs {
		if hostID != "" && aj.job.HostID != hostID && aj.job.TargetHostID != hostID {
			continue
		}
		byID[id] = aj.job
	}
	m.mu.Unlock()

	out := make([]TransferJob, 0, len(byID))
	for _, j := range byID {
		if statusFilter != "" && j.Status != statusFilter {
			continue
		}
		out = append(out, j)
	}
	return out, nil
}

// StartUpload queues one transfer job per localPath and launches async resumable upload workers.
func (m *TransferManager) StartUpload(_ context.Context, req StartUploadRequest) ([]TransferJob, error) {
	if strings.TrimSpace(req.HostID) == "" || len(req.LocalPaths) == 0 || strings.TrimSpace(req.RemoteDir) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "hostId, localPaths, and remoteDir are required")
	}
	mode := normalizeTransferMode(req.Mode, "file")
	policy := normalizeConflictPolicy(req.ConflictPolicy)
	symPolicy := strings.ToLower(strings.TrimSpace(req.SymlinkPolicy))
	if symPolicy == "" {
		symPolicy = "reject"
	}

	now := time.Now().UTC().Format(time.RFC3339)
	created := make([]TransferJob, 0, len(req.LocalPaths))
	for _, lp := range req.LocalPaths {
		fi, err := os.Lstat(lp)
		if err != nil {
			return nil, types.WrapError(types.ErrCodeNotFound, "local source path not found: "+lp, err)
		}
		if fi.Mode()&os.ModeSymlink != 0 && symPolicy == "reject" {
			return nil, types.NewError(types.ErrCodeInvalid, "symlink rejected by symlinkPolicy=reject: "+lp)
		}
		jobMode := mode
		if fi.IsDir() {
			jobMode = "archive"
		}
		remoteTarget := path.Join(req.RemoteDir, filepath.Base(lp))
		job := TransferJob{
			ID:             "tx_" + randHex(8),
			HostID:         req.HostID,
			Direction:      "upload",
			Mode:           jobMode,
			LocalPath:      lp,
			RemotePath:     remoteTarget,
			Status:         "queued",
			BytesTotal:     fi.Size(),
			CurrentFile:    filepath.Base(lp),
			ConflictPolicy: policy,
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if err := m.enqueueJob(job, symPolicy); err != nil {
			return nil, err
		}
		created = append(created, job)
	}
	return created, nil
}

// StartDownload queues one transfer job per remotePath and launches async resumable download workers.
func (m *TransferManager) StartDownload(_ context.Context, req StartDownloadRequest) ([]TransferJob, error) {
	if strings.TrimSpace(req.HostID) == "" || len(req.RemotePaths) == 0 || strings.TrimSpace(req.LocalDir) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "hostId, remotePaths, and localDir are required")
	}
	mode := normalizeTransferMode(req.Mode, "file")
	policy := normalizeConflictPolicy(req.ConflictPolicy)

	now := time.Now().UTC().Format(time.RFC3339)
	created := make([]TransferJob, 0, len(req.RemotePaths))
	for _, rp := range req.RemotePaths {
		if err := validateRemotePath(rp, true); err != nil {
			return nil, err
		}
		localTarget := filepath.Join(req.LocalDir, path.Base(rp))
		job := TransferJob{
			ID:             "tx_" + randHex(8),
			HostID:         req.HostID,
			Direction:      "download",
			Mode:           mode,
			LocalPath:      localTarget,
			RemotePath:     rp,
			Status:         "queued",
			CurrentFile:    path.Base(rp),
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

// ControlTransfer pauses, resumes, retries, cancels, or removes a transfer job.
func (m *TransferManager) ControlTransfer(ctx context.Context, jobID, action string) (ControlTransferResult, error) {
	act := strings.ToLower(strings.TrimSpace(action))
	m.mu.Lock()
	aj, ok := m.jobs[jobID]
	if !ok && m.store != nil {
		if rec, err := m.store.GetSSHTransferJob(ctx, jobID); err == nil {
			aj = &activeJob{job: storeToTransferJob(rec), symlinkPolicy: "reject"}
			m.jobs[jobID] = aj
			ok = true
		}
	}
	if !ok {
		m.mu.Unlock()
		return ControlTransferResult{}, types.NewError(types.ErrCodeNotFound, "transfer job not found")
	}

	switch act {
	case "pause":
		aj.pauseReq = true
		if aj.cancel != nil {
			aj.cancel()
		}
		aj.job.Status = "paused"
		aj.job.SpeedBps = 0
		aj.job.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		snapshot := aj.job
		m.mu.Unlock()
		m.persistAndEmit(snapshot)
		return ControlTransferResult{OK: true, Job: &snapshot}, nil

	case "cancel":
		aj.cancelReq = true
		if aj.cancel != nil {
			aj.cancel()
		}
		aj.job.Status = "cancelled"
		aj.job.SpeedBps = 0
		aj.job.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		snapshot := aj.job
		m.mu.Unlock()
		m.persistAndEmit(snapshot)
		return ControlTransferResult{OK: true, Job: &snapshot}, nil

	case "resume", "retry":
		if aj.job.Status == "running" || aj.job.Status == "queued" {
			snapshot := aj.job
			m.mu.Unlock()
			return ControlTransferResult{OK: true, Job: &snapshot}, nil
		}
		aj.pauseReq = false
		aj.cancelReq = false
		aj.job.Status = "queued"
		aj.job.ErrorText = ""
		aj.job.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		snapshot := aj.job
		symPolicy := aj.symlinkPolicy
		m.mu.Unlock()
		m.launchJob(aj, symPolicy)
		return ControlTransferResult{OK: true, Job: &snapshot}, nil

	case "remove":
		aj.cancelReq = true
		if aj.cancel != nil {
			aj.cancel()
		}
		delete(m.jobs, jobID)
		m.mu.Unlock()
		if m.store != nil {
			_ = m.store.DeleteSSHTransferJob(ctx, jobID)
		}
		return ControlTransferResult{OK: true}, nil

	default:
		m.mu.Unlock()
		return ControlTransferResult{}, types.NewError(types.ErrCodeInvalid, fmt.Sprintf("unsupported transfer control action %q", action))
	}
}

func (m *TransferManager) enqueueJob(job TransferJob, symlinkPolicy string) error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return types.NewError(types.ErrCodeDaemonDisconnected, "transfer manager is closed")
	}
	aj := &activeJob{job: job, symlinkPolicy: symlinkPolicy}
	m.jobs[job.ID] = aj
	m.mu.Unlock()

	m.persistAndEmit(job)
	m.launchJob(aj, symlinkPolicy)
	return nil
}

func (m *TransferManager) launchJob(aj *activeJob, symlinkPolicy string) {
	runCtx, cancel := context.WithCancel(context.Background())
	doneCh := make(chan struct{})

	m.mu.Lock()
	aj.cancel = cancel
	aj.doneCh = doneCh
	snap := aj.job
	m.mu.Unlock()

	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer close(doneCh)
		defer cancel()

		select {
		case m.sem <- struct{}{}:
			defer func() { <-m.sem }()
		case <-runCtx.Done():
			m.finalizeInterrupted(aj)
			return
		}

		m.updateJob(snap.ID, func(j *TransferJob) {
			j.Status = "running"
			j.ErrorText = ""
		}, true)

		var err error
		switch {
		case snap.Direction == "upload" && snap.Mode == "archive":
			err = m.runArchiveUpload(runCtx, aj, symlinkPolicy)
		case snap.Direction == "upload":
			err = m.runFileUpload(runCtx, aj)
		case snap.Direction == "download" && snap.Mode == "archive":
			err = m.runArchiveDownload(runCtx, aj)
		case snap.Direction == "download":
			err = m.runFileDownload(runCtx, aj)
		case snap.Direction == "cross":
			err = m.runCrossTransfer(runCtx, aj)
		default:
			err = types.NewError(types.ErrCodeInvalid, "unsupported transfer direction: "+snap.Direction)
		}

		if err != nil {
			if m.finalizeInterrupted(aj) {
				return
			}
			m.updateJob(snap.ID, func(j *TransferJob) {
				j.Status = "failed"
				j.SpeedBps = 0
				j.ErrorText = err.Error()
			}, true)
			return
		}

		m.updateJob(snap.ID, func(j *TransferJob) {
			if j.Status != "cancelled" && j.Status != "paused" {
				j.Status = "completed"
				if j.BytesTotal > 0 && j.BytesDone < j.BytesTotal {
					j.BytesDone = j.BytesTotal
				}
				j.SpeedBps = 0
			}
		}, true)
	}()
}

func (m *TransferManager) jobSnapshot(aj *activeJob) TransferJob {
	m.mu.Lock()
	defer m.mu.Unlock()
	return aj.job
}

func (m *TransferManager) isCancelRequested(aj *activeJob) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return aj.cancelReq
}

func (m *TransferManager) finalizeInterrupted(aj *activeJob) bool {
	m.mu.Lock()
	paused := aj.pauseReq
	cancelled := aj.cancelReq
	jobID := aj.job.ID
	m.mu.Unlock()
	if cancelled {
		m.updateJob(jobID, func(j *TransferJob) {
			j.Status = "cancelled"
			j.SpeedBps = 0
		}, true)
		return true
	}
	if paused {
		m.updateJob(jobID, func(j *TransferJob) {
			j.Status = "paused"
			j.SpeedBps = 0
		}, true)
		return true
	}
	return false
}

func (m *TransferManager) updateJob(jobID string, mutate func(*TransferJob), emit bool) {
	m.mu.Lock()
	aj, ok := m.jobs[jobID]
	if !ok {
		m.mu.Unlock()
		return
	}
	mutate(&aj.job)
	aj.job.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	snapshot := aj.job
	m.mu.Unlock()

	if emit {
		m.persistAndEmit(snapshot)
	} else {
		m.persistJob(snapshot)
	}
}

func (m *TransferManager) persistAndEmit(j TransferJob) {
	m.persistJob(j)
	m.emitFrame(j.HostID, types.WsServerFrame{
		Op:          "sftp.transfer.progress",
		JobID:       j.ID,
		HostID:      j.HostID,
		Status:      j.Status,
		BytesDone:   j.BytesDone,
		BytesTotal:  j.BytesTotal,
		SpeedBps:    j.SpeedBps,
		CurrentFile: j.CurrentFile,
	})
}

func (m *TransferManager) persistJob(j TransferJob) {
	if m.store == nil {
		return
	}
	_ = m.store.UpsertSSHTransferJob(context.Background(), store.SSHTransferJob{
		ID:             j.ID,
		HostID:         j.HostID,
		TargetHostID:   j.TargetHostID,
		Direction:      j.Direction,
		Mode:           j.Mode,
		LocalPath:      j.LocalPath,
		RemotePath:     j.RemotePath,
		Status:         j.Status,
		BytesDone:      j.BytesDone,
		BytesTotal:     j.BytesTotal,
		ConflictPolicy: j.ConflictPolicy,
		ErrorText:      j.ErrorText,
	})
}

func (m *TransferManager) emitFrame(hostID string, frame types.WsServerFrame) {
	m.mu.Lock()
	bcast := m.broadcast
	subs := make([]*transferSub, 0, len(m.subs))
	for _, sub := range m.subs {
		if sub.hostID == "" || hostID == "" || sub.hostID == hostID {
			subs = append(subs, sub)
		}
	}
	m.mu.Unlock()

	if len(subs) > 0 {
		for _, sub := range subs {
			sub.send(frame)
		}
		return
	}
	if bcast != nil {
		bcast(hostID, frame)
	}
}

func normalizeTransferMode(mode, def string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "file", "archive", "cross":
		return strings.ToLower(strings.TrimSpace(mode))
	default:
		return def
	}
}

func normalizeConflictPolicy(policy string) string {
	switch strings.ToLower(strings.TrimSpace(policy)) {
	case "ask", "overwrite", "skip", "rename":
		return strings.ToLower(strings.TrimSpace(policy))
	default:
		return "ask"
	}
}

func storeToTransferJob(r store.SSHTransferJob) TransferJob {
	return TransferJob{
		ID:             r.ID,
		HostID:         r.HostID,
		TargetHostID:   r.TargetHostID,
		Direction:      r.Direction,
		Mode:           r.Mode,
		LocalPath:      r.LocalPath,
		RemotePath:     r.RemotePath,
		Status:         r.Status,
		BytesDone:      r.BytesDone,
		BytesTotal:     r.BytesTotal,
		ConflictPolicy: r.ConflictPolicy,
		ErrorText:      r.ErrorText,
		UpdatedAt:      r.UpdatedAt.UTC().Format(time.RFC3339),
	}
}
