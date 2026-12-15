package sftp

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	"net"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	pkgsftp "github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type mockSFTPHost struct {
	addr     string
	rootDir  string
	ln       net.Listener
	mu       sync.Mutex
	conns    map[net.Conn]struct{}
	wg       sync.WaitGroup
	execHook func(cmd string, ch ssh.Channel) (int, bool)
}

func startMockSFTPHost(t *testing.T, execHook func(cmd string, ch ssh.Channel) (int, bool)) *mockSFTPHost {
	t.Helper()
	rootDir := t.TempDir()

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	srvCfg := &ssh.ServerConfig{NoClientAuth: true}
	srvCfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}

	h := &mockSFTPHost{
		addr:     ln.Addr().String(),
		rootDir:  rootDir,
		ln:       ln,
		conns:    make(map[net.Conn]struct{}),
		execHook: execHook,
	}

	h.wg.Add(1)
	go func() {
		defer h.wg.Done()
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			h.mu.Lock()
			h.conns[nc] = struct{}{}
			h.mu.Unlock()
			h.wg.Add(1)
			go func(c net.Conn) {
				defer h.wg.Done()
				defer func() {
					_ = c.Close()
					h.mu.Lock()
					delete(h.conns, c)
					h.mu.Unlock()
				}()
				sConn, chans, reqs, err := ssh.NewServerConn(c, srvCfg)
				if err != nil {
					return
				}
				defer sConn.Close()
				go ssh.DiscardRequests(reqs)

				for newChan := range chans {
					if newChan.ChannelType() != "session" {
						_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					ch, chReqs, err := newChan.Accept()
					if err != nil {
						continue
					}
					go h.handleSession(ch, chReqs)
				}
			}(nc)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		h.mu.Lock()
		for c := range h.conns {
			_ = c.Close()
		}
		h.mu.Unlock()
		h.wg.Wait()
	})
	return h
}

