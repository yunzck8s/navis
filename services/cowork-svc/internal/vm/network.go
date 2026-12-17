//go:build windows

package vm

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"

	"github.com/containers/gvisor-tap-vsock/pkg/types"
	"github.com/containers/gvisor-tap-vsock/pkg/virtualnetwork"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	// DefaultNetworkMTU is the Ethernet MTU for the gvisor-tap-vsock virtual network.
	DefaultNetworkMTU = 1500
	// DefaultNetworkSubnet is the private virtual network CIDR shared by host and VM.
	DefaultNetworkSubnet = "192.168.127.0/24"
	// DefaultGatewayIP is the virtual network gateway IP served by gvisor-tap-vsock.
	DefaultGatewayIP = "192.168.127.1"
	// DefaultGatewayMAC is the static MAC of the virtual gateway.
	DefaultGatewayMAC = "5a:94:ef:e4:0c:dd"
	// DefaultGuestIP is the static DHCP IP assigned to the Cowork Linux Utility VM.
	DefaultGuestIP = "192.168.127.254"
	// DefaultGuestMAC is the static MAC paired with DefaultGuestIP.
	DefaultGuestMAC = "5a:94:ef:e4:0c:ee"
	// DefaultHostVirtualIP translates guest traffic to host 127.0.0.1 via gvisor NAT.
	DefaultHostVirtualIP = "192.168.127.253"
)

// GuestTCPDialer dials a TCP address inside the guest virtual network (default: VirtualNetwork.DialContextTCP).
type GuestTCPDialer func(ctx context.Context, addr string) (net.Conn, error)

type portForwardEntry struct {
	guestPort     uint16
	listeningAddr string
	listener      net.Listener
	cancel        context.CancelFunc
	done          chan struct{}
}

// NetworkManager manages the userspace gvisor-tap-vsock VirtualNetwork, host-to-guest
// port forwarding targeting 192.168.127.254, host proxy config sync, and CA cert propagation.
type NetworkManager struct {
	mu       sync.Mutex
	guestIP  string
	config   *types.Configuration
	vn       *virtualnetwork.VirtualNetwork
	dialFn   GuestTCPDialer
	forwards map[uint16]*portForwardEntry
	proxyCfg vmproto.RefreshProxyParams
	caCerts  []string
	caSeen   map[string]struct{}
}

// DefaultVirtualNetworkConfig builds the standard gvisor-tap-vsock Configuration for Cowork VM.
func DefaultVirtualNetworkConfig() *types.Configuration {
	return &types.Configuration{
		MTU:               DefaultNetworkMTU,
		Subnet:            DefaultNetworkSubnet,
		GatewayIP:         DefaultGatewayIP,
		GatewayMacAddress: DefaultGatewayMAC,
		DHCPStaticLeases: map[string]string{
			DefaultGuestIP: DefaultGuestMAC,
		},
		NAT: map[string]string{
			DefaultHostVirtualIP: "127.0.0.1",
		},
		GatewayVirtualIPs: []string{DefaultHostVirtualIP},
		Protocol:          types.QemuProtocol,
		TCPMaxInFlight:    128,
		TCPConnectTimeout: 30,
	}
}

// NewNetworkManager constructs a NetworkManager targeting guest 192.168.127.254.
func NewNetworkManager(cfg *types.Configuration) *NetworkManager {
	if cfg == nil {
		cfg = DefaultVirtualNetworkConfig()
	}
	return &NetworkManager{
		guestIP:  DefaultGuestIP,
		config:   cfg,
		forwards: make(map[uint16]*portForwardEntry),
		caSeen:   make(map[string]struct{}),
	}
}

// SetGuestDialer overrides the dialer used by ForwardToVM (primarily for unit tests).
func (nm *NetworkManager) SetGuestDialer(fn GuestTCPDialer) {
	nm.mu.Lock()
	nm.dialFn = fn
	nm.mu.Unlock()
}

// Start initializes the underlying gvisor-tap-vsock VirtualNetwork if not already started.
func (nm *NetworkManager) Start() error {
	nm.mu.Lock()
	defer nm.mu.Unlock()
	if nm.vn != nil {
		return nil
	}
	vn, err := virtualnetwork.New(nm.config)
	if err != nil {
		return fmt.Errorf("network: init gvisor-tap-vsock VirtualNetwork: %w", err)
	}
	nm.vn = vn
	return nil
}

