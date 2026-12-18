package dialer_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/pty"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type mockSSHOptions struct {
	password         string
	allowedPubKey    ssh.PublicKey
	requireOTP       string
	allowForwarding  bool
	dropKeepalive    atomic.Bool
	lastCols         atomic.Int32
	lastRows         atomic.Int32
	ptyResizeSeen    chan struct{}
	sendOSC7OnShell  string
}

type mockSSHServer struct {
	ln      net.Listener
	host    string
	port    int
	hostKey ssh.Signer
	opts    *mockSSHOptions
	mu      sync.Mutex
	conns   map[net.Conn]struct{}
	wg      sync.WaitGroup
}

func startMockSSHServer(t *testing.T, opts *mockSSHOptions) *mockSSHServer {
	t.Helper()
	if opts == nil {
		opts = &mockSSHOptions{}
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}

	cfg := &ssh.ServerConfig{}
	if opts.password != "" {
		cfg.PasswordCallback = func(_ ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == opts.password {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("bad password")
		}
	}
	if opts.allowedPubKey != nil {
		cfg.PublicKeyCallback = func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if bytes.Equal(key.Marshal(), opts.allowedPubKey.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unknown public key")
		}
	}
	if opts.requireOTP != "" {
		cfg.KeyboardInteractiveCallback = func(_ ssh.ConnMetadata, challenge ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			ans, err := challenge("2FA", "Enter your authenticator TOTP code", []string{"Verification code (OTP): "}, []bool{false})
			if err != nil || len(ans) != 1 || ans[0] != opts.requireOTP {
				return nil, fmt.Errorf("invalid OTP")
			}
			return &ssh.Permissions{}, nil
		}
	}
	cfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	tcpAddr := ln.Addr().(*net.TCPAddr)
	srv := &mockSSHServer{
		ln:      ln,
		host:    "127.0.0.1",
		port:    tcpAddr.Port,
		hostKey: hostSigner,
		opts:    opts,
		conns:   make(map[net.Conn]struct{}),
	}

	srv.wg.Add(1)
	go func() {
		defer srv.wg.Done()
		for {
			raw, err := ln.Accept()
			if err != nil {
				return
			}
			srv.mu.Lock()
			srv.conns[raw] = struct{}{}
			srv.mu.Unlock()
			srv.wg.Add(1)
			go func(c net.Conn) {
				defer func() {
					srv.mu.Lock()
					delete(srv.conns, c)
					srv.mu.Unlock()
					srv.wg.Done()
				}()
				srv.handleConn(c, cfg)
			}(raw)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		srv.mu.Lock()
		for c := range srv.conns {
			_ = c.Close()
		}
		srv.mu.Unlock()
		srv.wg.Wait()
	})
	return srv
}

func (s *mockSSHServer) handleConn(raw net.Conn, cfg *ssh.ServerConfig) {
	sConn, chans, reqs, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		_ = raw.Close()
		return
	}
	defer sConn.Close()

	go func() {
		for req := range reqs {
			if req.Type == "keepalive@openssh.com" {
				if s.opts.dropKeepalive.Load() {
					if req.WantReply {
						_ = req.Reply(false, nil)
					}
					_ = sConn.Close()
					return
				}
				if req.WantReply {
					_ = req.Reply(true, nil)
				}
				continue
			}
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}()

	for newCh := range chans {
		switch newCh.ChannelType() {
		case "direct-tcpip":
			if !s.opts.allowForwarding {
				_ = newCh.Reject(ssh.Prohibited, "forwarding disabled")
				continue
			}
			var payload struct {
				DestAddr   string
				DestPort   uint32
				OriginAddr string
				OriginPort uint32
			}
			if err := ssh.Unmarshal(newCh.ExtraData(), &payload); err != nil {
				_ = newCh.Reject(ssh.ConnectionFailed, "bad payload")
				continue
			}
			dst, err := net.DialTimeout("tcp", net.JoinHostPort(payload.DestAddr, strconv.Itoa(int(payload.DestPort))), 5*time.Second)
			if err != nil {
				_ = newCh.Reject(ssh.ConnectionFailed, err.Error())
				continue
			}
			ch, reqCh, err := newCh.Accept()
			if err != nil {
				_ = dst.Close()
				continue
			}
			go ssh.DiscardRequests(reqCh)
			go func() {
				defer ch.Close()
				defer dst.Close()
				var copyWG sync.WaitGroup
				copyWG.Add(2)
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(dst, ch)
					_ = dst.Close()
				}()
				go func() {
					defer copyWG.Done()
					_, _ = io.Copy(ch, dst)
					_ = ch.Close()
				}()
				copyWG.Wait()
			}()

		case "session":
			ch, reqCh, err := newCh.Accept()
			if err != nil {
				continue
			}
			go s.handleSession(ch, reqCh)

		default:
			_ = newCh.Reject(ssh.UnknownChannelType, "unknown")
		}
	}
}

