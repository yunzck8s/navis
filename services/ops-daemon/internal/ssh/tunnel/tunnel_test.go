package tunnel

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"io"
	"net"
	"strconv"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/pty"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func startEchoServer(t *testing.T) (string, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		wg.Wait()
	})
	ta := ln.Addr().(*net.TCPAddr)
	return ta.IP.String(), ta.Port
}

type mockTunnelSSHServer struct {
	addr  string
	ln    net.Listener
	mu    sync.Mutex
	conns map[net.Conn]struct{}
	lns   []net.Listener
	wg    sync.WaitGroup
}

func startMockTunnelSSHServer(t *testing.T) *mockTunnelSSHServer {
	t.Helper()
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
	srv := &mockTunnelSSHServer{
		addr:  ln.Addr().String(),
		ln:    ln,
		conns: make(map[net.Conn]struct{}),
	}

	srv.wg.Add(1)
	go func() {
		defer srv.wg.Done()
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			srv.mu.Lock()
			srv.conns[nc] = struct{}{}
			srv.mu.Unlock()
			srv.wg.Add(1)
			go func(c net.Conn) {
				defer srv.wg.Done()
				defer func() {
					_ = c.Close()
					srv.mu.Lock()
					delete(srv.conns, c)
					srv.mu.Unlock()
				}()
				sConn, chans, reqs, err := ssh.NewServerConn(c, srvCfg)
				if err != nil {
					return
				}
				defer sConn.Close()

				// Handle tcpip-forward (-R) global requests.
				go func() {
					for req := range reqs {
						if req.Type == "tcpip-forward" {
							var fwd struct {
								Addr string
								Port uint32
							}
							if err := ssh.Unmarshal(req.Payload, &fwd); err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							rln, err := net.Listen("tcp", net.JoinHostPort(fwd.Addr, strconv.Itoa(int(fwd.Port))))
							if err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							srv.mu.Lock()
							srv.lns = append(srv.lns, rln)
							srv.mu.Unlock()
							boundPort := uint32(rln.Addr().(*net.TCPAddr).Port)
							var reply [4]byte
							binary.BigEndian.PutUint32(reply[:], boundPort)
							_ = req.Reply(true, reply[:])

							srv.wg.Add(1)
							go func(listener net.Listener, origAddr string, origPort uint32) {
								defer srv.wg.Done()
								for {
									rc, err := listener.Accept()
									if err != nil {
										return
									}
									go func(inConn net.Conn) {
										defer inConn.Close()
										srcTA := inConn.RemoteAddr().(*net.TCPAddr)
										payload := ssh.Marshal(struct {
											Addr       string
											Port       uint32
											OriginAddr string
											OriginPort uint32
										}{origAddr, origPort, srcTA.IP.String(), uint32(srcTA.Port)})
										ch, chReqs, err := sConn.OpenChannel("forwarded-tcpip", payload)
										if err != nil {
											return
										}
										go ssh.DiscardRequests(chReqs)
										defer ch.Close()
										done := make(chan struct{}, 2)
										go func() { _, _ = io.Copy(ch, inConn); _ = ch.CloseWrite(); done <- struct{}{} }()
										go func() { _, _ = io.Copy(inConn, ch); done <- struct{}{} }()
										<-done
									}(rc)
								}
							}(rln, fwd.Addr, boundPort)
						} else if req.WantReply {
							_ = req.Reply(false, nil)
						}
					}
				}()

				for newChan := range chans {
					switch newChan.ChannelType() {
					case "direct-tcpip":
						var d struct {
							DestAddr   string
							DestPort   uint32
							OriginAddr string
							OriginPort uint32
						}
						if err := ssh.Unmarshal(newChan.ExtraData(), &d); err != nil {
							_ = newChan.Reject(ssh.ConnectionFailed, "bad payload")
							continue
						}
						dst, err := net.DialTimeout("tcp", net.JoinHostPort(d.DestAddr, strconv.Itoa(int(d.DestPort))), 3*time.Second)
						if err != nil {
							_ = newChan.Reject(ssh.ConnectionFailed, err.Error())
							continue
						}
						ch, chReqs, err := newChan.Accept()
						if err != nil {
							_ = dst.Close()
							continue
						}
						go ssh.DiscardRequests(chReqs)
						go func() {
							defer dst.Close()
							defer ch.Close()
							done := make(chan struct{}, 2)
							go func() { _, _ = io.Copy(dst, ch); _ = dst.Close(); done <- struct{}{} }()
							go func() { _, _ = io.Copy(ch, dst); _ = ch.Close(); done <- struct{}{} }()
							<-done
							<-done
						}()
					case "session":
						ch, chReqs, err := newChan.Accept()
						if err != nil {
							continue
						}
						go func() {
							defer ch.Close()
							for req := range chReqs {
								switch req.Type {
								case "pty-req", "shell":
									_ = req.Reply(true, nil)
								default:
									if req.WantReply {
										_ = req.Reply(false, nil)
									}
								}
							}
						}()
					default:
						_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
					}
				}
			}(nc)
		}
	}()

	t.Cleanup(func() {
		_ = ln.Close()
		srv.mu.Lock()
		for _, rln := range srv.lns {
			_ = rln.Close()
		}
		for c := range srv.conns {
			_ = c.Close()
		}
		srv.mu.Unlock()
		srv.wg.Wait()
	})
	return srv
}

