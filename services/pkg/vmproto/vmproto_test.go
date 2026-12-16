package vmproto

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

func TestFrameRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	w := NewFrameWriter(&buf)
	r := NewFrameReader(&buf)

	wantReq, err := NewRequest(42, MethodMountPath, MountPathParams{
		SessionID: "sess-1",
		ShareName: "workspace",
		HostPath:  `C:\Users\dev\project`,
		GuestPath: "/mnt/workspace",
		Mode:      MountModeRW,
	})
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	if err := w.WriteMessage(wantReq); err != nil {
		t.Fatalf("WriteMessage: %v", err)
	}

	got, err := r.ReadMessage()
	if err != nil {
		t.Fatalf("ReadMessage: %v", err)
	}
	if !got.IsRequest() {
		t.Fatalf("expected request, got %+v", got)
	}
	if got.Method != MethodMountPath {
		t.Fatalf("method = %q, want %q", got.Method, MethodMountPath)
	}
	var params MountPathParams
	if err := json.Unmarshal(got.Params, &params); err != nil {
		t.Fatalf("unmarshal params: %v", err)
	}
	if params.Mode != MountModeRW || params.ShareName != "workspace" {
		t.Fatalf("unexpected params: %+v", params)
	}
}

func TestMalformedFrameRejection(t *testing.T) {
	t.Run("zero-length frame", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(0))
		r := NewFrameReader(&buf)
		_, err := r.ReadFrame()
		if !errors.Is(err, ErrEmptyFrame) {
			t.Fatalf("got err=%v, want ErrEmptyFrame", err)
		}
	})

	t.Run("oversized frame", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(2048))
		r := NewFrameReaderWithLimit(&buf, 1024)
		_, err := r.ReadFrame()
		if !errors.Is(err, ErrFrameTooLarge) {
			t.Fatalf("got err=%v, want ErrFrameTooLarge", err)
		}
	})

	t.Run("truncated payload", func(t *testing.T) {
		var buf bytes.Buffer
		_ = binary.Write(&buf, binary.BigEndian, uint32(20))
		buf.WriteString(`{"jsonrpc":"2.0"`) // only 16 bytes
		r := NewFrameReader(&buf)
		_, err := r.ReadFrame()
		if !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatalf("got err=%v, want ErrUnexpectedEOF", err)
		}
	})

	t.Run("invalid json", func(t *testing.T) {
		var buf bytes.Buffer
		w := NewFrameWriter(&buf)
		if err := w.WriteFrame([]byte("{not valid json")); err != nil {
			t.Fatalf("WriteFrame: %v", err)
		}
		r := NewFrameReader(&buf)
		_, err := r.ReadMessage()
		if !errors.Is(err, ErrMalformedJSON) {
			t.Fatalf("got err=%v, want ErrMalformedJSON", err)
		}
	})

	t.Run("wrong jsonrpc version", func(t *testing.T) {
		var buf bytes.Buffer
		w := NewFrameWriter(&buf)
		if err := w.WriteFrame([]byte(`{"jsonrpc":"1.0","id":1,"method":"isRunning"}`)); err != nil {
			t.Fatalf("WriteFrame: %v", err)
		}
		r := NewFrameReader(&buf)
		_, err := r.ReadMessage()
		if !errors.Is(err, ErrMalformedJSON) {
			t.Fatalf("got err=%v, want ErrMalformedJSON", err)
		}
	})

	t.Run("writer rejects empty and oversized", func(t *testing.T) {
		var buf bytes.Buffer
		w := NewFrameWriterWithLimit(&buf, 8)
		if err := w.WriteFrame(nil); !errors.Is(err, ErrEmptyFrame) {
			t.Fatalf("empty write err = %v, want ErrEmptyFrame", err)
		}
		if err := w.WriteFrame([]byte("123456789")); !errors.Is(err, ErrFrameTooLarge) {
			t.Fatalf("oversized write err = %v, want ErrFrameTooLarge", err)
		}
	})
}

func TestConcurrentWrites(t *testing.T) {
	c1, c2 := net.Pipe()
	defer c1.Close()
	defer c2.Close()

	w := NewFrameWriter(c1)
	r := NewFrameReader(c2)

	const workers = 16
	const perWorker = 25
	total := workers * perWorker

	received := make(chan string, total)
	readErr := make(chan error, 1)
	go func() {
		for i := 0; i < total; i++ {
			msg, err := r.ReadMessage()
			if err != nil {
				readErr <- err
				return
			}
			var ev OutputEvent
			if err := json.Unmarshal(msg.Params, &ev); err != nil {
				readErr <- err
				return
			}
			received <- ev.ProcessID
		}
		readErr <- nil
	}()

	var wg sync.WaitGroup
	wg.Add(workers)
	for g := 0; g < workers; g++ {
		go func(id int) {
			defer wg.Done()
			for j := 0; j < perWorker; j++ {
				ev, err := NewNotification(EventStdout, OutputEvent{
					ProcessID: "proc",
					Data:      "chunk",
					Timestamp: int64(id*100 + j),
				})
				if err != nil {
					t.Errorf("NewNotification: %v", err)
					return
				}
				if err := w.WriteMessage(ev); err != nil {
					t.Errorf("WriteMessage: %v", err)
					return
				}
			}
		}(g)
	}
	wg.Wait()

	if err := <-readErr; err != nil {
		t.Fatalf("reader error under concurrent writes: %v", err)
	}
	if len(received) != total {
		t.Fatalf("received %d frames, want %d", len(received), total)
	}
}

