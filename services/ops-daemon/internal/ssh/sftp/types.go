package sftp

import (
	"context"
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
)

const (
	// MaxInlineEditBytes enforces the strict 10 MiB inline editor cap (§3.5 / §4.4).
	MaxInlineEditBytes int64 = 10 * 1024 * 1024
)

// ConnAcquirer is the minimal interface SFTP requires from dialer.HostConnectionManager.
type ConnAcquirer interface {
	Acquire(ctx context.Context, hostID string) (*dialer.ManagedConn, func(), error)
}

// Entry matches SshSftpEntrySchema in packages/ipc-contract/src/sshSftpSchemas.ts
// while also providing modeString / mtimeMs / hidden aliases for convenience.
type Entry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Kind       string `json:"kind"` // file | dir | symlink | other
	Size       int64  `json:"size"`
	Mode       uint32 `json:"mode"`
	ModeText   string `json:"modeText"`
	ModeString string `json:"modeString"`
	UID        uint32 `json:"uid,omitempty"`
	GID        uint32 `json:"gid,omitempty"`
	Owner      string `json:"owner,omitempty"`
	Group      string `json:"group,omitempty"`
	ModifiedAt string `json:"modifiedAt"`
	MtimeMs    int64  `json:"mtimeMs"`
	LinkTarget string `json:"linkTarget,omitempty"`
	IsHidden   bool   `json:"isHidden"`
	Hidden     bool   `json:"hidden"`
}

// ListResult matches SshSftpListResultSchema.
type ListResult struct {
	Path     string  `json:"path"`
	RealPath string  `json:"realPath"`
	Entries  []Entry `json:"entries"`
	Elevated bool    `json:"elevated"`
}

// ChmodChownRequest matches SshSftpChmodChownRequestSchema.
type ChmodChownRequest struct {
	HostID    string  `json:"hostId"`
	Path      string  `json:"path"`
	Mode      *uint32 `json:"mode,omitempty"`
	Owner     string  `json:"owner,omitempty"`
	Group     string  `json:"group,omitempty"`
	Recursive bool    `json:"recursive"`
	UseSudo   bool    `json:"useSudo"`
}

// ReadFileRequest matches SshSftpReadFileRequestSchema.
type ReadFileRequest struct {
	HostID   string `json:"hostId"`
	Path     string `json:"path"`
	MaxBytes int64  `json:"maxBytes,omitempty"`
	Encoding string `json:"encoding,omitempty"` // utf-8 | gbk | base64
}

// ReadFileResult matches SshSftpReadFileResultSchema.
type ReadFileResult struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Encoding   string `json:"encoding"`
	LineEnding string `json:"lineEnding"` // lf | crlf | mixed | none
	SizeBytes  int64  `json:"sizeBytes"`
	Mode       uint32 `json:"mode,omitempty"`
	ModifiedAt string `json:"modifiedAt,omitempty"`
	IsBinary   bool   `json:"isBinary"`
}

// WriteFileRequest matches SshSftpWriteFileRequestSchema.
type WriteFileRequest struct {
	HostID             string `json:"hostId"`
	Path               string `json:"path"`
	Content            string `json:"content"`
	Encoding           string `json:"encoding,omitempty"` // utf-8 | gbk | base64
	PreserveMode       *bool  `json:"preserveMode,omitempty"`
	ExpectedModifiedAt string `json:"expectedModifiedAt,omitempty"`
}

// WriteFileResult matches SshSftpWriteFileResultSchema.
type WriteFileResult struct {
	OK         bool   `json:"ok"`
	Path       string `json:"path"`
	SizeBytes  int64  `json:"sizeBytes"`
	ModifiedAt string `json:"modifiedAt,omitempty"`
}

// ExtractRequest matches SshSftpExtractRequestSchema.
type ExtractRequest struct {
	HostID      string `json:"hostId"`
	ArchivePath string `json:"archivePath"`
	TargetDir   string `json:"targetDir,omitempty"`
}

// SetPrivilegeRequest matches SshSftpSetPrivilegeRequestSchema.
type SetPrivilegeRequest struct {
	HostID       string `json:"hostId"`
	Elevated     bool   `json:"elevated"`
	SudoPassword string `json:"sudoPassword,omitempty"`
}

// PrivilegeStatus matches SshSftpPrivilegeStatusSchema.
type PrivilegeStatus struct {
	HostID         string `json:"hostId"`
	Elevated       bool   `json:"elevated"`
	VerifiedUID    *int   `json:"verifiedUid,omitempty"`
	Generation     int64  `json:"generation"`
	SftpServerPath string `json:"sftpServerPath,omitempty"`
}

// TransferJob matches SshTransferJobSchema.
type TransferJob struct {
	ID             string `json:"id"`
	HostID         string `json:"hostId"`
	TargetHostID   string `json:"targetHostId,omitempty"`
	Direction      string `json:"direction"` // upload | download | cross
	Mode           string `json:"mode"`      // file | archive | cross
	LocalPath      string `json:"localPath"`
	RemotePath     string `json:"remotePath"`
	Status         string `json:"status"` // queued | running | paused | conflict | completed | failed | cancelled
	BytesDone      int64  `json:"bytesDone"`
	BytesTotal     int64  `json:"bytesTotal"`
	SpeedBps       int64  `json:"speedBps"`
	CurrentFile    string `json:"currentFile,omitempty"`
	ConflictPolicy string `json:"conflictPolicy"` // ask | overwrite | skip | rename
	ErrorText      string `json:"errorText,omitempty"`
	CreatedAt      string `json:"createdAt,omitempty"`
	UpdatedAt      string `json:"updatedAt"`
}

// StartUploadRequest matches SshSftpStartUploadRequestSchema.
type StartUploadRequest struct {
	HostID         string   `json:"hostId"`
	LocalPaths     []string `json:"localPaths"`
	RemoteDir      string   `json:"remoteDir"`
	Mode           string   `json:"mode,omitempty"`           // file | archive
	ConflictPolicy string   `json:"conflictPolicy,omitempty"` // ask | overwrite | skip | rename
	SymlinkPolicy  string   `json:"symlinkPolicy,omitempty"`  // reject | skip
}

// StartDownloadRequest matches SshSftpStartDownloadRequestSchema.
type StartDownloadRequest struct {
	HostID         string   `json:"hostId"`
	RemotePaths    []string `json:"remotePaths"`
	LocalDir       string   `json:"localDir"`
	Mode           string   `json:"mode,omitempty"`           // file | archive
	ConflictPolicy string   `json:"conflictPolicy,omitempty"` // ask | overwrite | skip | rename
}

// StartCrossTransferRequest matches SshSftpStartCrossTransferRequestSchema.
type StartCrossTransferRequest struct {
	SourceHostID   string   `json:"sourceHostId"`
	SourcePaths    []string `json:"sourcePaths"`
	TargetHostID   string   `json:"targetHostId"`
	TargetDir      string   `json:"targetDir"`
	ConflictPolicy string   `json:"conflictPolicy,omitempty"`
}

// ControlTransferResult matches SshSftpControlTransferResultSchema.
type ControlTransferResult struct {
	OK  bool         `json:"ok"`
	Job *TransferJob `json:"job,omitempty"`
}

// shellQuote wraps s in POSIX single quotes escaping internal single quotes safely.
func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