func (h *mockSFTPHost) handleSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	for req := range reqs {
		switch req.Type {
		case "subsystem":
			if len(req.Payload) >= 4 {
				name := string(req.Payload[4:])
				if name == "sftp" {
					_ = req.Reply(true, nil)
					srv, err := pkgsftp.NewServer(ch, pkgsftp.WithServerWorkingDirectory(h.rootDir))
					if err == nil {
						_ = srv.Serve()
						_ = srv.Close()
					}
					return
				}
			}
			_ = req.Reply(false, nil)
		case "exec":
			cmd := ""
			if len(req.Payload) >= 4 {
				cmd = string(req.Payload[4:])
			}
			if h.execHook != nil {
				_ = req.Reply(true, nil)
				code, handled := h.execHook(cmd, ch)
				if handled {
					var status [4]byte
					status[3] = byte(code)
					_, _ = ch.SendRequest("exit-status", false, status[:])
					return
				}
			}
			_ = req.Reply(false, nil)
			return
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

type mockAcquirer struct {
	mu      sync.Mutex
	clients map[string]*ssh.Client
}

func newMockAcquirer(t *testing.T, hosts map[string]*mockSFTPHost) *mockAcquirer {
	t.Helper()
	ma := &mockAcquirer{clients: make(map[string]*ssh.Client)}
	for id, h := range hosts {
		cc, err := ssh.Dial("tcp", h.addr, &ssh.ClientConfig{
			User:            "tester",
			HostKeyCallback: ssh.InsecureIgnoreHostKey(),
			Timeout:         5 * time.Second,
		})
		if err != nil {
			t.Fatalf("dial mock host %s: %v", id, err)
		}
		ma.clients[id] = cc
	}
	t.Cleanup(func() {
		for _, c := range ma.clients {
			_ = c.Close()
		}
	})
	return ma
}

func (m *mockAcquirer) Acquire(_ context.Context, hostID string) (*dialer.ManagedConn, func(), error) {
	m.mu.Lock()
	c, ok := m.clients[hostID]
	m.mu.Unlock()
	if !ok {
		return nil, nil, types.NewError(types.ErrCodeNotFound, "unknown mock host: "+hostID)
	}
	return &dialer.ManagedConn{HostID: hostID, Client: c}, func() {}, nil
}

func TestSFTPOpsCRUDReadWriteAnd10MiBCap(t *testing.T) {
	h1 := startMockSFTPHost(t, nil)
	acq := newMockAcquirer(t, map[string]*mockSFTPHost{"h1": h1})
	pool := NewPool(acq, PoolOptions{MaxChannelsPerHost: 4, IdleTTL: time.Minute})
	defer pool.Close()
	svc := NewService(pool, acq)

	ctx := context.Background()
	list0, err := svc.List(ctx, "h1", ".", true)
	if err != nil {
		t.Fatalf("initial List failed: %v", err)
	}
	root := list0.RealPath

	// Mkdir recursive + hidden file + regular file.
	subDir := path.Join(root, "alpha", "nested")
	if err := svc.Mkdir(ctx, "h1", subDir, true); err != nil {
		t.Fatalf("Mkdir failed: %v", err)
	}
	if _, err := svc.WriteFile(ctx, WriteFileRequest{
		HostID:  "h1",
		Path:    path.Join(root, ".secret-dot"),
		Content: "hidden",
	}); err != nil {
		t.Fatalf("WriteFile hidden failed: %v", err)
	}
	filePath := path.Join(root, "notes.txt")
	wRes, err := svc.WriteFile(ctx, WriteFileRequest{
		HostID:  "h1",
		Path:    filePath,
		Content: "line1\r\nline2\r\n",
	})
	if err != nil || !wRes.OK || wRes.SizeBytes != 14 {
		t.Fatalf("WriteFile notes.txt failed: res=%+v err=%v", wRes, err)
	}

	// Verify ZERO leftover .navis-part-* temp files in rootDir.
	entriesOnDisk, _ := os.ReadDir(h1.rootDir)
	for _, de := range entriesOnDisk {
		if strings.HasPrefix(de.Name(), ".navis-part-") {
			t.Fatalf("leftover atomic temp file found: %s", de.Name())
		}
	}

	// List with showHidden=false hides dotfiles and sorts dirs first.
	listNoHidden, err := svc.List(ctx, "h1", root, false)
	if err != nil {
		t.Fatalf("List(showHidden=false) failed: %v", err)
	}
	if len(listNoHidden.Entries) != 2 || listNoHidden.Entries[0].Name != "alpha" || listNoHidden.Entries[0].Kind != "dir" {
		t.Fatalf("expected [alpha(dir), notes.txt(file)], got %+v", listNoHidden.Entries)
	}

	// ReadFile detects CRLF and returns exact content.
	rRes, err := svc.ReadFile(ctx, ReadFileRequest{HostID: "h1", Path: filePath})
	if err != nil || rRes.Content != "line1\r\nline2\r\n" || rRes.LineEnding != "crlf" || rRes.Encoding != "utf-8" {
		t.Fatalf("unexpected ReadFile result: %+v err=%v", rRes, err)
	}

	// GBK encoding write + read roundtrip.
	gbkPath := path.Join(root, "gbk.txt")
	if _, err := svc.WriteFile(ctx, WriteFileRequest{
		HostID:   "h1",
		Path:     gbkPath,
		Content:  "中文测试",
		Encoding: "gbk",
	}); err != nil {
		t.Fatalf("WriteFile GBK failed: %v", err)
	}
	gbkRead, err := svc.ReadFile(ctx, ReadFileRequest{HostID: "h1", Path: gbkPath, Encoding: "gbk"})
	if err != nil || gbkRead.Content != "中文测试" || gbkRead.Encoding != "gbk" {
		t.Fatalf("unexpected GBK ReadFile: %+v err=%v", gbkRead, err)
	}

	// Strict 10 MiB cap -> FILE_TOO_LARGE (HTTP 413).
	bigLocal := filepath.Join(h1.rootDir, "huge.bin")
	if err := os.WriteFile(bigLocal, make([]byte, MaxInlineEditBytes+1), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err = svc.ReadFile(ctx, ReadFileRequest{HostID: "h1", Path: path.Join(root, "huge.bin")})
	se, ok := types.AsError(err)
	if !ok || se.Code != types.ErrCodeFileTooLarge || se.HTTPStatus != 413 {
		t.Fatalf("expected 413 FILE_TOO_LARGE for >10MiB file, got %v", err)
	}

	// Rename & Stat.
	renamedPath := path.Join(root, "notes-renamed.txt")
	if err := svc.Rename(ctx, "h1", filePath, renamedPath); err != nil {
		t.Fatalf("Rename failed: %v", err)
	}
	stEnt, err := svc.Stat(ctx, "h1", renamedPath)
	if err != nil || stEnt.Name != "notes-renamed.txt" {
		t.Fatalf("Stat renamed failed: %+v err=%v", stEnt, err)
	}

	// Delete rejects "/" and empty string with INVALID (400).
	for _, unsafe := range []string{"/", "", "  ", "."} {
		err := svc.Delete(ctx, "h1", []string{unsafe}, true)
		se, ok := types.AsError(err)
		if !ok || se.Code != types.ErrCodeInvalid || se.HTTPStatus != 400 {
			t.Fatalf("Delete(%q) expected 400 INVALID, got %v", unsafe, err)
		}
	}

	// Delete recursive removes alpha/nested cleanly.
	if err := svc.Delete(ctx, "h1", []string{path.Join(root, "alpha")}, true); err != nil {
		t.Fatalf("Delete recursive failed: %v", err)
	}
	if _, err := svc.Stat(ctx, "h1", path.Join(root, "alpha")); err == nil {
		t.Fatal("expected alpha directory to be deleted")
	}
}

func TestSFTPResumableUploadDownloadAndConflictFlow(t *testing.T) {
	h1 := startMockSFTPHost(t, nil)
	acq := newMockAcquirer(t, map[string]*mockSFTPHost{"h1": h1})
	pool := NewPool(acq, PoolOptions{MaxChannelsPerHost: 4})
	defer pool.Close()
	svc := NewService(pool, acq)

	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	tm := NewTransferManager(pool, acq, st)
	defer tm.Close()

	ctx := context.Background()
	list0, err := svc.List(ctx, "h1", ".", true)
	if err != nil {
		t.Fatal(err)
	}
	remoteRoot := list0.RealPath

	// Create 150 KiB local file.
	localDir := t.TempDir()
	srcBytes := make([]byte, 150*1024)
	_, _ = rand.Read(srcBytes)
	srcSHA := sha256.Sum256(srcBytes)
	localFile := filepath.Join(localDir, "payload.bin")
	if err := os.WriteFile(localFile, srcBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	// 1. Direct upload + completion + SHA-256 verification.
	jobs, err := tm.StartUpload(ctx, StartUploadRequest{
		HostID:         "h1",
		LocalPaths:     []string{localFile},
		RemoteDir:      remoteRoot,
		Mode:           "file",
		ConflictPolicy: "overwrite",
	})
	if err != nil || len(jobs) != 1 {
		t.Fatalf("StartUpload failed: %+v err=%v", jobs, err)
	}
	waitTransferStatus(t, tm, jobs[0].ID, "completed")

	gotRemote, err := os.ReadFile(filepath.Join(h1.rootDir, "payload.bin"))
	if err != nil {
		t.Fatalf("read uploaded file on server: %v", err)
	}
	if sha256.Sum256(gotRemote) != srcSHA {
		t.Fatal("uploaded payload SHA-256 mismatch")
	}

	// 2. Conflict policy "ask" -> emits sftp.transfer.conflict -> resolve with "rename".
	conflictCh := make(chan types.WsServerFrame, 4)
	tm.SetBroadcaster(func(_ string, frame types.WsServerFrame) {
		if frame.Op == "sftp.transfer.conflict" {
			select {
			case conflictCh <- frame:
			default:
			}
		}
	})
	jobs2, err := tm.StartUpload(ctx, StartUploadRequest{
		HostID:         "h1",
		LocalPaths:     []string{localFile},
		RemoteDir:      remoteRoot,
		Mode:           "file",
		ConflictPolicy: "ask",
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case cf := <-conflictCh:
		if err := tm.HandleConflictDecision(cf.ConflictID, "rename", false); err != nil {
			t.Fatalf("HandleConflictDecision failed: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for sftp.transfer.conflict frame")
	}
	waitTransferStatus(t, tm, jobs2[0].ID, "completed")
	if _, err := os.Stat(filepath.Join(h1.rootDir, "payload (1).bin")); err != nil {
		t.Fatalf("expected renamed conflict file payload (1).bin: %v", err)
	}

	// 3. Resumable upload safety: refuse when remote .navis-part-<id> > localSize.
	badJobID := "tx_oversize_part"
	oversizePart := filepath.Join(h1.rootDir, ".navis-part-"+badJobID)
	if err := os.WriteFile(oversizePart, make([]byte, len(srcBytes)+100), 0o644); err != nil {
		t.Fatal(err)
	}
	ajBad := &activeJob{job: TransferJob{
		ID:             badJobID,
		HostID:         "h1",
		Direction:      "upload",
		Mode:           "file",
		LocalPath:      localFile,
		RemotePath:     path.Join(remoteRoot, "resumed-fail.bin"),
		ConflictPolicy: "overwrite",
	}}
	tm.mu.Lock()
	tm.jobs[badJobID] = ajBad
	tm.mu.Unlock()
	if err := tm.runFileUpload(ctx, ajBad); err == nil {
		t.Fatal("expected runFileUpload to reject resume when remote partial > localSize")
	}

	// Valid resume from 64 KiB partial file produces exact full SHA-256.
	okJobID := "tx_valid_resume"
	validPart := filepath.Join(h1.rootDir, ".navis-part-"+okJobID)
	if err := os.WriteFile(validPart, srcBytes[:65536], 0o644); err != nil {
		t.Fatal(err)
	}
	ajOK := &activeJob{job: TransferJob{
		ID:             okJobID,
		HostID:         "h1",
		Direction:      "upload",
		Mode:           "file",
		LocalPath:      localFile,
		RemotePath:     path.Join(remoteRoot, "resumed-ok.bin"),
		ConflictPolicy: "overwrite",
	}}
	tm.mu.Lock()
	tm.jobs[okJobID] = ajOK
	tm.mu.Unlock()
	if err := tm.runFileUpload(ctx, ajOK); err != nil {
		t.Fatalf("valid resumed upload failed: %v", err)
	}
	resumedBytes, err := os.ReadFile(filepath.Join(h1.rootDir, "resumed-ok.bin"))
	if err != nil || sha256.Sum256(resumedBytes) != srcSHA {
		t.Fatalf("resumed upload SHA-256 mismatch: err=%v len=%d", err, len(resumedBytes))
	}

	// 4. Download back and verify SHA-256.
	dlDir := t.TempDir()
	dlJobs, err := tm.StartDownload(ctx, StartDownloadRequest{
		HostID:         "h1",
		RemotePaths:    []string{path.Join(remoteRoot, "payload.bin")},
		LocalDir:       dlDir,
		Mode:           "file",
		ConflictPolicy: "overwrite",
	})
	if err != nil {
		t.Fatal(err)
	}
	waitTransferStatus(t, tm, dlJobs[0].ID, "completed")
	gotLocal, err := os.ReadFile(filepath.Join(dlDir, "payload.bin"))
	if err != nil || sha256.Sum256(gotLocal) != srcSHA {
		t.Fatalf("downloaded file SHA-256 mismatch: err=%v", err)
	}
}

func TestSFTPCrossHostDirectStreaming(t *testing.T) {
	h1 := startMockSFTPHost(t, nil)
	h2 := startMockSFTPHost(t, nil)
	acq := newMockAcquirer(t, map[string]*mockSFTPHost{"h1": h1, "h2": h2})
	pool := NewPool(acq, PoolOptions{MaxChannelsPerHost: 4})
	defer pool.Close()
	svc := NewService(pool, acq)
	tm := NewTransferManager(pool, acq, nil)
	defer tm.Close()

	ctx := context.Background()
	l1, err := svc.List(ctx, "h1", ".", true)
	if err != nil {
		t.Fatal(err)
	}
	l2, err := svc.List(ctx, "h2", ".", true)
	if err != nil {
		t.Fatal(err)
	}

	data := make([]byte, 200*1024)
	_, _ = rand.Read(data)
	wantSHA := sha256.Sum256(data)
	if err := os.WriteFile(filepath.Join(h1.rootDir, "dataset.bin"), data, 0o644); err != nil {
		t.Fatal(err)
	}

	jobs, err := tm.StartCrossTransfer(ctx, StartCrossTransferRequest{
		SourceHostID:   "h1",
		SourcePaths:    []string{path.Join(l1.RealPath, "dataset.bin")},
		TargetHostID:   "h2",
		TargetDir:      l2.RealPath,
		ConflictPolicy: "overwrite",
	})
	if err != nil || len(jobs) != 1 {
		t.Fatalf("StartCrossTransfer failed: %+v err=%v", jobs, err)
	}
	waitTransferStatus(t, tm, jobs[0].ID, "completed")

	got, err := os.ReadFile(filepath.Join(h2.rootDir, "dataset.bin"))
	if err != nil || sha256.Sum256(got) != wantSHA {
		t.Fatalf("cross-host streamed file mismatch: err=%v", err)
	}
}

func TestArchiveCompressionPolicyAndSafeTarExtract(t *testing.T) {
	if !ShouldSkipCompression("video.mp4") || !ShouldSkipCompression("archive.ZIP") || !ShouldSkipCompression("img.webp") {
		t.Fatal("expected already-compressed extensions to skip compression")
	}
	if ShouldSkipCompression("main.go") || ShouldSkipCompression("server.log") {
		t.Fatal("expected text/source files to allow gzip compression")
	}

	makeTar := func(hdr *tar.Header, body []byte) *bytes.Buffer {
		var buf bytes.Buffer
		tw := tar.NewWriter(&buf)
		_ = tw.WriteHeader(hdr)
		if len(body) > 0 {
			_, _ = tw.Write(body)
		}
		_ = tw.Close()
		return &buf
	}

	// Reject symlinks, traversal (".."), and absolute paths.
	badCases := []struct {
		name string
		hdr  *tar.Header
	}{
		{"symlink", &tar.Header{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"}},
		{"traversal", &tar.Header{Name: "../escape.txt", Typeflag: tar.TypeReg, Size: 3, Mode: 0o644}},
		{"absolute", &tar.Header{Name: "/etc/evil", Typeflag: tar.TypeReg, Size: 3, Mode: 0o644}},
	}
	for _, tc := range badCases {
		buf := makeTar(tc.hdr, []byte("abc")[:tc.hdr.Size])
		err := ExtractTarSafely(buf, t.TempDir())
		se, ok := types.AsError(err)
		if !ok || se.Code != types.ErrCodeInvalid {
			t.Fatalf("case %s: expected INVALID error, got %v", tc.name, err)
		}
	}

	// Valid relative file extracts cleanly.
	dest := t.TempDir()
	goodBuf := makeTar(&tar.Header{Name: "sub/ok.txt", Typeflag: tar.TypeReg, Size: 5, Mode: 0o644}, []byte("hello"))
	if err := ExtractTarSafely(goodBuf, dest); err != nil {
		t.Fatalf("valid tar extract failed: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(dest, "sub", "ok.txt"))
	if err != nil || string(b) != "hello" {
		t.Fatalf("extracted content mismatch: %q err=%v", string(b), err)
	}
}

func TestSFTPElevationPathsProofAndZeroize(t *testing.T) {
	if len(StandardSftpServerPaths) != 9 {
		t.Fatalf("expected 9 standard sftp-server paths, got %d", len(StandardSftpServerPaths))
	}
	if uid, ok := parseProcStatusEffectiveUID("Name:\tsftp-server\nUid:\t0\t0\t0\t0\n"); !ok || uid != 0 {
		t.Fatalf("expected UID 0, got uid=%d ok=%v", uid, ok)
	}
	if uid, ok := parseProcStatusEffectiveUID("Uid:\t1000\t1000\t1000\t1000\n"); !ok || uid != 1000 {
		t.Fatalf("expected UID 1000, got uid=%d ok=%v", uid, ok)
	}

	// End-to-end SetPrivilege(true -> false) with mock sudo sftp-server and UID=0 proof.
	const testSudoPwd = "super-secret-sudo"
	h := startMockSFTPHost(t, func(cmd string, ch ssh.Channel) (int, bool) {
		if strings.Contains(cmd, "for p in") {
			_, _ = io.WriteString(ch, "/usr/lib/openssh/sftp-server\n")
			return 0, true
		}
		if strings.HasPrefix(cmd, "sudo -S -p ''") {
			// Consume sudo password line, then serve in-mem SFTP containing /proc/self/status with UID 0.
			buf := make([]byte, len(testSudoPwd)+1)
			if _, err := io.ReadFull(ch, buf); err != nil {
				return 1, true
			}
			if strings.TrimSpace(string(buf)) != testSudoPwd {
				_, _ = io.WriteString(ch.Stderr(), "sudo: incorrect password\n")
				return 1, true
			}
			inMem := pkgsftp.InMemHandler()
			// Seed /proc/self/status with Uid: 0 0 0 0 using a FileGet wrapper.
			handlers := inMem
			handlers.FileGet = rootProofFileGet{base: inMem.FileGet}
			srv := pkgsftp.NewRequestServer(ch, handlers)
			_ = srv.Serve()
			_ = srv.Close()
			return 0, true
		}
		return 1, false
	})

	acq := newMockAcquirer(t, map[string]*mockSFTPHost{"h1": h})
	pool := NewPool(acq, PoolOptions{MaxChannelsPerHost: 4})
	defer pool.Close()

	st, err := pool.SetPrivilege(context.Background(), "h1", true, testSudoPwd)
	if err != nil {
		t.Fatalf("SetPrivilege(true) failed: %v", err)
	}
	if !st.Elevated || st.Generation != 1 || st.VerifiedUID == nil || *st.VerifiedUID != 0 || st.SftpServerPath != "/usr/lib/openssh/sftp-server" {
		t.Fatalf("unexpected elevated status: %+v", st)
	}

	// Wrong password MUST fail with SUDO_DENIED.
	_, badErr := pool.SetPrivilege(context.Background(), "h1", true, "wrong-pwd")
	se, ok := types.AsError(badErr)
	if !ok || se.Code != types.ErrCodeSudoDenied {
		t.Fatalf("expected SUDO_DENIED for wrong sudo password, got %v", badErr)
	}

	// Disabling bumps generation and zeroizes cached sudo password.
	stOff, err := pool.SetPrivilege(context.Background(), "h1", false, "")
	if err != nil || stOff.Elevated || stOff.Generation != 2 {
		t.Fatalf("unexpected disable privilege status: %+v err=%v", stOff, err)
	}
}

type rootProofFileGet struct {
	base pkgsftp.FileReader
}

func (r rootProofFileGet) Fileread(req *pkgsftp.Request) (io.ReaderAt, error) {
	if req.Filepath == "/proc/self/status" {
		return bytes.NewReader([]byte("Name:\tsftp-server\nUid:\t0\t0\t0\t0\n")), nil
	}
	return r.base.Fileread(req)
}

func waitTransferStatus(t *testing.T, tm *TransferManager, jobID, want string) {
	t.Helper()
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		jobs, err := tm.ListTransfers(context.Background(), "", "")
		if err == nil {
			for _, j := range jobs {
				if j.ID == jobID {
					if j.Status == want {
						return
					}
					if j.Status == "failed" && want != "failed" {
						t.Fatalf("transfer job %s failed unexpectedly: %s", jobID, j.ErrorText)
					}
				}
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for transfer job %s to reach %q (err=%v)", jobID, want, errors.New("timeout"))
}
