//go:build windows

package pipe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func uniqueTestPipePath(t *testing.T) string {
	t.Helper()
	return fmt.Sprintf(`\\.\pipe\navis-cowork-test-%d-%d`, os.Getpid(), time.Now().UnixNano())
}

func TestGetClientTokenFromConnRealPipe(t *testing.T) {
	pipePath := uniqueTestPipePath(t)
	ln, err := winio.ListenPipe(pipePath, nil)
	if err != nil {
		t.Fatalf("ListenPipe: %v", err)
	}
	defer ln.Close()

	tokenCh := make(chan *ClientToken, 1)
	errCh := make(chan error, 1)

	go func() {
		srvConn, err := ln.Accept()
		if err != nil {
			errCh <- err
			return
		}
		defer srvConn.Close()
		ct, err := GetClientTokenFromConn(srvConn)
		if err != nil {
			errCh <- err
			return
		}
		tokenCh <- ct
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	clientConn, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		t.Fatalf("DialPipeContext: %v", err)
	}
	defer clientConn.Close()

	select {
	case err := <-errCh:
		t.Fatalf("GetClientTokenFromConn failed: %v", err)
	case ct := <-tokenCh:
		defer ct.Close()
		if ct.Identity.PID != uint32(os.Getpid()) {
			t.Fatalf("peer PID = %d, want %d", ct.Identity.PID, os.Getpid())
		}
		wantSID, err := GetCurrentProcessUserSID()
		if err != nil {
			t.Fatalf("GetCurrentProcessUserSID: %v", err)
		}
		if ct.Identity.UserSID != wantSID {
			t.Fatalf("peer SID = %q, want %q", ct.Identity.UserSID, wantSID)
		}
		wantExe, err := os.Executable()
		if err != nil {
			t.Fatalf("os.Executable: %v", err)
		}
		if !MatchAllowedExecutable(ct.Identity.ExecutablePath, []string{wantExe}) {
			t.Fatalf("peer exe = %q, want match with %q", ct.Identity.ExecutablePath, wantExe)
		}
		if ct.Token == 0 {
			t.Fatalf("expected non-zero Windows process token")
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for client token extraction")
	}
}

func TestNamedPipeRoundTripStrictAuthAllowAndEvents(t *testing.T) {
	pipePath := uniqueTestPipePath(t)
	selfExe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}

	verifier, err := NewStrictPeerVerifier(StrictPolicy{
		RequireSameUser:    true,
		AllowedExecutables: []string{filepath.Base(selfExe)},
	})
	if err != nil {
		t.Fatalf("NewStrictPeerVerifier: %v", err)
	}

	var capturedPeer *PeerIdentity
	var capturedHasToken bool
	var mu sync.Mutex

	srv, err := NewServer(ServerConfig{
		PipePath: pipePath,
		Verifier: verifier,
		Handler: func(ctx context.Context, method string, params json.RawMessage) (any, error) {
			if id, ok := PeerIdentityFromContext(ctx); ok {
				mu.Lock()
				capturedPeer = id
				_, capturedHasToken = ClientTokenFromContext(ctx)
				mu.Unlock()
			}
			switch method {
			case vmproto.MethodIsRunning:
				return vmproto.IsRunningResult{Running: true, State: vmproto.VMStateRunning, VMID: "vm-123"}, nil
			default:
				return nil, &vmproto.RPCError{Code: vmproto.ErrCodeMethodNotFound, Message: "unknown"}
			}
		},
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if err := srv.Listen(); err != nil {
		t.Fatalf("Listen: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srvDone := make(chan error, 1)
	go func() {
		srvDone <- srv.Serve(ctx)
	}()
	defer func() {
		cancel()
		<-srvDone
	}()

	// Connect two clients: client1 subscribes to all events; client2 subscribes only to "exit".
	conn1, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		t.Fatalf("DialPipeContext(1): %v", err)
	}
	conn2, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		t.Fatalf("DialPipeContext(2): %v", err)
	}

	ev1Ch := make(chan string, 8)
	ev2Ch := make(chan string, 8)

	client1 := vmproto.NewPeer(conn1, nil, func(event string, _ json.RawMessage) {
		ev1Ch <- event
	})
	client2 := vmproto.NewPeer(conn2, nil, func(event string, _ json.RawMessage) {
		ev2Ch <- event
	})
	go func() { _ = client1.Serve(ctx) }()
	go func() { _ = client2.Serve(ctx) }()
	defer client1.Close()
	defer client2.Close()

	// Persistent RPC round-trip on client1.
	var runRes vmproto.IsRunningResult
	if err := client1.Call(ctx, vmproto.MethodIsRunning, nil, &runRes); err != nil {
		t.Fatalf("Call(isRunning): %v", err)
	}
	if !runRes.Running || runRes.VMID != "vm-123" {
		t.Fatalf("unexpected isRunning result: %+v", runRes)
	}

	mu.Lock()
	if capturedPeer == nil || capturedPeer.PID != uint32(os.Getpid()) {
		t.Fatalf("unexpected capturedPeer: %+v", capturedPeer)
	}
	if !capturedHasToken {
		t.Fatalf("expected live Windows client token attached to handler context")
	}
	mu.Unlock()

	// Subscribe client1 to all events, client2 only to exit.
	var subRes vmproto.SubscribeEventsResult
	if err := client1.Call(ctx, vmproto.MethodSubscribeEvents, vmproto.SubscribeEventsParams{}, &subRes); err != nil || !subRes.Subscribed {
		t.Fatalf("client1 subscribeEvents failed: res=%+v err=%v", subRes, err)
	}
	if err := client2.Call(ctx, vmproto.MethodSubscribeEvents, vmproto.SubscribeEventsParams{Events: []string{vmproto.EventExit}}, &subRes); err != nil || !subRes.Subscribed {
		t.Fatalf("client2 subscribeEvents failed: res=%+v err=%v", subRes, err)
	}

	// Broadcast stdout + exit events.
	srv.BroadcastEvent(vmproto.EventStdout, vmproto.OutputEvent{ProcessID: "p1", Data: "hello"})
	srv.BroadcastEvent(vmproto.EventExit, vmproto.ExitEvent{ProcessID: "p1", ExitCode: 0})

	got1 := []string{}
	for i := 0; i < 2; i++ {
		select {
		case ev := <-ev1Ch:
			got1 = append(got1, ev)
		case <-ctx.Done():
			t.Fatalf("client1 timed out waiting for event %d", i)
		}
	}
	if got1[0] != vmproto.EventStdout || got1[1] != vmproto.EventExit {
		t.Fatalf("client1 events = %v, want [stdout exit]", got1)
	}

	select {
	case ev := <-ev2Ch:
		if ev != vmproto.EventExit {
			t.Fatalf("client2 received %q, want %q", ev, vmproto.EventExit)
		}
	case <-ctx.Done():
		t.Fatal("client2 timed out waiting for exit event")
	}

	select {
	case unexpected := <-ev2Ch:
		t.Fatalf("client2 should have filtered out non-exit events, got %q", unexpected)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestNamedPipeStrictAuthRejectsUnauthorizedPeers(t *testing.T) {
	tests := []struct {
		name   string
		policy StrictPolicy
	}{
		{
			name: "wrong executable",
			policy: StrictPolicy{
				RequireSameUser:    true,
				AllowedExecutables: []string{"not-this-binary.exe"},
			},
		},
		{
			name: "wrong SID",
			policy: StrictPolicy{
				AllowedSIDs: []string{"S-1-5-21-0-0-0-99999"},
			},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			pipePath := uniqueTestPipePath(t)
			verifier, err := NewStrictPeerVerifier(tc.policy)
			if err != nil {
				t.Fatalf("NewStrictPeerVerifier: %v", err)
			}

			rejectCh := make(chan error, 1)
			srv, err := NewServer(ServerConfig{
				PipePath: pipePath,
				Verifier: verifier,
				OnPeerRejected: func(err error) {
					select {
					case rejectCh <- err:
					default:
					}
				},
				Handler: func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
					return vmproto.IsRunningResult{Running: true}, nil
				},
			})
			if err != nil {
				t.Fatalf("NewServer: %v", err)
			}
			if err := srv.Listen(); err != nil {
				t.Fatalf("Listen: %v", err)
			}

			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()

			done := make(chan error, 1)
			go func() { done <- srv.Serve(ctx) }()
			defer func() {
				cancel()
				<-done
			}()

			conn, err := winio.DialPipeContext(ctx, pipePath)
			if err != nil {
				t.Fatalf("DialPipeContext: %v", err)
			}
			client := vmproto.NewPeer(conn, nil, nil)
			go func() { _ = client.Serve(ctx) }()
			defer client.Close()

			var res vmproto.IsRunningResult
			callErr := client.Call(ctx, vmproto.MethodIsRunning, nil, &res)
			if callErr == nil {
				t.Fatalf("expected RPC call from unauthorized peer to fail")
			}

			select {
			case rejErr := <-rejectCh:
				if !errors.Is(rejErr, ErrUnauthorizedPeer) {
					t.Fatalf("rejection error = %v, want ErrUnauthorizedPeer", rejErr)
				}
			case <-ctx.Done():
				t.Fatal("timed out waiting for peer rejection callback")
			}
			if srv.RejectedCount() != 1 {
				t.Fatalf("RejectedCount() = %d, want 1", srv.RejectedCount())
			}
		})
	}
}

func TestControlEventsNeverDroppedUnderStdoutFlood(t *testing.T) {
	// 1. Direct queue test on a paused/stalled clientSession (no writer running yet).
	sess := &clientSession{
		id:          1,
		queueNotify: make(chan struct{}, 1),
	}
	sess.setSubscription(nil) // subscribe to all events

	// Flood well beyond subscriberQueueSize (256) with high-throughput stdout chunks.
	for i := 0; i < subscriberQueueSize*4; i++ {
		sess.enqueueEvent(vmproto.EventStdout, vmproto.OutputEvent{
			ProcessID: "proc-flood",
			Data:      "chunk\n",
		})
	}

	// Enqueue all 3 critical control events while data queue is completely saturated.
	sess.enqueueEvent(vmproto.EventFSDeleteBlocked, vmproto.FSDeleteBlockedEvent{
		ShareName: "workspace",
		Path:      "important.txt",
		Operation: "unlink",
		Mode:      vmproto.MountModeRW,
	})
	sess.enqueueEvent(vmproto.EventExit, vmproto.ExitEvent{
		ProcessID: "proc-flood",
		ExitCode:  0,
	})
	sess.enqueueEvent(vmproto.EventVMStateChanged, vmproto.VMStateChangedEvent{
		State: vmproto.VMStateRunning,
	})

	// Drain the queue and assert bounded stdout count + zero control event drops + FIFO ordering.
	stdoutCount := 0
	var ctrlSeen []string
	for {
		ev, ok := sess.popEvent()
		if !ok {
			break
		}
		if ev.name == vmproto.EventStdout {
			stdoutCount++
		} else {
			ctrlSeen = append(ctrlSeen, ev.name)
		}
	}

	if stdoutCount != subscriberQueueSize {
		t.Fatalf("buffered stdout count = %d, want %d (capped under saturation)", stdoutCount, subscriberQueueSize)
	}
	wantCtrl := []string{
		vmproto.EventFSDeleteBlocked,
		vmproto.EventExit,
		vmproto.EventVMStateChanged,
	}
	if len(ctrlSeen) != len(wantCtrl) {
		t.Fatalf("control events seen = %v, want %v", ctrlSeen, wantCtrl)
	}
	for i := range wantCtrl {
		if ctrlSeen[i] != wantCtrl[i] {
			t.Fatalf("control event[%d] = %q, want %q (full=%v)", i, ctrlSeen[i], wantCtrl[i], ctrlSeen)
		}
	}

	// 2. End-to-end Named Pipe flood test verifying live broadcast delivers exit/fs_delete_blocked/vm_state_changed.
	pipePath := uniqueTestPipePath(t)
	srv, err := NewServer(ServerConfig{
		PipePath:       pipePath,
		AllowAnyClient: true,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if err := srv.Listen(); err != nil {
		t.Fatalf("Listen: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srvDone := make(chan error, 1)
	go func() { srvDone <- srv.Serve(ctx) }()
	defer func() {
		cancel()
		<-srvDone
	}()

	conn, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		t.Fatalf("DialPipeContext: %v", err)
	}

	ctrlCh := make(chan string, 16)
	client := vmproto.NewPeer(conn, nil, func(event string, _ json.RawMessage) {
		if isControlEvent(event) {
			ctrlCh <- event
		}
	})
	go func() { _ = client.Serve(ctx) }()
	defer client.Close()

	var subRes vmproto.SubscribeEventsResult
	if err := client.Call(ctx, vmproto.MethodSubscribeEvents, vmproto.SubscribeEventsParams{}, &subRes); err != nil || !subRes.Subscribed {
		t.Fatalf("subscribeEvents failed: res=%+v err=%v", subRes, err)
	}

	for i := 0; i < 600; i++ {
		srv.BroadcastEvent(vmproto.EventStdout, vmproto.OutputEvent{ProcessID: "p-flood", Data: "line\n"})
	}
	srv.BroadcastEvent(vmproto.EventFSDeleteBlocked, vmproto.FSDeleteBlockedEvent{ShareName: "ws", Path: "a.txt", Operation: "unlink", Mode: vmproto.MountModeRW})
	srv.BroadcastEvent(vmproto.EventExit, vmproto.ExitEvent{ProcessID: "p-flood", ExitCode: 0})
	srv.BroadcastEvent(vmproto.EventVMStateChanged, vmproto.VMStateChangedEvent{State: vmproto.VMStateRunning})

	got := make([]string, 0, 3)
	for len(got) < 3 {
		select {
		case ev := <-ctrlCh:
			got = append(got, ev)
		case <-ctx.Done():
			t.Fatalf("timed out waiting for control events under stdout flood; received %v", got)
		}
	}
	for i := range wantCtrl {
		if got[i] != wantCtrl[i] {
			t.Fatalf("live pipe control event[%d] = %q, want %q (full=%v)", i, got[i], wantCtrl[i], got)
		}
	}
}