type refCountAcquirer struct {
	mu      sync.Mutex
	client  *ssh.Client
	refs    int
}

func (a *refCountAcquirer) Acquire(_ context.Context, hostID string) (*dialer.ManagedConn, func(), error) {
	a.mu.Lock()
	a.refs++
	c := a.client
	a.mu.Unlock()
	return &dialer.ManagedConn{HostID: hostID, Client: c}, func() {
		a.mu.Lock()
		a.refs--
		a.mu.Unlock()
	}, nil
}

func TestLocalRemoteDynamicSOCKS5AndSurvivesPTYClose(t *testing.T) {
	echoHost, echoPort := startEchoServer(t)
	sshSrv := startMockTunnelSSHServer(t)

	cc, err := ssh.Dial("tcp", sshSrv.addr, &ssh.ClientConfig{
		User:            "tester",
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cc.Close()

	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "h1", Title: "Box", Host: "127.0.0.1", Port: 22, Username: "tester", AuthType: "none",
	}, false)

	bus := eventbus.New()
	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	acq := &refCountAcquirer{client: cc}
	mgr := NewManager(st, acq, bus, Options{MinBackoff: 20 * time.Millisecond, MaxBackoff: 100 * time.Millisecond})
	defer mgr.Close()

	ptyMgr := pty.NewManager(acq)
	defer ptyMgr.CloseAll()

	ctx := context.Background()

	// 1. Open interactive PTY session on h1.
	if _, err := ptyMgr.Open(ctx, types.PTYOpenRequest{
		SessionID: "sess-1", HostID: "h1", Cols: 80, Rows: 24,
	}, types.PTYCallbacks{}); err != nil {
		t.Fatalf("PTY Open failed: %v", err)
	}

	// 2. Start Local (-L), Remote (-R), and Dynamic SOCKS5 (-D) tunnels.
	tunnels := []store.SSHTunnel{
		{ID: "tun-L", HostID: "h1", Name: "Local Echo", Direction: "local", LocalAddr: "127.0.0.1", LocalPort: 0, RemoteAddr: echoHost, RemotePort: echoPort, AutoReconnect: true},
		{ID: "tun-R", HostID: "h1", Name: "Remote Echo", Direction: "remote", LocalAddr: echoHost, LocalPort: echoPort, RemoteAddr: "127.0.0.1", RemotePort: 0, AutoReconnect: true},
		{ID: "tun-D", HostID: "h1", Name: "SOCKS5", Direction: "dynamic", LocalAddr: "127.0.0.1", LocalPort: 0, AutoReconnect: true},
	}
	for _, spec := range tunnels {
		if err := st.UpsertSSHTunnel(ctx, spec); err != nil {
			t.Fatal(err)
		}
	}

	vL, err := mgr.StartTunnel(ctx, "tun-L")
	if err != nil || vL.Status != "active" || vL.BoundAddr == "" {
		t.Fatalf("StartTunnel(-L) failed: %+v err=%v", vL, err)
	}
	vR, err := mgr.StartTunnel(ctx, "tun-R")
	if err != nil || vR.Status != "active" || vR.BoundAddr == "" {
		t.Fatalf("StartTunnel(-R) failed: %+v err=%v", vR, err)
	}
	vD, err := mgr.StartTunnel(ctx, "tun-D")
	if err != nil || vD.Status != "active" || vD.BoundAddr == "" {
		t.Fatalf("StartTunnel(-D) failed: %+v err=%v", vD, err)
	}

	// 3. Close interactive PTY tab -> tunnels MUST remain 100% alive!
	_ = ptyMgr.CloseSession("sess-1")
	acq.mu.Lock()
	refsAfterPTYClose := acq.refs
	acq.mu.Unlock()
	if refsAfterPTYClose != 3 {
		t.Fatalf("expected 3 active tunnel SSH refs after closing PTY, got %d", refsAfterPTYClose)
	}

	// Verify -L roundtrip after PTY close.
	assertTCPEcho(t, vL.BoundAddr, "hello-local-tunnel")

	// Verify -R roundtrip after PTY close.
	assertTCPEcho(t, vR.BoundAddr, "hello-remote-tunnel")

	// Verify -D SOCKS5 CONNECT roundtrip (IPv4) after PTY close.
	assertSOCKS5Echo(t, vD.BoundAddr, echoHost, echoPort, "hello-socks5-tunnel")

	// Verify EventBus published ssh.tunnel.state event.
	select {
	case ev := <-evCh:
		if ev.Type != EventSSHTunnelState {
			t.Fatalf("expected %s event, got %s", EventSSHTunnelState, ev.Type)
		}
	case <-time.After(time.Second):
		t.Fatal("expected ssh.tunnel.state EventBus broadcast")
	}

	// Verify ReestablishAll restarts active tunnels cleanly.
	mgr.ReestablishAll()
	views, err := mgr.ListTunnels(ctx, "h1")
	if err != nil || len(views) != 3 {
		t.Fatalf("ListTunnels after ReestablishAll: %+v err=%v", views, err)
	}
	for _, v := range views {
		if v.Status != "active" {
			t.Fatalf("expected tunnel %s active after ReestablishAll, got %s", v.ID, v.Status)
		}
	}
}

