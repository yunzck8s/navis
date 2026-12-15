package stream

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

type fakePTYManager struct {
	mu      sync.Mutex
	cbs     map[string]types.PTYCallbacks
	written map[string][]byte
	resized map[string][2]int
	closed  map[string]bool
}

func newFakePTYManager() *fakePTYManager {
	return &fakePTYManager{
		cbs:     make(map[string]types.PTYCallbacks),
		written: make(map[string][]byte),
		resized: make(map[string][2]int),
		closed:  make(map[string]bool),
	}
}

func (f *fakePTYManager) Open(_ context.Context, req types.PTYOpenRequest, cb types.PTYCallbacks) (types.PTYOpenInfo, error) {
	f.mu.Lock()
	f.cbs[req.SessionID] = cb
	f.mu.Unlock()
	return types.PTYOpenInfo{
		SessionID:      req.SessionID,
		HostID:         req.HostID,
		AgentForwarded: true,
	}, nil
}

func (f *fakePTYManager) WriteInput(sessionID string, data []byte) error {
	f.mu.Lock()
	f.written[sessionID] = append(f.written[sessionID], data...)
	cb := f.cbs[sessionID]
	f.mu.Unlock()
	if cb.OnOutput != nil {
		cb.OnOutput(append([]byte("out:"), data...))
	}
	if cb.OnOSC != nil {
		cb.OnOSC(types.OscEvent{Kind: "cwd", CWD: "/etc"})
	}
	return nil
}

func (f *fakePTYManager) Resize(sessionID string, cols, rows int) error {
	f.mu.Lock()
	f.resized[sessionID] = [2]int{cols, rows}
	f.mu.Unlock()
	return nil
}

func (f *fakePTYManager) CloseSession(sessionID string) error {
	f.mu.Lock()
	f.closed[sessionID] = true
	cb := f.cbs[sessionID]
	delete(f.cbs, sessionID)
	f.mu.Unlock()
	if cb.OnExit != nil {
		cb.OnExit(0, "closed")
	}
	return nil
}

func (f *fakePTYManager) CloseAll() {}

type fakePromptDecider struct {
	mu          sync.Mutex
	hkDecisions map[string]string
	faReplies   map[string][]string
}

func (f *fakePromptDecider) Decide(promptID, decision string) error {
	f.mu.Lock()
	f.hkDecisions[promptID] = decision
	f.mu.Unlock()
	return nil
}

func (f *fakePromptDecider) Reply2FA(promptID string, answers []string, _ bool) error {
	f.mu.Lock()
	f.faReplies[promptID] = answers
	f.mu.Unlock()
	return nil
}

func readWSFrame(t *testing.T, ctx context.Context, conn *websocket.Conn) types.WsServerFrame {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("conn.Read: %v", err)
	}
	var frame types.WsServerFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("unmarshal frame: %v (%s)", err, data)
	}
	return frame
}

func writeWSFrame(t *testing.T, ctx context.Context, conn *websocket.Conn, frame types.WsClientFrame) {
	t.Helper()
	raw, err := json.Marshal(frame)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("conn.Write: %v", err)
	}
}

