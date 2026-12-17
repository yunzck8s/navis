package fsguard_test

import (
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/fsguard"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func TestModeReadOnly(t *testing.T) {
	var events []vmproto.FSDeleteBlockedEvent
	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		ShareName: "docs",
		Mode:      vmproto.MountModeRO,
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			events = append(events, ev)
		},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	// Reads must succeed.
	if err := eng.CheckRead("README.md"); err != nil {
		t.Fatalf("CheckRead(ro) = %v, want nil", err)
	}
	if err := eng.CheckLookup("src/main.go"); err != nil {
		t.Fatalf("CheckLookup(ro) = %v, want nil", err)
	}
	if err := eng.CheckStat("src/main.go"); err != nil {
		t.Fatalf("CheckStat(ro) = %v, want nil", err)
	}
	if err := eng.CheckReaddir("src"); err != nil {
		t.Fatalf("CheckReaddir(ro) = %v, want nil", err)
	}
	if err := eng.CheckOpen("README.md", false, false, false, true); err != nil {
		t.Fatalf("CheckOpen(ro read) = %v, want nil", err)
	}

	// All mutations must be denied with ErrReadOnly (EROFS).
	mutations := []struct {
		name string
		fn   func() error
	}{
		{"write", func() error { return eng.CheckWrite("README.md") }},
		{"create", func() error { return eng.CheckCreate("new.txt", false) }},
		{"open-write", func() error { return eng.CheckOpen("README.md", true, false, false, true) }},
		{"mkdir", func() error { return eng.CheckMkdir("newdir") }},
		{"mknod", func() error { return eng.CheckMknod("fifo") }},
		{"setattr-chmod", func() error { return eng.CheckSetattr("README.md", false) }},
		{"setattr-truncate", func() error { return eng.CheckSetattr("README.md", true) }},
		{"rename", func() error { return eng.CheckRename("a.txt", "b.txt", false) }},
		{"rename-overwrite", func() error { return eng.CheckRename("a.txt", "b.txt", true) }},
		{"unlink", func() error { return eng.CheckUnlink("a.txt") }},
		{"rmdir", func() error { return eng.CheckRmdir("dir") }},
		{"link", func() error { return eng.CheckLink("a.txt", "b.txt") }},
		{"symlink", func() error { return eng.CheckSymlink("lnk", "a.txt") }},
	}
	for _, tc := range mutations {
		if err := tc.fn(); !errors.Is(err, fsguard.ErrReadOnly) {
			t.Errorf("%s in ro mode: got %v, want ErrReadOnly", tc.name, err)
		}
	}
	if len(events) != 0 {
		t.Errorf("ro mode should not emit fs_delete_blocked events, got %d", len(events))
	}
}