// VirtualNetwork returns the initialized gvisor-tap-vsock VirtualNetwork instance (or nil if stopped).
func (nm *NetworkManager) VirtualNetwork() *virtualnetwork.VirtualNetwork {
	nm.mu.Lock()
	defer nm.mu.Unlock()
	return nm.vn
}

// AttachGuestStream connects a guest HvSocket Ethernet framing stream to gvisor-tap-vsock.
func (nm *NetworkManager) AttachGuestStream(ctx context.Context, conn net.Conn) error {
	if err := nm.Start(); err != nil {
		return err
	}
	nm.mu.Lock()
	vn := nm.vn
	nm.mu.Unlock()
	if vn == nil {
		return errors.New("network: virtual network not running")
	}
	return vn.AcceptQemu(ctx, conn)
}

// GuestTargetAddr returns the formatted guest TCP target address (192.168.127.254:<port>).
func (nm *NetworkManager) GuestTargetAddr(guestPort uint16) string {
	nm.mu.Lock()
	ip := nm.guestIP
	nm.mu.Unlock()
	if ip == "" {
		ip = DefaultGuestIP
	}
	return fmt.Sprintf("%s:%d", ip, guestPort)
}

// ForwardToVM creates or removes a host TCP listener that proxies connections to guest
// 192.168.127.254:<GuestPort> via the gvisor-tap-vsock VirtualNetwork stack.
func (nm *NetworkManager) ForwardToVM(ctx context.Context, params vmproto.ForwardPortParams) (vmproto.ForwardPortResult, error) {
	if params.GuestPort == 0 {
		return vmproto.ForwardPortResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "guestPort must be between 1 and 65535",
		}
	}
	proto := strings.ToLower(strings.TrimSpace(params.Protocol))
	if proto == "" {
		proto = "tcp"
	}
	if proto != "tcp" {
		return vmproto.ForwardPortResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: fmt.Sprintf("unsupported forward protocol %q (only tcp is supported)", params.Protocol),
		}
	}

	if params.Remove {
		nm.removeForward(params.GuestPort)
		return vmproto.ForwardPortResult{
			GuestPort: params.GuestPort,
			Active:    false,
		}, nil
	}

	if err := nm.Start(); err != nil {
		return vmproto.ForwardPortResult{}, err
	}

	hostAddr := strings.TrimSpace(params.HostAddr)
	if hostAddr == "" {
		hostAddr = "127.0.0.1:0"
	}

	ln, err := net.Listen("tcp", hostAddr)
	if err != nil {
		return vmproto.ForwardPortResult{}, fmt.Errorf("network: listen %s for guest port %d: %w", hostAddr, params.GuestPort, err)
	}

	targetAddr := nm.GuestTargetAddr(params.GuestPort)
	fwdCtx, cancel := context.WithCancel(context.Background())
	entry := &portForwardEntry{
		guestPort:     params.GuestPort,
		listeningAddr: ln.Addr().String(),
		listener:      ln,
		cancel:        cancel,
		done:          make(chan struct{}),
	}

	nm.mu.Lock()
	old := nm.forwards[params.GuestPort]
	nm.forwards[params.GuestPort] = entry
	nm.mu.Unlock()

	if old != nil {
		old.close()
	}

	go nm.serveForward(fwdCtx, entry, targetAddr)

	return vmproto.ForwardPortResult{
		ListeningAddr: entry.listeningAddr,
		GuestPort:     params.GuestPort,
		Active:        true,
	}, nil
}

func (nm *NetworkManager) serveForward(ctx context.Context, entry *portForwardEntry, targetAddr string) {
	defer close(entry.done)
	for {
		clientConn, err := entry.listener.Accept()
		if err != nil {
			return
		}
		go nm.proxyConn(ctx, clientConn, targetAddr)
	}
}

func (nm *NetworkManager) proxyConn(ctx context.Context, clientConn net.Conn, targetAddr string) {
	defer clientConn.Close()

	nm.mu.Lock()
	dialFn := nm.dialFn
	vn := nm.vn
	nm.mu.Unlock()

	var (
		guestConn net.Conn
		err       error
	)
	if dialFn != nil {
		guestConn, err = dialFn(ctx, targetAddr)
	} else if vn != nil {
		guestConn, err = vn.DialContextTCP(ctx, targetAddr)
	} else {
		return
	}
	if err != nil {
		return
	}
	defer guestConn.Close()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(guestConn, clientConn)
		if tc, ok := guestConn.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(clientConn, guestConn)
		if tc, ok := clientConn.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
}

