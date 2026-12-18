//go:build windows

package vm

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
	"github.com/Microsoft/go-winio/pkg/guid"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

type loopbackHVSockTransport struct {
	mu   sync.Mutex
	addr string
}

func (l *loopbackHVSockTransport) Listen(_ guid.GUID, _ uint32) (net.Listener, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	l.mu.Lock()
	l.addr = ln.Addr().String()
	l.mu.Unlock()
	return ln, nil
}

func (l *loopbackHVSockTransport) Dial(ctx context.Context, _ guid.GUID, _ uint32) (net.Conn, error) {
	l.mu.Lock()
	addr := l.addr
	l.mu.Unlock()
	var d net.Dialer
	return d.DialContext(ctx, "tcp", addr)
}

func TestGuestDialDeadlineDiscardsLateConnection(t *testing.T) {
	slots := make(chan struct{}, 2)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	release := make(chan struct{})
	a, b := net.Pipe()
	defer b.Close()
	_, err := dialGuest(ctx, slots, func() (net.Conn, error) {
		cancel()
		<-release
		return a, nil
	})
	close(release)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("dial error = %v", err)
	}
	_ = b.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := b.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("late socket was not closed: %v", err)
	}
}

func TestHVSocketListenerAcceptLoop(t *testing.T) {
	tr := &loopbackHVSockTransport{}
	vmID, err := guid.NewV4()
	if err != nil {
		t.Fatalf("guid.NewV4: %v", err)
	}
	ln, err := NewHVSocketListener(tr, vmID, DefaultGuestRPCPort)
	if err != nil {
		t.Fatalf("NewHVSocketListener: %v", err)
	}
	if ln.ServiceGUID() != VsockPortToServiceGUID(DefaultGuestRPCPort) {
		t.Fatalf("ServiceGUID mismatch: got %v", ln.ServiceGUID())
	}
	if err := ln.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	accepted := make(chan string, 1)
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- ln.Serve(ctx, func(c net.Conn) {
			defer c.Close()
			buf := make([]byte, 4)
			if _, err := io.ReadFull(c, buf); err == nil {
				accepted <- string(buf)
			}
		})
	}()

	c, err := tr.Dial(ctx, vmID, DefaultGuestRPCPort)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	_, _ = c.Write([]byte("ping"))
	_ = c.Close()

	select {
	case msg := <-accepted:
		if msg != "ping" {
			t.Fatalf("accepted payload = %q, want ping", msg)
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for HVSocketListener accepted connection")
	}

	cancel()
	if err := <-serveDone; err != nil {
		t.Fatalf("Serve returned error on clean cancel: %v", err)
	}
}

func TestVsockPortToServiceGUID(t *testing.T) {
	cases := []struct {
		port uint32
		want string
	}{
		{49152, "0000c000-facb-11e6-bd58-64006a7986d3"},
		{49153, "0000c001-facb-11e6-bd58-64006a7986d3"},
		{80, "00000050-facb-11e6-bd58-64006a7986d3"},
		{0x12345678, "12345678-facb-11e6-bd58-64006a7986d3"},
	}
	for _, tc := range cases {
		gotStr := VsockPortToServiceGUIDString(tc.port)
		if gotStr != tc.want {
			t.Errorf("VsockPortToServiceGUIDString(%d) = %q, want %q", tc.port, gotStr, tc.want)
		}
		gotGUID := VsockPortToServiceGUID(tc.port)
		winioGUID := winio.VsockServiceID(tc.port)
		if gotGUID != winioGUID {
			t.Errorf("VsockPortToServiceGUID(%d) = %v, want go-winio match %v", tc.port, gotGUID, winioGUID)
		}
	}
}