func TestModeWriteWithoutDeleteAndEvents(t *testing.T) {
	fixedNow := time.Unix(1700000000, 0)
	var mu sync.Mutex
	var events []vmproto.FSDeleteBlockedEvent

	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		SessionID: "sess-42",
		ShareName: "workspace",
		Mode:      vmproto.MountModeRW,
		Now:       func() time.Time { return fixedNow },
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			mu.Lock()
			events = append(events, ev)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	// Allowed non-destructive operations in rw mode.
	allowed := []struct {
		name string
		fn   func() error
	}{
		{"read", func() error { return eng.CheckRead("src/app.go") }},
		{"write", func() error { return eng.CheckWrite("src/app.go") }},
		{"create-new", func() error { return eng.CheckCreate("src/new.go", false) }},
		{"open-write-append", func() error { return eng.CheckOpen("src/app.go", true, false, false, true) }},
		{"open-create-new", func() error { return eng.CheckOpen("src/new2.go", true, true, true, false) }},
		{"mkdir", func() error { return eng.CheckMkdir("src/sub") }},
		{"chmod-setattr", func() error { return eng.CheckSetattr("src/app.go", false) }},
		{"rename-non-destructive", func() error { return eng.CheckRename("src/old.go", "src/newname.go", false) }},
		{"hardlink", func() error { return eng.CheckLink("src/app.go", "src/app2.go") }},
		{"safe-symlink", func() error { return eng.CheckSymlink("src/link", "app.go") }},
	}
	for _, tc := range allowed {
		if err := tc.fn(); err != nil {
			t.Errorf("%s in rw mode: unexpected error %v", tc.name, err)
		}
	}
	if len(events) != 0 {
		t.Fatalf("non-destructive ops emitted %d delete-blocked events, want 0", len(events))
	}

	// Blocked destructive operations in rw mode -> ErrDeleteBlocked (+ ErrAccessDenied) + event callback.
	blocked := []struct {
		name     string
		wantOp   string
		wantPath string
		fn       func() error
	}{
		{
			name:     "unlink",
			wantOp:   string(fsguard.OpUnlink),
			wantPath: "docs/important.md",
			fn:       func() error { return eng.CheckUnlink("docs/important.md") },
		},
		{
			name:     "rmdir",
			wantOp:   string(fsguard.OpRmdir),
			wantPath: "docs/archive",
			fn:       func() error { return eng.CheckRmdir("docs/archive") },
		},
		{
			name:     "rename-over-existing",
			wantOp:   string(fsguard.OpRenameOverwrite),
			wantPath: "docs/target.md",
			fn:       func() error { return eng.CheckRename("docs/tmp.md", "docs/target.md", true) },
		},
		{
			name:     "open-truncate-existing",
			wantOp:   string(fsguard.OpOverwrite),
			wantPath: "docs/target.md",
			fn:       func() error { return eng.CheckOpen("docs/target.md", true, false, true, true) },
		},
		{
			name:     "setattr-truncate-existing",
			wantOp:   string(fsguard.OpTruncate),
			wantPath: "docs/target.md",
			fn:       func() error { return eng.CheckSetattr("docs/target.md", true) },
		},
	}

	for i, tc := range blocked {
		err := tc.fn()
		if !errors.Is(err, fsguard.ErrDeleteBlocked) {
			t.Errorf("%s: got %v, want ErrDeleteBlocked", tc.name, err)
		}
		if !errors.Is(err, fsguard.ErrAccessDenied) {
			t.Errorf("%s: expected error to also match ErrAccessDenied (EACCES), got %v", tc.name, err)
		}
		mu.Lock()
		if len(events) != i+1 {
			mu.Unlock()
			t.Fatalf("%s: event count = %d, want %d", tc.name, len(events), i+1)
		}
		ev := events[i]
		mu.Unlock()

		if ev.SessionID != "sess-42" || ev.ShareName != "workspace" {
			t.Errorf("%s: unexpected event metadata: %+v", tc.name, ev)
		}
		if ev.Operation != tc.wantOp || ev.Path != tc.wantPath || ev.Mode != vmproto.MountModeRW {
			t.Errorf("%s: got event %+v, want op=%q path=%q mode=rw", tc.name, ev, tc.wantOp, tc.wantPath)
		}
		if ev.Timestamp != fixedNow.UnixMilli() {
			t.Errorf("%s: timestamp = %d, want %d", tc.name, ev.Timestamp, fixedNow.UnixMilli())
		}
		if ev.Reason == "" {
			t.Errorf("%s: expected non-empty reason", tc.name)
		}
	}
}