func (e *portForwardEntry) close() {
	e.cancel()
	_ = e.listener.Close()
	<-e.done
}

func (nm *NetworkManager) removeForward(guestPort uint16) {
	nm.mu.Lock()
	entry := nm.forwards[guestPort]
	delete(nm.forwards, guestPort)
	nm.mu.Unlock()
	if entry != nil {
		entry.close()
	}
}

// ActiveForwards returns a map of guestPort -> host listening address for all active forwards.
func (nm *NetworkManager) ActiveForwards() map[uint16]string {
	nm.mu.Lock()
	defer nm.mu.Unlock()
	out := make(map[uint16]string, len(nm.forwards))
	for p, e := range nm.forwards {
		out[p] = e.listeningAddr
	}
	return out
}

// RefreshProxy updates the cached proxy configuration. If all incoming fields are empty,
// host proxy settings are auto-discovered from environment / Windows Internet Settings.
func (nm *NetworkManager) RefreshProxy(params vmproto.RefreshProxyParams) vmproto.RefreshProxyParams {
	resolved := params
	if resolved.HTTPProxy == "" && resolved.HTTPSProxy == "" && resolved.NoProxy == "" && resolved.AutoConfigURL == "" {
		resolved = readHostProxyConfig()
	}
	nm.mu.Lock()
	nm.proxyCfg = resolved
	nm.mu.Unlock()
	return resolved
}

// ProxyConfig returns the currently cached proxy configuration.
func (nm *NetworkManager) ProxyConfig() vmproto.RefreshProxyParams {
	nm.mu.Lock()
	defer nm.mu.Unlock()
	return nm.proxyCfg
}

// InstallCACerts validates PEM-encoded X.509 certificates and merges them into the
// cached CA bundle for immediate and post-boot propagation to guestd.
func (nm *NetworkManager) InstallCACerts(params vmproto.InstallCACertsParams) (int, []string, error) {
	if len(params.PEMCerts) == 0 {
		return 0, nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "pemCerts must contain at least one PEM certificate",
		}
	}

	validated := make([]string, 0, len(params.PEMCerts))
	for idx, raw := range params.PEMCerts {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return 0, nil, &vmproto.RPCError{
				Code:    vmproto.ErrCodeInvalidParams,
				Message: fmt.Sprintf("pemCerts[%d] is empty", idx),
			}
		}
		block, _ := pem.Decode([]byte(trimmed))
		if block == nil || block.Type != "CERTIFICATE" {
			return 0, nil, &vmproto.RPCError{
				Code:    vmproto.ErrCodeInvalidParams,
				Message: fmt.Sprintf("pemCerts[%d] is not a valid PEM CERTIFICATE block", idx),
			}
		}
		if _, err := x509.ParseCertificate(block.Bytes); err != nil {
			return 0, nil, &vmproto.RPCError{
				Code:    vmproto.ErrCodeInvalidParams,
				Message: fmt.Sprintf("pemCerts[%d] invalid X.509 certificate: %v", idx, err),
			}
		}
		validated = append(validated, trimmed+"\n")
	}

	nm.mu.Lock()
	defer nm.mu.Unlock()
	for _, cert := range validated {
		if _, seen := nm.caSeen[cert]; !seen {
			nm.caSeen[cert] = struct{}{}
			nm.caCerts = append(nm.caCerts, cert)
		}
	}
	all := append([]string(nil), nm.caCerts...)
	return len(validated), all, nil
}

// CachedCACerts returns a copy of all validated PEM CA certificates stored for propagation.
func (nm *NetworkManager) CachedCACerts() []string {
	nm.mu.Lock()
	defer nm.mu.Unlock()
	return append([]string(nil), nm.caCerts...)
}

// Close stops all active port forwarders and closes the gvisor-tap-vsock VirtualNetwork.
func (nm *NetworkManager) Close() error {
	nm.mu.Lock()
	entries := make([]*portForwardEntry, 0, len(nm.forwards))
	for p, e := range nm.forwards {
		entries = append(entries, e)
		delete(nm.forwards, p)
	}
	vn := nm.vn
	nm.vn = nil
	nm.mu.Unlock()

	for _, e := range entries {
		e.close()
	}
	if vn != nil {
		return vn.Close()
	}
	return nil
}