func assertTCPEcho(t *testing.T, addr, payload string) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", addr, 3*time.Second)
	if err != nil {
		t.Fatalf("dial %s: %v", addr, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := conn.Write([]byte(payload)); err != nil {
		t.Fatalf("write %s: %v", addr, err)
	}
	buf := make([]byte, len(payload))
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatalf("read %s: %v", addr, err)
	}
	if string(buf) != payload {
		t.Fatalf("echo mismatch on %s: got %q want %q", addr, string(buf), payload)
	}
}

func assertSOCKS5Echo(t *testing.T, proxyAddr, targetHost string, targetPort int, payload string) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", proxyAddr, 3*time.Second)
	if err != nil {
		t.Fatalf("dial socks5 %s: %v", proxyAddr, err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))

	// Greeting: VER=5, NMETHODS=1, METHOD=0 (NoAuth)
	if _, err := conn.Write([]byte{0x05, 0x01, 0x00}); err != nil {
		t.Fatal(err)
	}
	var greetResp [2]byte
	if _, err := io.ReadFull(conn, greetResp[:]); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(greetResp[:], []byte{0x05, 0x00}) {
		t.Fatalf("unexpected SOCKS5 greeting reply: %v", greetResp)
	}

	// CONNECT IPv4 request
	ip := net.ParseIP(targetHost).To4()
	req := []byte{0x05, 0x01, 0x00, 0x01, ip[0], ip[1], ip[2], ip[3], byte(targetPort >> 8), byte(targetPort & 0xff)}
	if _, err := conn.Write(req); err != nil {
		t.Fatal(err)
	}
	var rep [10]byte
	if _, err := io.ReadFull(conn, rep[:]); err != nil {
		t.Fatal(err)
	}
	if rep[1] != 0x00 {
		t.Fatalf("SOCKS5 CONNECT rejected with code 0x%02x", rep[1])
	}

	if _, err := conn.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(payload))
	if _, err := io.ReadFull(conn, got); err != nil {
		t.Fatal(err)
	}
	if string(got) != payload {
		t.Fatalf("SOCKS5 echo mismatch: got %q want %q", string(got), payload)
	}
}