func TestModeRWDAndOff(t *testing.T) {
	var eventCount int
	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		ShareName: "scratch",
		Mode:      vmproto.MountModeRWD,
		OnDeleteBlocked: func(vmproto.FSDeleteBlockedEvent) {
			eventCount++
		},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	// rwd permits everything (except hidden/traversal).
	if err := eng.CheckUnlink("a.txt"); err != nil {
		t.Errorf("CheckUnlink(rwd) = %v, want nil", err)
	}
	if err := eng.CheckRmdir("dir"); err != nil {
		t.Errorf("CheckRmdir(rwd) = %v, want nil", err)
	}
	if err := eng.CheckRename("a.txt", "b.txt", true); err != nil {
		t.Errorf("CheckRename overwrite(rwd) = %v, want nil", err)
	}
	if err := eng.CheckOpen("b.txt", true, false, true, true); err != nil {
		t.Errorf("CheckOpen trunc(rwd) = %v, want nil", err)
	}
	if err := eng.CheckSetattr("b.txt", true); err != nil {
		t.Errorf("CheckSetattr trunc(rwd) = %v, want nil", err)
	}
	if eventCount != 0 {
		t.Errorf("rwd emitted %d delete-blocked events, want 0", eventCount)
	}

	// off denies every single operation.
	if err := eng.SetMode(vmproto.MountModeOff); err != nil {
		t.Fatalf("SetMode(off): %v", err)
	}
	offChecks := []func() error{
		func() error { return eng.CheckRead("README.md") },
		func() error { return eng.CheckLookup("README.md") },
		func() error { return eng.CheckStat("README.md") },
		func() error { return eng.CheckReaddir("") },
		func() error { _, err := eng.FilterDirEntries("", []string{"README.md"}); return err },
		func() error { return eng.CheckWrite("README.md") },
		func() error { return eng.CheckCreate("new.txt", false) },
		func() error { return eng.CheckMkdir("dir") },
		func() error { return eng.CheckUnlink("a.txt") },
		func() error { return eng.CheckRmdir("dir") },
		func() error { return eng.CheckRename("a.txt", "b.txt", false) },
	}
	for idx, fn := range offChecks {
		err := fn()
		if !errors.Is(err, fsguard.ErrDisabled) || !errors.Is(err, fsguard.ErrAccessDenied) {
			t.Errorf("off check #%d: got %v, want ErrDisabled/ErrAccessDenied", idx, err)
		}
	}
}

func TestHideFSGlobs(t *testing.T) {
	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		ShareName:      "repo",
		Mode:           vmproto.MountModeRWD,
		ExtraHideGlobs: []string{"secrets/**", "*.p12", "**/credentials.json", "config/*.secret"},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	mustHide := []string{
		".env",
		"apps/api/.env",
		".env.local",
		"apps/web/.env.production",
		"server.pem",
		"certs/root-ca.pem",
		"tls/private.key",
		"id_rsa",
		".ssh/id_rsa",
		"id_ed25519",
		"keys/id_ed25519",
		".git",
		".git/HEAD",
		".git/objects/ab/cdef0123",
		"submodule/.git/config",
		"secrets/db.yaml",
		"secrets/nested/token.txt",
		"keystore/prod.p12",
		"gcp/credentials.json",
		"a/b/credentials.json",
		"config/api.secret",
	}
	for _, p := range mustHide {
		if !eng.IsHidden(p) {
			t.Errorf("IsHidden(%q) = false, want true", p)
		}
		if err := eng.CheckLookup(p); !errors.Is(err, fsguard.ErrNotFound) {
			t.Errorf("CheckLookup(%q) = %v, want ErrNotFound", p, err)
		}
		if err := eng.CheckRead(p); !errors.Is(err, fsguard.ErrNotFound) {
			t.Errorf("CheckRead(%q) = %v, want ErrNotFound", p, err)
		}
		if err := eng.CheckStat(p); !errors.Is(err, fsguard.ErrNotFound) {
			t.Errorf("CheckStat(%q) = %v, want ErrNotFound", p, err)
		}
		if err := eng.CheckOpen(p, false, false, false, true); !errors.Is(err, fsguard.ErrNotFound) {
			t.Errorf("CheckOpen(%q) = %v, want ErrNotFound", p, err)
		}
	}

	mustShow := []string{
		"",
		"README.md",
		".gitignore",
		"env.example",
		"src/main.go",
		"config/public.json",
		"docs/pem-guide.md",
		"keys/id_rsa_readme.txt",
	}
	for _, p := range mustShow {
		if eng.IsHidden(p) {
			t.Errorf("IsHidden(%q) = true, want false", p)
		}
		if err := eng.CheckLookup(p); err != nil {
			t.Errorf("CheckLookup(%q) = %v, want nil", p, err)
		}
	}

	// FilterDirEntries strips hidden files while keeping visible ones.
	entries := []string{
		"README.md",
		".env",
		".env.local",
		"cert.pem",
		"id_rsa",
		"id_ed25519",
		".git",
		".gitignore",
		"src",
		"secrets",
	}
	got, err := eng.FilterDirEntries("", entries)
	if err != nil {
		t.Fatalf("FilterDirEntries: %v", err)
	}
	want := []string{"README.md", ".gitignore", "src"}
	if !slices.Equal(got, want) {
		t.Fatalf("FilterDirEntries = %v, want %v", got, want)
	}
}

