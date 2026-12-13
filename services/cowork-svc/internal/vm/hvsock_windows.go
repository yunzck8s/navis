//go:build windows

package vm

import (
	"context"
	"net"
	"time"

	"github.com/Microsoft/go-winio"
	"github.com/Microsoft/go-winio/pkg/guid"
)

// WinIOHVSockTransport implements HVSockTransport using Microsoft go-winio AF_HYPERV sockets.
type WinIOHVSockTransport struct {
	DialRetries   uint
	DialRetryWait time.Duration
}

// NewWinIOHVSockTransport constructs the production Windows AF_HYPERV transport.
func NewWinIOHVSockTransport() *WinIOHVSockTransport {
	return &WinIOHVSockTransport{
		DialRetries:   10,
		DialRetryWait: 250 * time.Millisecond,
	}
}

// Listen listens for incoming guest connections on the given VM GUID and vsock port.
func (t *WinIOHVSockTransport) Listen(vmID guid.GUID, port uint32) (net.Listener, error) {
	if vmID == (guid.GUID{}) {
		vmID = winio.HvsockGUIDWildcard()
	}
	addr := &winio.HvsockAddr{
		VMID:      vmID,
		ServiceID: VsockPortToServiceGUID(port),
	}
	return winio.ListenHvsock(addr)
}

// Dial connects to a listener inside the Hyper-V guest VM on the given VM GUID and vsock port.
func (t *WinIOHVSockTransport) Dial(ctx context.Context, vmID guid.GUID, port uint32) (net.Conn, error) {
	addr := &winio.HvsockAddr{
		VMID:      vmID,
		ServiceID: VsockPortToServiceGUID(port),
	}
	dialer := &winio.HvsockDialer{
		Retries:   t.DialRetries,
		RetryWait: t.DialRetryWait,
	}
	if dl, ok := ctx.Deadline(); ok {
		dialer.Deadline = dl
	}
	return dialer.Dial(ctx, addr)
}