func TestPeerRPCRoundTripAndEvents(t *testing.T) {
	c1, c2 := net.Pipe()

	var evMu sync.Mutex
	var events []string
	evDone := make(chan struct{}, 2)

	client := NewPeer(c1, nil, func(event string, params json.RawMessage) {
		evMu.Lock()
		events = append(events, event)
		evMu.Unlock()
		evDone <- struct{}{}
	})

	var server *Peer
	server = NewPeer(c2, func(ctx context.Context, method string, params json.RawMessage) (any, error) {
		switch method {
		case MethodSpawn:
			var p SpawnParams
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, &RPCError{Code: ErrCodeInvalidParams, Message: err.Error()}
			}
			go func() {
				_ = server.Notify(EventStdout, OutputEvent{ProcessID: "p-1", Data: "hello\n"})
				_ = server.Notify(EventExit, ExitEvent{ProcessID: "p-1", ExitCode: 0})
			}()
			return SpawnResult{ProcessID: "p-1", PID: 1234}, nil
		case MethodMountPath:
			var p MountPathParams
			_ = json.Unmarshal(params, &p)
			if !p.Mode.Valid() {
				return nil, &RPCError{Code: ErrCodeInvalidParams, Message: "invalid mount mode"}
			}
			return MountPathResult{Mounted: true, ShareName: p.ShareName, Mode: p.Mode}, nil
		default:
			return nil, &RPCError{Code: ErrCodeMethodNotFound, Message: "unknown method"}
		}
	}, nil)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	go func() { _ = server.Serve(ctx) }()
	go func() { _ = client.Serve(ctx) }()
	defer client.Close()
	defer server.Close()

	var spawnRes SpawnResult
	if err := client.Call(ctx, MethodSpawn, SpawnParams{Command: "echo", Args: []string{"hello"}}, &spawnRes); err != nil {
		t.Fatalf("Call(spawn): %v", err)
	}
	if spawnRes.ProcessID != "p-1" || spawnRes.PID != 1234 {
		t.Fatalf("unexpected spawnRes: %+v", spawnRes)
	}

	// Wait for both stdout and exit events.
	for i := 0; i < 2; i++ {
		select {
		case <-evDone:
		case <-ctx.Done():
			t.Fatalf("timed out waiting for event %d", i)
		}
	}

	evMu.Lock()
	if len(events) != 2 || events[0] != EventStdout || events[1] != EventExit {
		t.Fatalf("unexpected events: %v", events)
	}
	evMu.Unlock()

	// Verify structured RPC error propagation.
	var dummy any
	err := client.Call(ctx, MethodMountPath, MountPathParams{ShareName: "bad", Mode: "invalid"}, &dummy)
	var rpcErr *RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != ErrCodeInvalidParams {
		t.Fatalf("expected ErrCodeInvalidParams, got %v", err)
	}
}

func TestMountModeValid(t *testing.T) {
	for _, m := range []MountMode{MountModeRO, MountModeRW, MountModeRWD, MountModeOff} {
		if !m.Valid() {
			t.Errorf("expected %q to be valid", m)
		}
	}
	if MountMode("admin").Valid() {
		t.Errorf("expected invalid mode to return false")
	}
}