func TestPathTraversalAndSymlinkRejection(t *testing.T) {
	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		ShareName: "workspace",
		Mode:      vmproto.MountModeRWD,
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	badPaths := []string{
		"../etc/passwd",
		"a/../../outside.txt",
		`..\outside.txt`,
		"/../secret",
		"sub/../.env",
		"foo\x00bar",
		`C:\Windows\System32\cmd.exe`,
		`\\server\share\file.txt`,
		"//server/share/file.txt",
	}
	for _, p := range badPaths {
		if err := eng.CheckLookup(p); !errors.Is(err, fsguard.ErrPathTraversal) {
			t.Errorf("CheckLookup(%q) = %v, want ErrPathTraversal", p, err)
		}
		if err := eng.CheckRead(p); !errors.Is(err, fsguard.ErrPathTraversal) {
			t.Errorf("CheckRead(%q) = %v, want ErrPathTraversal", p, err)
		}
	}

	// Symlink creation validation: block absolute targets, root escapes, and hidden targets.
	if err := eng.CheckSymlink("esc1", "/etc/passwd"); !errors.Is(err, fsguard.ErrPathTraversal) {
		t.Errorf("CheckSymlink absolute target = %v, want ErrPathTraversal", err)
	}
	if err := eng.CheckSymlink("esc2", "../outside.txt"); !errors.Is(err, fsguard.ErrPathTraversal) {
		t.Errorf("CheckSymlink escape target = %v, want ErrPathTraversal", err)
	}
	if err := eng.CheckSymlink("sub/esc3", "../../outside.txt"); !errors.Is(err, fsguard.ErrPathTraversal) {
		t.Errorf("CheckSymlink nested escape target = %v, want ErrPathTraversal", err)
	}
	if err := eng.CheckSymlink("leak_env", ".env"); !errors.Is(err, fsguard.ErrAccessDenied) {
		t.Errorf("CheckSymlink hidden target = %v, want ErrAccessDenied", err)
	}
	if err := eng.CheckSymlink("sub/leak_git", "../.git/config"); !errors.Is(err, fsguard.ErrAccessDenied) {
		t.Errorf("CheckSymlink hidden nested target = %v, want ErrAccessDenied", err)
	}
	// Legitimate relative symlink within root to a non-hidden file is allowed.
	if err := eng.CheckSymlink("sub/readme_link", "../README.md"); err != nil {
		t.Errorf("CheckSymlink safe relative target = %v, want nil", err)
	}
}

