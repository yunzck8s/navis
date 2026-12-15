package sftp

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// ReadFile reads a remote file enforcing the strict 10 MiB cap, encoding conversion, and EOL detection.
func (s *Service) ReadFile(ctx context.Context, req ReadFileRequest) (ReadFileResult, error) {
	if err := validateRemotePath(req.Path, false); err != nil {
		return ReadFileResult{}, err
	}
	maxBytes := req.MaxBytes
	if maxBytes <= 0 || maxBytes > MaxInlineEditBytes {
		maxBytes = MaxInlineEditBytes
	}
	encoding := strings.ToLower(strings.TrimSpace(req.Encoding))
	if encoding == "" {
		encoding = "utf-8"
	}

	pc, err := s.pool.Acquire(ctx, req.HostID)
	if err != nil {
		return ReadFileResult{}, err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	sc := pc.Client()
	fi, err := sc.Stat(req.Path)
	if err != nil {
		opErr = err
		return ReadFileResult{}, classifySftpErr(err, req.Path)
	}
	if fi.IsDir() {
		return ReadFileResult{}, types.NewError(types.ErrCodeInvalid, "cannot read a directory as a file")
	}
	if fi.Size() > maxBytes {
		return ReadFileResult{}, types.NewError(
			types.ErrCodeFileTooLarge,
			fmt.Sprintf("file size %d exceeds maximum %d bytes (10 MiB)", fi.Size(), maxBytes),
		)
	}

	f, err := sc.Open(req.Path)
	if err != nil {
		opErr = err
		return ReadFileResult{}, classifySftpErr(err, req.Path)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	_ = f.Close()
	if err != nil {
		opErr = err
		return ReadFileResult{}, classifySftpErr(err, req.Path)
	}
	if int64(len(raw)) > maxBytes {
		return ReadFileResult{}, types.NewError(
			types.ErrCodeFileTooLarge,
			fmt.Sprintf("file exceeds maximum %d bytes (10 MiB)", maxBytes),
		)
	}

	isBinary := detectBinary(raw)
	lineEnding := detectLineEnding(raw)
	content, outEnc, err := decodeTextContent(raw, encoding)
	if err != nil {
		return ReadFileResult{}, err
	}

	return ReadFileResult{
		Path:       req.Path,
		Content:    content,
		Encoding:   outEnc,
		LineEnding: lineEnding,
		SizeBytes:  int64(len(raw)),
		Mode:       uint32(fi.Mode().Perm()),
		ModifiedAt: fi.ModTime().UTC().Format(time.RFC3339),
		IsBinary:   isBinary,
	}, nil
}

// WriteFile writes content atomically via same-directory temp file, mode preservation,
// and posix-rename@openssh.com (with Rename fallback).
func (s *Service) WriteFile(ctx context.Context, req WriteFileRequest) (WriteFileResult, error) {
	if err := validateRemotePath(req.Path, true); err != nil {
		return WriteFileResult{}, err
	}
	encoding := strings.ToLower(strings.TrimSpace(req.Encoding))
	if encoding == "" {
		encoding = "utf-8"
	}
	payload, err := encodeTextContent(req.Content, encoding)
	if err != nil {
		return WriteFileResult{}, err
	}
	if int64(len(payload)) > MaxInlineEditBytes {
		return WriteFileResult{}, types.NewError(types.ErrCodeFileTooLarge, "write content exceeds 10 MiB inline limit")
	}

	preserveMode := true
	if req.PreserveMode != nil {
		preserveMode = *req.PreserveMode
	}

	pc, err := s.pool.Acquire(ctx, req.HostID)
	if err != nil {
		return WriteFileResult{}, err
	}
	var opErr error
	defer func() { pc.Release(opErr) }()

	sc := pc.Client()
	var (
		hasExisting  bool
		existingPerm os.FileMode
	)
	if existing, sErr := sc.Stat(req.Path); sErr == nil {
		if existing.IsDir() {
			return WriteFileResult{}, types.NewError(types.ErrCodeInvalid, "target path is a directory")
		}
		if req.ExpectedModifiedAt != "" && existing.ModTime().UTC().Format(time.RFC3339) != req.ExpectedModifiedAt {
			return WriteFileResult{}, types.NewError(types.ErrCodeInvalid, "remote file was modified concurrently; reload before saving")
		}
		hasExisting = true
		existingPerm = existing.Mode() & 0o7777
	}

	dir := path.Dir(req.Path)
	if dir != "" && dir != "." {
		_ = sc.MkdirAll(dir)
	}

	tmpPath := path.Join(dir, ".navis-part-"+randHex(8))
	f, err := sc.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		opErr = err
		return WriteFileResult{}, classifySftpErr(err, tmpPath)
	}
	if _, err := f.Write(payload); err != nil {
		_ = f.Close()
		_ = sc.Remove(tmpPath)
		opErr = err
		return WriteFileResult{}, classifySftpErr(err, tmpPath)
	}
	if err := f.Close(); err != nil {
		_ = sc.Remove(tmpPath)
		opErr = err
		return WriteFileResult{}, classifySftpErr(err, tmpPath)
	}

	if preserveMode && hasExisting {
		_ = sc.Chmod(tmpPath, existingPerm)
	}

	if err := atomicRename(sc, tmpPath, req.Path); err != nil {
		_ = sc.Remove(tmpPath)
		opErr = err
		return WriteFileResult{}, classifySftpErr(err, req.Path)
	}

	modAt := time.Now().UTC().Format(time.RFC3339)
	if fi, sErr := sc.Stat(req.Path); sErr == nil {
		modAt = fi.ModTime().UTC().Format(time.RFC3339)
	}

	return WriteFileResult{
		OK:         true,
		Path:       req.Path,
		SizeBytes:  int64(len(payload)),
		ModifiedAt: modAt,
	}, nil
}

// ExtractArchive extracts common archive formats (.zip, .tar, .tar.gz/.tgz, .tar.bz2, .tar.xz, .gz)
// into targetDir via safely quoted remote commands.
func (s *Service) ExtractArchive(ctx context.Context, req ExtractRequest) error {
	if err := validateRemotePath(req.ArchivePath, true); err != nil {
		return err
	}
	targetDir := strings.TrimSpace(req.TargetDir)
	if targetDir == "" {
		targetDir = path.Dir(req.ArchivePath)
	}
	if err := validateRemotePath(targetDir, false); err != nil {
		return err
	}

	low := strings.ToLower(req.ArchivePath)
	qArch := shellQuote(req.ArchivePath)
	qDir := shellQuote(targetDir)

	var cmd string
	switch {
	case strings.HasSuffix(low, ".tar.gz") || strings.HasSuffix(low, ".tgz"):
		cmd = fmt.Sprintf("mkdir -p -- %s && tar -xzf %s -C %s", qDir, qArch, qDir)
	case strings.HasSuffix(low, ".tar.bz2") || strings.HasSuffix(low, ".tbz2"):
		cmd = fmt.Sprintf("mkdir -p -- %s && tar -xjf %s -C %s", qDir, qArch, qDir)
	case strings.HasSuffix(low, ".tar.xz") || strings.HasSuffix(low, ".txz"):
		cmd = fmt.Sprintf("mkdir -p -- %s && tar -xJf %s -C %s", qDir, qArch, qDir)
	case strings.HasSuffix(low, ".tar"):
		cmd = fmt.Sprintf("mkdir -p -- %s && tar -xf %s -C %s", qDir, qArch, qDir)
	case strings.HasSuffix(low, ".zip"):
		cmd = fmt.Sprintf("mkdir -p -- %s && unzip -o -- %s -d %s", qDir, qArch, qDir)
	case strings.HasSuffix(low, ".gz"):
		outName := strings.TrimSuffix(path.Base(req.ArchivePath), ".gz")
		qOut := shellQuote(path.Join(targetDir, outName))
		cmd = fmt.Sprintf("mkdir -p -- %s && gzip -dc -- %s > %s", qDir, qArch, qOut)
	default:
		return types.NewError(types.ErrCodeInvalid, "unsupported archive format: "+path.Base(req.ArchivePath))
	}

	if s.acquirer == nil {
		return types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}
	mc, releaseSSH, err := s.acquirer.Acquire(ctx, req.HostID)
	if err != nil {
		return err
	}
	defer releaseSSH()

	if _, err := execSSHCommand(ctx, mc.Client, cmd, nil, 2*time.Minute); err != nil {
		return types.WrapError(types.ErrCodeInternal, "extract archive failed", err)
	}
	return nil
}

func detectBinary(b []byte) bool {
	limit := len(b)
	if limit > 8192 {
		limit = 8192
	}
	return bytes.IndexByte(b[:limit], 0) >= 0
}

func detectLineEnding(b []byte) string {
	hasCRLF := bytes.Contains(b, []byte("\r\n"))
	withoutCRLF := bytes.ReplaceAll(b, []byte("\r\n"), nil)
	hasLF := bytes.IndexByte(withoutCRLF, '\n') >= 0
	switch {
	case hasCRLF && hasLF:
		return "mixed"
	case hasCRLF:
		return "crlf"
	case hasLF:
		return "lf"
	default:
		return "none"
	}
}

func decodeTextContent(raw []byte, encoding string) (string, string, error) {
	switch encoding {
	case "base64":
		return base64.StdEncoding.EncodeToString(raw), "base64", nil
	case "gbk":
		decoded, _, err := transform.Bytes(simplifiedchinese.GBK.NewDecoder(), raw)
		if err != nil {
			return "", "", types.WrapError(types.ErrCodeInvalid, "failed to decode GBK text", err)
		}
		return string(decoded), "gbk", nil
	default:
		if utf8.Valid(raw) {
			return string(raw), "utf-8", nil
		}
		if decoded, _, err := transform.Bytes(simplifiedchinese.GBK.NewDecoder(), raw); err == nil && utf8.Valid(decoded) {
			return string(decoded), "gbk", nil
		}
		return string(raw), "utf-8", nil
	}
}

func encodeTextContent(content, encoding string) ([]byte, error) {
	switch encoding {
	case "base64":
		b, err := base64.StdEncoding.DecodeString(content)
		if err != nil {
			return nil, types.WrapError(types.ErrCodeInvalid, "invalid base64 content", err)
		}
		return b, nil
	case "gbk":
		encoded, _, err := transform.Bytes(simplifiedchinese.GBK.NewEncoder(), []byte(content))
		if err != nil {
			return nil, types.WrapError(types.ErrCodeInvalid, "failed to encode GBK text", err)
		}
		return encoded, nil
	default:
		return []byte(content), nil
	}
}