func TestExecAndFSOpsWireRoundTrip(t *testing.T) {
	c1, c2 := net.Pipe()

	client := NewPeer(c1, nil, nil)
	server := NewPeer(c2, func(ctx context.Context, method string, params json.RawMessage) (any, error) {
		switch method {
		case MethodExec:
			var p ExecParams
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, &RPCError{Code: ErrCodeInvalidParams, Message: err.Error()}
			}
			if p.Cwd == "/run/navis/9p/workspace" {
				return nil, &RPCError{Code: ErrCodePathBlocked, Message: "path blocked"}
			}
			return ExecResult{
				ExitCode:   0,
				Stdout:     "ok:" + p.Command,
				Stderr:     "",
				Truncated:  false,
				TimedOut:   false,
				DurationMs: 12,
			}, nil
		case MethodFSRead:
			var p FSReadParams
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, &RPCError{Code: ErrCodeInvalidParams, Message: err.Error()}
			}
			if p.Path == "/mnt/host/workspace/secret" {
				return nil, &RPCError{Code: ErrCodePathBlocked, Message: "path blocked"}
			}
			return FSReadResult{
				Content:   "hello",
				Encoding:  "utf8",
				SizeBytes: 5,
				Truncated: false,
				IsDir:     false,
				MtimeMs:   1700000000000,
			}, nil
		case MethodFSWrite:
			var p FSWriteParams
			if err := json.Unmarshal(params, &p); err != nil {
				return nil, &RPCError{Code: ErrCodeInvalidParams, Message: err.Error()}
			}
			if p.Path == "/sessions/s1/mnt/ro/file.txt" {
				return nil, &RPCError{Code: ErrCodeReadOnly, Message: "read-only filesystem"}
			}
			if p.AllowOverwrite == nil || *p.AllowOverwrite {
				return FSWriteResult{Path: p.Path, BytesWritten: len(p.Content)}, nil
			}
			return nil, &RPCError{Code: ErrCodeDeleteBlocked, Message: "overwrite disabled"}
		default:
			return nil, &RPCError{Code: ErrCodeMethodNotFound, Message: "unknown method"}
		}
	}, nil)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	go func() { _ = server.Serve(ctx) }()
	go func() { _ = client.Serve(ctx) }()
	defer client.Close()
	defer server.Close()

	// 1. Exec success + blocked path
	var execRes ExecResult
	if err := client.Call(ctx, MethodExec, ExecParams{
		SessionID:      "s1",
		Command:        "rg",
		Args:           []string{"--json", "foo"},
		Cwd:            "/sessions/s1/mnt/ws",
		TimeoutMs:      15000,
		MaxOutputBytes: 65536,
	}, &execRes); err != nil {
		t.Fatalf("Call(exec): %v", err)
	}
	if execRes.ExitCode != 0 || execRes.Stdout != "ok:rg" || execRes.DurationMs != 12 {
		t.Fatalf("unexpected execRes: %+v", execRes)
	}

	var dummy any
	err := client.Call(ctx, MethodExec, ExecParams{Command: "ls", Cwd: "/run/navis/9p/workspace"}, &dummy)
	var rpcErr *RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != ErrCodePathBlocked {
		t.Fatalf("exec blocked cwd err = %v, want ErrCodePathBlocked (%d)", err, ErrCodePathBlocked)
	}

	// 2. FSRead success + blocked path
	var readRes FSReadResult
	if err := client.Call(ctx, MethodFSRead, FSReadParams{
		SessionID: "s1",
		Path:      "/sessions/s1/mnt/ws/README.md",
		Offset:    0,
		MaxBytes:  4096,
	}, &readRes); err != nil {
		t.Fatalf("Call(fsRead): %v", err)
	}
	if readRes.Content != "hello" || readRes.Encoding != "utf8" || readRes.SizeBytes != 5 || readRes.MtimeMs != 1700000000000 {
		t.Fatalf("unexpected readRes: %+v", readRes)
	}

	err = client.Call(ctx, MethodFSRead, FSReadParams{Path: "/mnt/host/workspace/secret"}, &dummy)
	if !errors.As(err, &rpcErr) || rpcErr.Code != ErrCodePathBlocked {
		t.Fatalf("fsRead blocked path err = %v, want ErrCodePathBlocked (%d)", err, ErrCodePathBlocked)
	}

	// 3. FSWrite success + ErrCodeReadOnly + AllowOverwrite=false
	var writeRes FSWriteResult
	if err := client.Call(ctx, MethodFSWrite, FSWriteParams{
		SessionID:  "s1",
		Path:       "/sessions/s1/mnt/ws/out.txt",
		Content:    "payload",
		Encoding:   "utf8",
		CreateDirs: true,
	}, &writeRes); err != nil {
		t.Fatalf("Call(fsWrite): %v", err)
	}
	if writeRes.Path != "/sessions/s1/mnt/ws/out.txt" || writeRes.BytesWritten != 7 {
		t.Fatalf("unexpected writeRes: %+v", writeRes)
	}

	err = client.Call(ctx, MethodFSWrite, FSWriteParams{
		Path:    "/sessions/s1/mnt/ro/file.txt",
		Content: "x",
	}, &dummy)
	if !errors.As(err, &rpcErr) || rpcErr.Code != ErrCodeReadOnly {
		t.Fatalf("fsWrite ro err = %v, want ErrCodeReadOnly (%d)", err, ErrCodeReadOnly)
	}

	noOverwrite := false
	err = client.Call(ctx, MethodFSWrite, FSWriteParams{
		Path:           "/sessions/s1/mnt/ws/existing.txt",
		Content:        "x",
		AllowOverwrite: &noOverwrite,
	}, &dummy)
	if !errors.As(err, &rpcErr) || rpcErr.Code != ErrCodeDeleteBlocked {
		t.Fatalf("fsWrite noOverwrite err = %v, want ErrCodeDeleteBlocked (%d)", err, ErrCodeDeleteBlocked)
	}
}