func TestBackingDirSymlinkContainment(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "share")
	outside := filepath.Join(base, "outside-secret.txt")
	if err := os.MkdirAll(filepath.Join(root, "sub"), 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := os.WriteFile(outside, []byte("top-secret"), 0o600); err != nil {
		t.Fatalf("WriteFile outside: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("hello"), 0o644); err != nil {
		t.Fatalf("WriteFile README: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, ".env"), []byte("API_KEY=secret"), 0o600); err != nil {
		t.Fatalf("WriteFile .env: %v", err)
	}

	escapeLink := filepath.Join(root, "escape.txt")
	if err := os.Symlink(outside, escapeLink); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("os.Symlink requires elevated privileges or Developer Mode on Windows: %v", err)
		}
		t.Fatalf("os.Symlink escape: %v", err)
	}
	hiddenLink := filepath.Join(root, "public_alias.txt")
	if err := os.Symlink(filepath.Join(root, ".env"), hiddenLink); err != nil {
		t.Fatalf("os.Symlink hidden: %v", err)
	}
	safeLink := filepath.Join(root, "sub", "readme_link.md")
	if err := os.Symlink(filepath.Join("..", "README.md"), safeLink); err != nil {
		t.Fatalf("os.Symlink safe: %v", err)
	}

	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		ShareName: "workspace",
		RootDir:   root,
		Mode:      vmproto.MountModeRW,
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	if err := eng.CheckRead("escape.txt"); !errors.Is(err, fsguard.ErrPathTraversal) {
		t.Errorf("symlink escaping root: got %v, want ErrPathTraversal", err)
	}
	if err := eng.CheckRead("public_alias.txt"); !errors.Is(err, fsguard.ErrNotFound) {
		t.Errorf("symlink pointing to .env: got %v, want ErrNotFound", err)
	}
	if err := eng.CheckRead("sub/readme_link.md"); err != nil {
		t.Errorf("safe in-root symlink: got %v, want nil", err)
	}

	// Readdir filter must also strip escaping and hidden-target symlinks!
	visible, err := eng.FilterDirEntries("", []string{"README.md", ".env", "escape.txt", "public_alias.txt", "sub"})
	if err != nil {
		t.Fatalf("FilterDirEntries: %v", err)
	}
	want := []string{"README.md", "sub"}
	if !slices.Equal(visible, want) {
		t.Fatalf("FilterDirEntries with symlinks = %v, want %v", visible, want)
	}

	t.Run("absolute targets under an aliased root", func(t *testing.T) {
		alias := filepath.Join(base, "alias")
		if err := os.Symlink(root, alias); err != nil {
			t.Fatal(err)
		}
		aliased, err := fsguard.NewPolicyEngine(fsguard.Config{RootDir: alias, ShareName: "workspace"})
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			target string
			want   error
		}{
			{"README.md", nil},
			{".env", fsguard.ErrNotFound},
			{"escape.txt", fsguard.ErrPathTraversal},
		} {
			name := "link-" + tc.target
			if err := os.Symlink(filepath.Join(alias, tc.target), filepath.Join(root, name)); err != nil {
				t.Fatal(err)
			}
			if err := aliased.CheckRead(name); !errors.Is(err, tc.want) {
				t.Errorf("CheckRead(%q) = %v, want %v", name, err, tc.want)
			}
		}
	})
}

