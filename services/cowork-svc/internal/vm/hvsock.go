package vm

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sync"

	"github.com/Microsoft/go-winio/pkg/guid"
)

const (
	// DefaultGuestRPCPort is the AF_VSOCK / Hyper-V socket port used by navis-guestd.
	DefaultGuestRPCPort uint32 = 49152

	// DefaultNetworkVsockPort is the AF_VSOCK / Hyper-V socket port used for gvisor-tap-vsock Ethernet framing.
	DefaultNetworkVsockPort uint32 = 49153
)

// VsockPortToServiceGUID converts an AF_VSOCK port uint32 to the corresponding
// Hyper-V AF_HYPERV Service GUID: xxxxxxxx-facb-11e6-bd58-64006a7986d3.
func VsockPortToServiceGUID(port uint32) guid.GUID {
	return guid.GUID{
		Data1: port,
		Data2: 0xfacb,
		Data3: 0x11e6,
		Data4: [8]uint8{0xbd, 0x58, 0x64, 0x00, 0x6a, 0x79, 0x86, 0xd3},
	}
}

// VsockPortToServiceGUIDString formats an AF_VSOCK port as the canonical lowercase
// Hyper-V AF_HYPERV service GUID string (xxxxxxxx-facb-11e6-bd58-64006a7986d3).
func VsockPortToServiceGUIDString(port uint32) string {
	return fmt.Sprintf("%08x-facb-11e6-bd58-64006a7986d3", port)
}

// HVSockTransport abstracts Hyper-V AF_HYPERV socket listening and dialing so unit tests
// can inject mock in-memory/loopback transports while production uses go-winio.
type HVSockTransport interface {
	Listen(vmID guid.GUID, port uint32) (net.Listener, error)
	Dial(ctx context.Context, vmID guid.GUID, port uint32) (net.Conn, error)
}

// HVSocketListener listens for incoming Hyper-V socket connections from the Cowork guest VM.
type HVSocketListener struct {
	transport HVSockTransport
	vmID      guid.GUID
	port      uint32

	mu       sync.Mutex
	listener net.Listener
	closed   bool
}

// ConnectEx can stay pending during boot even after go-winio's context
// expires. Allow a fresh connection attempt and discard any late socket.
func dialGuest(ctx context.Context, slots chan struct{}, dial func() (net.Conn, error)) (net.Conn, error) {
	select {
	case slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	type result struct {
		conn net.Conn
		err error
	}
	done := make(chan result)
	go func() {
		defer func() { <-slots }()
		conn, err := dial()
		select {
		case done <- result{conn, err}:
		case <-ctx.Done():
			if err == nil && conn != nil {
				_ = conn.Close()
			}
		}
	}()
	select {
	case r := <-done:
		return r.conn, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// NewHVSocketListener constructs an HVSocketListener bound to vmID and vsock port.
func NewHVSocketListener(transport HVSockTransport, vmID guid.GUID, port uint32) (*HVSocketListener, error) {
	if transport == nil {
		return nil, errors.New("hvsock: nil transport")
	}
	if port == 0 {
		return nil, errors.New("hvsock: port must be non-zero")
	}
	return &HVSocketListener{
		transport: transport,
		vmID:      vmID,
		port:      port,
	}, nil
}

// ServiceGUID returns the AF_HYPERV service GUID for this listener's vsock port.
func (l *HVSocketListener) ServiceGUID() guid.GUID {
	return VsockPortToServiceGUID(l.port)
}

// Start opens the underlying HvSocket listener.
func (l *HVSocketListener) Start() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return net.ErrClosed
	}
	if l.listener != nil {
		return nil
	}
	ln, err := l.transport.Listen(l.vmID, l.port)
	if err != nil {
		return fmt.Errorf("hvsock: listen(port=%d, guid=%s): %w", l.port, VsockPortToServiceGUIDString(l.port), err)
	}
	l.listener = ln
	return nil
}

// Accept waits for and returns the next guest connection.
func (l *HVSocketListener) Accept() (net.Conn, error) {
	if err := l.Start(); err != nil {
		return nil, err
	}
	l.mu.Lock()
	ln := l.listener
	l.mu.Unlock()
	if ln == nil {
		return nil, net.ErrClosed
	}
	return ln.Accept()
}

// Serve accepts guest connections until ctx is cancelled or Close is invoked,
// passing each accepted connection to onConn.
func (l *HVSocketListener) Serve(ctx context.Context, onConn func(net.Conn)) error {
	if err := l.Start(); err != nil {
		return err
	}
	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-ctx.Done():
			_ = l.Close()
		case <-stopWatch:
		}
	}()

	for {
		conn, err := l.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return nil
			}
			return err
		}
		if onConn != nil {
			go onConn(conn)
		} else {
			_ = conn.Close()
		}
	}
}

// Close closes the underlying HvSocket listener.
func (l *HVSocketListener) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return nil
	}
	l.closed = true
	if l.listener != nil {
		err := l.listener.Close()
		l.listener = nil
		return err
	}
	return nil
}