func (s *mockSSHServer) handleSession(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	for req := range reqs {
		switch req.Type {
		case "pty-req":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "window-change":
			if len(req.Payload) >= 8 {
				cols := binary.BigEndian.Uint32(req.Payload[0:4])
				rows := binary.BigEndian.Uint32(req.Payload[4:8])
				s.opts.lastCols.Store(int32(cols))
				s.opts.lastRows.Store(int32(rows))
				if s.opts.ptyResizeSeen != nil {
					select {
					case s.opts.ptyResizeSeen <- struct{}{}:
					default:
					}
				}
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "shell":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			go func() {
				defer ch.Close()
				if s.opts.sendOSC7OnShell != "" {
					_, _ = fmt.Fprintf(ch, "\x1b]7;file://mockhost%s\x07", s.opts.sendOSC7OnShell)
				}
				sc := bufio.NewScanner(ch)
				for sc.Scan() {
					line := sc.Text()
					if line == "exit" {
						_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{Status: 0}))
						return
					}
					_, _ = fmt.Fprintf(ch, "echo:%s\n", line)
				}
			}()
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

func setupDialerEnv(t *testing.T, opts dialer.Options) (*store.Store, *vault.Envelope, *knownhosts.Verifier, *dialer.HostConnectionManager) {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	env := vault.NewEnvelope()
	dek := make([]byte, vault.DEKSize)
	_, _ = rand.Read(dek)
	if err := env.Unlock(dek); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(env.Lock)

	kh := knownhosts.NewVerifier(st, knownhosts.WithPromptTimeout(5*time.Second))
	bus := eventbus.New()
	mgr := dialer.NewManager(st, env, kh, bus, opts)
	t.Cleanup(mgr.Close)
	return st, env, kh, mgr
}

func saveTestHost(t *testing.T, st *store.Store, env *vault.Envelope, h store.SSHHost, secret *types.SecretPayload) {
	t.Helper()
	if secret != nil && secret.HasAny() {
		raw, err := json.Marshal(secret)
		if err != nil {
			t.Fatal(err)
		}
		ct, err := env.Encrypt(vault.RecordAAD("ssh_hosts", h.ID), raw)
		if err != nil {
			t.Fatal(err)
		}
		h.SecretCiphertext = ct
	}
	if err := st.UpsertSSHHost(context.Background(), h, false); err != nil {
		t.Fatal(err)
	}
}

func TestPTYHandshakeReceivesDecisionAfterEarlyResizeAndInput(t *testing.T) {
	opts := &mockSSHOptions{password: "test", ptyResizeSeen: make(chan struct{}, 1)}
	srv := startMockSSHServer(t, opts)
	st, env, kh, mgr := setupDialerEnv(t, dialer.Options{})
	saveTestHost(t, st, env, store.SSHHost{
		ID: "first", Host: srv.host, Port: srv.port, Username: "alice",
		AuthType: "password", VerifyHostKey: true,
	}, &types.SecretPayload{Password: opts.password})

	hub := stream.NewWSHub(pty.NewManager(mgr), kh, mgr)
	kh.SetPromptEmitter(hub.BroadcastHostKeyPrompt)
	ws := httptest.NewServer(http.HandlerFunc(hub.HandleWS))
	defer ws.Close()
	defer hub.Close()
	url := "ws" + strings.TrimPrefix(ws.URL, "http")
	lease, err := hub.IssueStreamLease("", url)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, url+"?token="+lease.StreamToken, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	send := func(frame types.WsClientFrame) {
		t.Helper()
		if err := wsjson.Write(ctx, conn, frame); err != nil {
			t.Fatal(err)
		}
	}
	read := func(op string) types.WsServerFrame {
		t.Helper()
		var frame types.WsServerFrame
		if err := wsjson.Read(ctx, conn, &frame); err != nil {
			t.Fatalf("waiting for %s: %v", op, err)
		}
		if frame.Op != op {
			t.Fatalf("expected %s, got %s (%s)", op, frame.Op, frame.Code)
		}
		return frame
	}

	// Initial layout sends resize before the user can confirm the host key.
	send(types.WsClientFrame{Op: "pty.open", ReqID: "p", HostID: "first"})
	send(types.WsClientFrame{Op: "pty.resize", ReqID: "p", Cols: 80, Rows: 24})
	send(types.WsClientFrame{Op: "pty.resize", ReqID: "p", Cols: 120, Rows: 36})
	for _, text := range []string{"a", "b\n"} {
		send(types.WsClientFrame{Op: "pty.in", ReqID: "p", DataBase64: base64.StdEncoding.EncodeToString([]byte(text))})
	}
	prompt := read("hostkey.prompt")
	send(types.WsClientFrame{Op: "hostkey.decide", PromptID: prompt.PromptID, Decision: knownhosts.DecisionAcceptOnce})
	read("pty.opened")
	data, err := base64.StdEncoding.DecodeString(read("pty.out").DataBase64)
	if err != nil || string(data) != "echo:ab\n" {
		t.Fatalf("unexpected echo %q, err=%v", data, err)
	}
	select {
	case <-opts.ptyResizeSeen:
		if opts.lastCols.Load() != 120 || opts.lastRows.Load() != 36 {
			t.Fatal("latest PTY size not applied")
		}
	case <-ctx.Done():
		t.Fatal("missing PTY resize")
	}
}

func TestDirectConnectReuseAndPTYRoundtripWithOSC7(t *testing.T) {
	resizeSeen := make(chan struct{}, 2)
	srvOpts := &mockSSHOptions{
		password:        "s3cr3t",
		ptyResizeSeen:   resizeSeen,
		sendOSC7OnShell: "/var/log/nginx",
	}
	srv := startMockSSHServer(t, srvOpts)

	st, env, kh, mgr := setupDialerEnv(t, dialer.Options{})
	kh.SetPromptEmitter(func(p types.HostKeyPrompt) {
		_ = kh.Decide(p.PromptID, knownhosts.DecisionAcceptSave)
	})

	saveTestHost(t, st, env, store.SSHHost{
		ID:            "host-direct",
		Title:         "Direct",
		Host:          srv.host,
		Port:          srv.port,
		Username:      "alice",
		AuthType:      "password",
		VerifyHostKey: true,
	}, &types.SecretPayload{Password: "s3cr3t"})

	ctx := context.Background()
	mc1, rel1, err := mgr.Acquire(ctx, "host-direct")
	if err != nil {
		t.Fatalf("Acquire #1: %v", err)
	}
	mc2, rel2, err := mgr.Acquire(ctx, "host-direct")
	if err != nil {
		t.Fatalf("Acquire #2: %v", err)
	}
	if mc1 != mc2 {
		t.Fatal("expected ref-counted connection reuse to return identical ManagedConn")
	}
	rel1()
	rel2()

	// PTY roundtrip: open, receive OSC 7 CWD, write input, read echo, resize, exit.
	ptyMgr := pty.NewManager(mgr)
	defer ptyMgr.CloseAll()

	outCh := make(chan string, 16)
	oscCh := make(chan types.OscEvent, 4)
	exitCh := make(chan int, 1)

	info, err := ptyMgr.Open(ctx, types.PTYOpenRequest{
		SessionID: "sess-1",
		HostID:    "host-direct",
		Cols:      100,
		Rows:      30,
	}, types.PTYCallbacks{
		OnOutput: func(data []byte) { outCh <- string(data) },
		OnOSC:    func(ev types.OscEvent) { oscCh <- ev },
		OnExit:   func(code int, _ string) { exitCh <- code },
	})
	if err != nil {
		t.Fatalf("PTY Open: %v", err)
	}
	if info.SessionID != "sess-1" {
		t.Fatalf("unexpected PTYOpenInfo: %+v", info)
	}

	select {
	case ev := <-oscCh:
		if ev.Kind != "cwd" || ev.CWD != "/var/log/nginx" {
			t.Fatalf("unexpected OSC 7 event: %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for OSC 7 CWD event")
	}

	if err := ptyMgr.Resize("sess-1", 132, 42); err != nil {
		t.Fatalf("Resize: %v", err)
	}
	select {
	case <-resizeSeen:
		if srvOpts.lastCols.Load() != 132 || srvOpts.lastRows.Load() != 42 {
			t.Fatalf("unexpected resize dims: %dx%d", srvOpts.lastCols.Load(), srvOpts.lastRows.Load())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for window-change on server")
	}

	if err := ptyMgr.WriteInput("sess-1", []byte("hello-navis\n")); err != nil {
		t.Fatalf("WriteInput: %v", err)
	}
	gotEcho := false
	deadline := time.After(3 * time.Second)
	for !gotEcho {
		select {
		case chunk := <-outCh:
			if strings.Contains(chunk, "echo:hello-navis") {
				gotEcho = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for PTY echo output")
		}
	}

	_ = ptyMgr.WriteInput("sess-1", []byte("exit\n"))
	select {
	case code := <-exitCh:
		if code != 0 {
			t.Fatalf("expected exit code 0, got %d", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for PTY exit")
	}
}

func TestTwoHopProxyJumpAndLoopRejection(t *testing.T) {
	bastion1 := startMockSSHServer(t, &mockSSHOptions{password: "p1", allowForwarding: true})
	bastion2 := startMockSSHServer(t, &mockSSHOptions{password: "p2", allowForwarding: true})
	target := startMockSSHServer(t, &mockSSHOptions{password: "p3"})

	st, env, kh, mgr := setupDialerEnv(t, dialer.Options{})
	var promptedHosts []string
	var mu sync.Mutex
	kh.SetPromptEmitter(func(p types.HostKeyPrompt) {
		mu.Lock()
		promptedHosts = append(promptedHosts, p.HostPort)
		mu.Unlock()
		_ = kh.Decide(p.PromptID, knownhosts.DecisionAcceptSave)
	})

	saveTestHost(t, st, env, store.SSHHost{
		ID: "b1", Title: "Bastion 1", Host: bastion1.host, Port: bastion1.port,
		Username: "ops", AuthType: "password", VerifyHostKey: true,
	}, &types.SecretPayload{Password: "p1"})

	b1Jump, _ := json.Marshal([]types.ProxyJumpHop{{HostID: "b1"}})
	saveTestHost(t, st, env, store.SSHHost{
		ID: "b2", Title: "Bastion 2", Host: bastion2.host, Port: bastion2.port,
		Username: "ops", AuthType: "password", VerifyHostKey: true, ProxyJumpChainJSON: b1Jump,
	}, &types.SecretPayload{Password: "p2"})

	b2Jump, _ := json.Marshal([]types.ProxyJumpHop{{HostID: "b2"}})
	saveTestHost(t, st, env, store.SSHHost{
		ID: "target", Title: "Target", Host: target.host, Port: target.port,
		Username: "ops", AuthType: "password", VerifyHostKey: true, ProxyJumpChainJSON: b2Jump,
	}, &types.SecretPayload{Password: "p3"})

	mc, release, err := mgr.Acquire(context.Background(), "target")
	if err != nil {
		t.Fatalf("2-hop ProxyJump Acquire failed: %v", err)
	}
	defer release()
	if mc.HopCount != 2 {
		t.Fatalf("expected HopCount=2, got %d", mc.HopCount)
	}
	mu.Lock()
	promptCount := len(promptedHosts)
	mu.Unlock()
	if promptCount != 3 {
		t.Fatalf("expected per-hop hostkey verification for all 3 hops (b1, b2, target), got %d: %v", promptCount, promptedHosts)
	}

	// Cycle detection: loopA -> loopB -> loopA MUST be rejected before dialing.
	jumpToB, _ := json.Marshal([]types.ProxyJumpHop{{HostID: "loopB"}})
	jumpToA, _ := json.Marshal([]types.ProxyJumpHop{{HostID: "loopA"}})
	saveTestHost(t, st, env, store.SSHHost{
		ID: "loopA", Title: "LoopA", Host: "127.0.0.1", Port: 22, ProxyJumpChainJSON: jumpToB,
	}, nil)
	saveTestHost(t, st, env, store.SSHHost{
		ID: "loopB", Title: "LoopB", Host: "127.0.0.1", Port: 22, ProxyJumpChainJSON: jumpToA,
	}, nil)

	if _, _, err := mgr.Acquire(context.Background(), "loopA"); err == nil {
		t.Fatal("expected ProxyJump cycle error")
	} else if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeInvalid || !strings.Contains(se.Message, "cycle") {
		t.Fatalf("expected INVALID cycle error, got %v", err)
	}

	// >20 hops rejection.
	var prevID string
	for i := 0; i <= 21; i++ {
		id := fmt.Sprintf("chain-%d", i)
		var jp []byte
		if prevID != "" {
			jp, _ = json.Marshal([]types.ProxyJumpHop{{HostID: prevID}})
		}
		saveTestHost(t, st, env, store.SSHHost{
			ID: id, Title: id, Host: "127.0.0.1", Port: 22, ProxyJumpChainJSON: jp,
		}, nil)
		prevID = id
	}
	if _, _, err := mgr.Acquire(context.Background(), prevID); err == nil {
		t.Fatal("expected >20 hops rejection")
	} else if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeInvalid {
		t.Fatalf("expected INVALID error for >20 hops, got %v", err)
	}
}

func Test2FAOTPGuardAndHandshakeTimeoutPause(t *testing.T) {
	if !dialer.IsOTPPrompt("", "", []string{"请输入动态口令:"}) ||
		!dialer.IsOTPPrompt("", "Authenticator code", []string{"Code:"}) ||
		!dialer.IsOTPPrompt("", "", []string{"Enter OTP:"}) ||
		dialer.IsOTPPrompt("", "", []string{"Password:"}) {
		t.Fatal("OTP regex guard classification mismatch")
	}

	srv := startMockSSHServer(t, &mockSSHOptions{requireOTP: "654321"})

	// Short handshake timeout (300ms): both hostkey and 2FA wait 450ms to PROVE timer pauses!
	st, env, kh, mgr := setupDialerEnv(t, dialer.Options{
		HandshakeTimeout: 300 * time.Millisecond,
	})

	hkPrompted := atomic.Bool{}
	kh.SetPromptEmitter(func(p types.HostKeyPrompt) {
		hkPrompted.Store(true)
		go func() {
			time.Sleep(450 * time.Millisecond)
			_ = kh.Decide(p.PromptID, knownhosts.DecisionAcceptSave)
		}()
	})

	otpPrompted := atomic.Bool{}
	mgr.SetAuth2FAEmitter(func(p types.Auth2FAPrompt) {
		otpPrompted.Store(true)
		go func() {
			time.Sleep(450 * time.Millisecond)
			_ = mgr.Reply2FA(p.PromptID, []string{"654321"}, false)
		}()
	})

	// Configure a static password too so we PROVE OTP regex prevents autofilling password!
	saveTestHost(t, st, env, store.SSHHost{
		ID: "host-2fa", Title: "2FA Host", Host: srv.host, Port: srv.port,
		Username: "bob", AuthType: "password", VerifyHostKey: true,
	}, &types.SecretPayload{Password: "static-password-must-not-autofill"})

	mc, release, err := mgr.Acquire(context.Background(), "host-2fa")
	if err != nil {
		t.Fatalf("expected paused hostkey + 2FA handshake to succeed, got %v", err)
	}
	defer release()
	if !hkPrompted.Load() || !otpPrompted.Load() || mc == nil {
		t.Fatalf("expected both hostkey (%v) and OTP 2FA (%v) prompts to fire", hkPrompted.Load(), otpPrompted.Load())
	}
}

func TestKeepaliveDisconnectTestConnectionPingAndHTTPProxy(t *testing.T) {
	srvOpts := &mockSSHOptions{password: "pw"}
	srv := startMockSSHServer(t, srvOpts)

	// Start in-process HTTP CONNECT proxy.
	proxyLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer proxyLn.Close()
	var proxyHits atomic.Int32
	go func() {
		for {
			c, err := proxyLn.Accept()
			if err != nil {
				return
			}
			go func(client net.Conn) {
				defer client.Close()
				br := bufio.NewReader(client)
				req, err := http.ReadRequest(br)
				if err != nil || req.Method != http.MethodConnect {
					return
				}
				proxyHits.Add(1)
				dst, err := net.DialTimeout("tcp", req.Host, 3*time.Second)
				if err != nil {
					_, _ = client.Write([]byte("HTTP/1.1 502 Bad Gateway\r\n\r\n"))
					return
				}
				defer dst.Close()
				_, _ = client.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
				var wg sync.WaitGroup
				wg.Add(2)
				go func() { defer wg.Done(); _, _ = io.Copy(dst, br) }()
				go func() { defer wg.Done(); _, _ = io.Copy(client, dst) }()
				wg.Wait()
			}(c)
		}
	}()

	st, env, kh, mgr := setupDialerEnv(t, dialer.Options{
		KeepaliveInterval: 60 * time.Millisecond,
		KeepaliveCountMax: 1,
	})
	kh.SetPromptEmitter(func(p types.HostKeyPrompt) {
		_ = kh.Decide(p.PromptID, knownhosts.DecisionAcceptOnce)
	})

	proxyURL := "http://" + proxyLn.Addr().String()
	saveTestHost(t, st, env, store.SSHHost{
		ID: "host-proxy", Title: "Proxied", Host: srv.host, Port: srv.port,
		Username: "ops", AuthType: "password", ProxyURL: proxyURL, DisableProxy: false, VerifyHostKey: false,
	}, &types.SecretPayload{Password: "pw"})

	// TestConnection via HTTP CONNECT proxy.
	res := mgr.TestConnection(context.Background(), dialer.TestConnectionInput{HostID: "host-proxy"})
	if !res.OK || proxyHits.Load() == 0 {
		t.Fatalf("expected TestConnection via HTTP CONNECT proxy to succeed: %+v hits=%d", res, proxyHits.Load())
	}

	// PingHosts.
	pings, err := mgr.PingHosts(context.Background(), []string{"host-proxy"})
	if err != nil || len(pings) != 1 || !pings[0].Reachable {
		t.Fatalf("unexpected PingHosts: %+v err=%v", pings, err)
	}

	// Keepalive drop detection.
	_, release, err := mgr.Acquire(context.Background(), "host-proxy")
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	defer release()
	srvOpts.dropKeepalive.Store(true)

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if mgr.GetHostState("host-proxy").Status == types.HostStatusUnreachable {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if got := mgr.GetHostState("host-proxy").Status; got != types.HostStatusUnreachable {
		t.Fatalf("expected keepalive failure to mark host unreachable, got %q", got)
	}

	// ReestablishAll resets active connections cleanly.
	mgr.ReestablishAll()
}

func TestGenerateKeyPairEd25519AndRSA4096(t *testing.T) {
	privPEM, pubLine, shaFP, md5FP, alg, err := dialer.GenerateKeyPair("ed25519", "navis@test", "pass123")
	if err != nil {
		t.Fatalf("GenerateKeyPair ed25519: %v", err)
	}
	if alg != "ed25519" || !strings.HasPrefix(pubLine, "ssh-ed25519 ") || !strings.HasPrefix(shaFP, "SHA256:") || md5FP == "" {
		t.Fatalf("unexpected ed25519 outputs: alg=%s pub=%q sha=%q md5=%q", alg, pubLine, shaFP, md5FP)
	}
	if _, err := ssh.ParsePrivateKey(privPEM); err == nil {
		t.Fatal("expected passphrase-protected PEM to fail without passphrase")
	}
	if _, err := ssh.ParsePrivateKeyWithPassphrase(privPEM, []byte("pass123")); err != nil {
		t.Fatalf("ParsePrivateKeyWithPassphrase failed: %v", err)
	}
	vault.Zeroize(privPEM)

	rsaPEM, rsaPub, _, _, rsaAlg, err := dialer.GenerateKeyPair("rsa4096", "navis@rsa", "")
	if err != nil {
		t.Fatalf("GenerateKeyPair rsa4096: %v", err)
	}
	if rsaAlg != "rsa4096" || !strings.HasPrefix(rsaPub, "ssh-rsa ") {
		t.Fatalf("unexpected rsa4096 outputs: alg=%s pub=%q", rsaAlg, rsaPub)
	}
	if _, err := ssh.ParsePrivateKey(rsaPEM); err != nil {
		t.Fatalf("ParsePrivateKey RSA-4096 failed: %v", err)
	}
	vault.Zeroize(rsaPEM)
}