func TestLiveModeHotSwitchAndConcurrency(t *testing.T) {
	var blocked atomicCounter
	var eng *fsguard.PolicyEngine
	var err error
	eng, err = fsguard.NewPolicyEngine(fsguard.Config{
		ShareName: "workspace",
		Mode:      vmproto.MountModeRW,
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			// Verify callback does not deadlock when reading engine state.
			_ = eng.Mode()
			blocked.inc()
		},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	// Starts in rw -> unlink blocked.
	if err := eng.CheckUnlink("file.txt"); !errors.Is(err, fsguard.ErrDeleteBlocked) {
		t.Fatalf("initial rw CheckUnlink = %v, want ErrDeleteBlocked", err)
	}
	if blocked.val() != 1 {
		t.Fatalf("blocked count = %d, want 1", blocked.val())
	}

	// Invalid mode rejected without mutating state.
	if err := eng.SetMode(vmproto.MountMode("admin")); !errors.Is(err, fsguard.ErrInvalidMode) {
		t.Fatalf("SetMode(invalid) = %v, want ErrInvalidMode", err)
	}
	if eng.Mode() != vmproto.MountModeRW {
		t.Fatalf("mode changed after invalid SetMode: got %s", eng.Mode())
	}

	// Hot-switch rw -> rwd -> unlink immediately succeeds.
	if err := eng.SetMode(vmproto.MountModeRWD); err != nil {
		t.Fatalf("SetMode(rwd): %v", err)
	}
	if err := eng.CheckUnlink("file.txt"); err != nil {
		t.Fatalf("CheckUnlink after rw->rwd = %v, want nil", err)
	}
	if blocked.val() != 1 {
		t.Fatalf("blocked count changed in rwd: got %d", blocked.val())
	}

	// Hot-switch rwd -> ro -> write and unlink fail with ErrReadOnly.
	if err := eng.SetMode(vmproto.MountModeRO); err != nil {
		t.Fatalf("SetMode(ro): %v", err)
	}
	if err := eng.CheckWrite("file.txt"); !errors.Is(err, fsguard.ErrReadOnly) {
		t.Fatalf("CheckWrite after rwd->ro = %v, want ErrReadOnly", err)
	}

	// Concurrent reads/writes/mode switches must be race-free and deadlock-free.
	var wg sync.WaitGroup
	modes := []vmproto.MountMode{vmproto.MountModeRO, vmproto.MountModeRW, vmproto.MountModeRWD, vmproto.MountModeOff}
	wg.Add(4)
	go func() {
		defer wg.Done()
		for i := 0; i < 200; i++ {
			_ = eng.SetMode(modes[i%len(modes)])
		}
	}()
	for g := 0; g < 3; g++ {
		go func() {
			defer wg.Done()
			for i := 0; i < 200; i++ {
				_ = eng.CheckRead("README.md")
				_ = eng.CheckUnlink("scratch.txt")
				_ = eng.IsHidden(".env")
			}
		}()
	}
	wg.Wait()
}

func TestEventSocketEmitter(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	defer ln.Close()

	received := make(chan *vmproto.Message, 1)
	readErr := make(chan error, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			readErr <- err
			return
		}
		defer conn.Close()
		msg, err := vmproto.NewFrameReader(conn).ReadMessage()
		if err != nil {
			readErr <- err
			return
		}
		received <- msg
	}()

	emitter, err := fsguard.NewEventSocketEmitter("tcp://" + ln.Addr().String())
	if err != nil {
		t.Fatalf("NewEventSocketEmitter: %v", err)
	}
	defer emitter.Close()

	eng, err := fsguard.NewPolicyEngine(fsguard.Config{
		SessionID: "sess-sock",
		ShareName: "project",
		Mode:      vmproto.MountModeRW,
		OnDeleteBlocked: func(ev vmproto.FSDeleteBlockedEvent) {
			if err := emitter.Emit(ev); err != nil {
				t.Errorf("emitter.Emit: %v", err)
			}
		},
	})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}

	if err := eng.CheckUnlink("data/users.csv"); !errors.Is(err, fsguard.ErrDeleteBlocked) {
		t.Fatalf("CheckUnlink = %v, want ErrDeleteBlocked", err)
	}

	select {
	case err := <-readErr:
		t.Fatalf("listener error: %v", err)
	case msg := <-received:
		if !msg.IsNotification() || msg.Method != vmproto.EventFSDeleteBlocked {
			t.Fatalf("unexpected message: %+v", msg)
		}
		var ev vmproto.FSDeleteBlockedEvent
		if err := json.Unmarshal(msg.Params, &ev); err != nil {
			t.Fatalf("unmarshal event: %v", err)
		}
		if ev.SessionID != "sess-sock" || ev.ShareName != "project" || ev.Path != "data/users.csv" || ev.Operation != "unlink" || ev.Mode != vmproto.MountModeRW {
			t.Fatalf("unexpected event payload: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for fs_delete_blocked over event socket")
	}
}

func TestMountFUSENonLinuxStub(t *testing.T) {
	if runtime.GOOS == "linux" {
		t.Skip("Linux FUSE mount requires /dev/fuse")
	}
	eng, err := fsguard.NewPolicyEngine(fsguard.Config{ShareName: "ws", Mode: vmproto.MountModeRW})
	if err != nil {
		t.Fatalf("NewPolicyEngine: %v", err)
	}
	_, err = fsguard.MountFUSE(t.TempDir(), t.TempDir(), eng, false)
	if !errors.Is(err, fsguard.ErrFUSEUnsupported) {
		t.Fatalf("MountFUSE on %s = %v, want ErrFUSEUnsupported", runtime.GOOS, err)
	}
}

type atomicCounter struct {
	mu sync.Mutex
	n  int
}

func (c *atomicCounter) inc() {
	c.mu.Lock()
	c.n++
	c.mu.Unlock()
}

func (c *atomicCounter) val() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.n
}