func TestWSHubOriginSingleUseTokenAuthRefreshAndMultiplexing(t *testing.T) {
	ptyMgr := newFakePTYManager()
	decider := &fakePromptDecider{
		hkDecisions: make(map[string]string),
		faReplies:   make(map[string][]string),
	}
	hub := NewWSHub(ptyMgr, decider, decider, WithLeaseTTL(400*time.Millisecond))
	defer hub.Close()

	srv := httptest.NewServer(http.HandlerFunc(hub.HandleWS))
	defer srv.Close()
	wsBase := "ws" + strings.TrimPrefix(srv.URL, "http")

	lease1, err := hub.IssueStreamLease("host-a", wsBase)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Evil origin MUST be rejected with 403 Forbidden (and token not consumed yet).
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, resp, err := websocket.Dial(ctx, wsBase+"?token="+lease1.StreamToken, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"https://evil.example.com"}},
	})
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted origin, got err=%v resp=%v", err, resp)
	}

	// 2. Valid connection with loopback origin succeeds.
	conn, _, err := websocket.Dial(ctx, wsBase+"?token="+lease1.StreamToken, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"http://127.0.0.1:5173"}},
	})
	if err != nil {
		t.Fatalf("websocket.Dial failed: %v", err)
	}
	defer conn.CloseNow()

	// 3. Replaying single-use streamToken MUST return 401 Unauthorized.
	_, resp2, err := websocket.Dial(ctx, wsBase+"?token="+lease1.StreamToken, nil)
	if err == nil || resp2 == nil || resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on single-use token replay, got err=%v resp=%v", err, resp2)
	}

	// 4. auth.refresh extends TTL past initial 400ms.
	lease2, err := hub.IssueStreamLease("host-a", wsBase)
	if err != nil {
		t.Fatal(err)
	}
	writeWSFrame(t, ctx, conn, types.WsClientFrame{
		Op:          "auth.refresh",
		ReqID:       "r-auth",
		StreamToken: lease2.StreamToken,
	})
	refreshed := readWSFrame(t, ctx, conn)
	if refreshed.Op != "auth.refreshed" || refreshed.ReqID != "r-auth" || refreshed.ExpiresAt == "" {
		t.Fatalf("unexpected auth.refreshed frame: %+v", refreshed)
	}

	// 5. Scope enforcement: requesting another hostId is denied.
	writeWSFrame(t, ctx, conn, types.WsClientFrame{
		Op:     "pty.open",
		ReqID:  "bad-scope",
		HostID: "host-other",
	})
	scopeErr := readWSFrame(t, ctx, conn)
	if scopeErr.Op != "ssh.error" || scopeErr.Code != types.ErrCodePermissionDenied {
		t.Fatalf("expected PERMISSION_DENIED for out-of-scope hostId, got %+v", scopeErr)
	}

	// 6. PTY open, input, output + OSC 7, resize, close.
	writeWSFrame(t, ctx, conn, types.WsClientFrame{
		Op:     "pty.open",
		ReqID:  "p1",
		HostID: "host-a",
		Cols:   80,
		Rows:   24,
	})
	opened := readWSFrame(t, ctx, conn)
	if opened.Op != "pty.opened" || !opened.AgentForwarded || opened.HostID != "host-a" {
		t.Fatalf("unexpected pty.opened: %+v", opened)
	}

	writeWSFrame(t, ctx, conn, types.WsClientFrame{
		Op:         "pty.in",
		ReqID:      "p1",
		DataBase64: base64.StdEncoding.EncodeToString([]byte("ls\n")),
	})
	f1 := readWSFrame(t, ctx, conn)
	f2 := readWSFrame(t, ctx, conn)
	gotOut := f1.Op == "pty.out" || f2.Op == "pty.out"
	gotOSC := (f1.Op == "pty.osc" && f1.CWD == "/etc") || (f2.Op == "pty.osc" && f2.CWD == "/etc")
	if !gotOut || !gotOSC {
		t.Fatalf("expected pty.out + pty.osc(/etc), got %+v and %+v", f1, f2)
	}

	// 7. Broadcast hostkey.prompt & auth2fa.prompt and reply via WS.
	hub.BroadcastHostKeyPrompt(types.HostKeyPrompt{
		PromptID: "hk_1", HostID: "host-a", HostPort: "10.0.0.1:22", KeyType: "ssh-ed25519", SHA256: "SHA256:abc", Reason: "first_seen",
	})
	hkFrame := readWSFrame(t, ctx, conn)
	if hkFrame.Op != "hostkey.prompt" || hkFrame.PromptID != "hk_1" {
		t.Fatalf("unexpected hostkey.prompt: %+v", hkFrame)
	}
	writeWSFrame(t, ctx, conn, types.WsClientFrame{Op: "hostkey.decide", PromptID: "hk_1", Decision: "accept_save"})

	hub.BroadcastAuth2FAPrompt(types.Auth2FAPrompt{
		PromptID: "2fa_1", HostID: "host-a", Name: "OTP", Prompts: []types.Auth2FAPromptItem{{Prompt: "Code:", Echo: false}},
	})
	faFrame := readWSFrame(t, ctx, conn)
	if faFrame.Op != "auth2fa.prompt" || faFrame.PromptID != "2fa_1" {
		t.Fatalf("unexpected auth2fa.prompt: %+v", faFrame)
	}
	writeWSFrame(t, ctx, conn, types.WsClientFrame{Op: "auth2fa.reply", PromptID: "2fa_1", Answers: []string{"123456"}})

	// Close PTY cleanly.
	writeWSFrame(t, ctx, conn, types.WsClientFrame{Op: "pty.close", ReqID: "p1"})
	exitFrame := readWSFrame(t, ctx, conn)
	if exitFrame.Op != "pty.exit" {
		t.Fatalf("expected pty.exit, got %+v", exitFrame)
	}

	decider.mu.Lock()
	defer decider.mu.Unlock()
	if decider.hkDecisions["hk_1"] != "accept_save" {
		t.Fatalf("hostkey.decide not forwarded: %+v", decider.hkDecisions)
	}
	if len(decider.faReplies["2fa_1"]) != 1 || decider.faReplies["2fa_1"][0] != "123456" {
		t.Fatalf("auth2fa.reply not forwarded: %+v", decider.faReplies)
	}
}