func TestVirtualNetworkInitAndForwardToVM(t *testing.T) {
	nm := NewNetworkManager(nil)
	if err := nm.Start(); err != nil {
		t.Fatalf("NetworkManager.Start (gvisor-tap-vsock): %v", err)
	}
	defer nm.Close()

	vn := nm.VirtualNetwork()
	if vn == nil {
		t.Fatal("expected initialized gvisor-tap-vsock VirtualNetwork")
	}
	if vn.ServicesMux() == nil || vn.Mux() == nil {
		t.Fatal("expected gvisor-tap-vsock VirtualNetwork services muxes to be initialized")
	}

	// Verify real gvisor stack DialContextTCP respects context deadlines when no guest is attached.
	shortCtx, shortCancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer shortCancel()
	if c, err := vn.DialContextTCP(shortCtx, DefaultGuestIP+":8080"); err == nil {
		_ = c.Close()
		t.Fatal("expected DialContextTCP to unattached guest IP to fail or time out")
	}

	// Spin up a mock guest TCP echo server representing guest 192.168.127.254:8080.
	mockGuestLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen mock guest: %v", err)
	}
	defer mockGuestLn.Close()

	go func() {
		for {
			c, err := mockGuestLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Verify ForwardToVM targets guest 192.168.127.254:8080 and proxies bidirectional TCP traffic.
	var dialMu sync.Mutex
	var dialedTarget string

	nm.SetGuestDialer(func(dctx context.Context, addr string) (net.Conn, error) {
		dialMu.Lock()
		dialedTarget = addr
		dialMu.Unlock()
		var d net.Dialer
		return d.DialContext(dctx, "tcp", mockGuestLn.Addr().String())
	})

	fwdRes, err := nm.ForwardToVM(ctx, vmproto.ForwardPortParams{
		Protocol:  "tcp",
		HostAddr:  "127.0.0.1:0",
		GuestPort: 8080,
	})
	if err != nil {
		t.Fatalf("ForwardToVM: %v", err)
	}
	if !fwdRes.Active || fwdRes.GuestPort != 8080 || fwdRes.ListeningAddr == "" {
		t.Fatalf("unexpected ForwardPortResult: %+v", fwdRes)
	}

	conn, err := net.DialTimeout("tcp", fwdRes.ListeningAddr, 2*time.Second)
	if err != nil {
		t.Fatalf("dial forwarded port %s: %v", fwdRes.ListeningAddr, err)
	}

	msg := "hello-cowork-vm-192.168.127.254"
	if _, err := conn.Write([]byte(msg)); err != nil {
		_ = conn.Close()
		t.Fatalf("write to forwarded port: %v", err)
	}
	buf := make([]byte, len(msg))
	if _, err := io.ReadFull(conn, buf); err != nil {
		_ = conn.Close()
		t.Fatalf("read echoed bytes from forwarded port: %v", err)
	}
	_ = conn.Close()
	if string(buf) != msg {
		t.Fatalf("echoed payload = %q, want %q", string(buf), msg)
	}

	dialMu.Lock()
	gotTarget := dialedTarget
	dialMu.Unlock()
	if gotTarget != "192.168.127.254:8080" {
		t.Fatalf("ForwardToVM dialed %q, want 192.168.127.254:8080", gotTarget)
	}

	// Remove forward and verify listener closes cleanly.
	remRes, err := nm.ForwardToVM(ctx, vmproto.ForwardPortParams{
		GuestPort: 8080,
		Remove:    true,
	})
	if err != nil {
		t.Fatalf("ForwardToVM(remove): %v", err)
	}
	if remRes.Active {
		t.Fatalf("expected Active=false after remove, got %+v", remRes)
	}
	if len(nm.ActiveForwards()) != 0 {
		t.Fatalf("expected 0 active forwards after removal, got %v", nm.ActiveForwards())
	}
}

func generateTestPEMCert(t *testing.T, cn string) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: cn},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		IsCA:         true,
		KeyUsage:     x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("CreateCertificate: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestRefreshProxyAndInstallCACerts(t *testing.T) {
	nm := NewNetworkManager(nil)

	// Explicit proxy configuration.
	applied := nm.RefreshProxy(vmproto.RefreshProxyParams{
		HTTPProxy:  "http://127.0.0.1:7890",
		HTTPSProxy: "http://127.0.0.1:7891",
		NoProxy:    "localhost,127.0.0.1",
	})
	if applied.HTTPProxy != "http://127.0.0.1:7890" || applied.HTTPSProxy != "http://127.0.0.1:7891" {
		t.Fatalf("unexpected proxy config: %+v", applied)
	}

	// Verify Windows ProxyServer string parsing helper.
	var parsed vmproto.RefreshProxyParams
	parseWindowsProxyServer("http=127.0.0.1:8080;https=127.0.0.1:8443", &parsed)
	if parsed.HTTPProxy != "http://127.0.0.1:8080" || parsed.HTTPSProxy != "http://127.0.0.1:8443" {
		t.Fatalf("parseWindowsProxyServer per-scheme: %+v", parsed)
	}
	var parsedSingle vmproto.RefreshProxyParams
	parseWindowsProxyServer("proxy.corp.local:3128", &parsedSingle)
	if parsedSingle.HTTPProxy != "http://proxy.corp.local:3128" || parsedSingle.HTTPSProxy != "http://proxy.corp.local:3128" {
		t.Fatalf("parseWindowsProxyServer single: %+v", parsedSingle)
	}

	// Valid PEM CA cert installation & deduplication.
	cert1 := generateTestPEMCert(t, "Navis Test Root CA 1")
	cert2 := generateTestPEMCert(t, "Navis Test Root CA 2")

	n, all, err := nm.InstallCACerts(vmproto.InstallCACertsParams{PEMCerts: []string{cert1, cert2}})
	if err != nil {
		t.Fatalf("InstallCACerts valid: %v", err)
	}
	if n != 2 || len(all) != 2 {
		t.Fatalf("InstallCACerts = (%d, len=%d), want (2, 2)", n, len(all))
	}

	// Re-installing cert1 should deduplicate cache.
	if _, all2, err := nm.InstallCACerts(vmproto.InstallCACertsParams{PEMCerts: []string{cert1}}); err != nil || len(all2) != 2 {
		t.Fatalf("dedup InstallCACerts failed: len=%d err=%v", len(all2), err)
	}

	// Invalid PEM must be rejected with ErrCodeInvalidParams.
	_, _, err = nm.InstallCACerts(vmproto.InstallCACertsParams{PEMCerts: []string{"not-a-pem-cert"}})
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("expected ErrCodeInvalidParams for invalid PEM, got %v", err)
	}
}
