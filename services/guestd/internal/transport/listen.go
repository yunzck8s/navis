// Package transport provides listeners for navis-guestd: Linux AF_VSOCK in
// production Micro-VMs and TCP loopback (--listen-tcp) for cross-platform testing.
package transport

import (
	"errors"
	"fmt"
	"net"
	"strings"
)

// DefaultVsockPort is the standard AF_VSOCK port used by navis-guestd.
const DefaultVsockPort uint32 = 49152

// ErrVsockUnsupported is returned when AF_VSOCK listening is requested on a non-Linux host.
var ErrVsockUnsupported = errors.New("transport: AF_VSOCK is only supported on Linux; use --listen-tcp on other platforms")

// Config configures the guestd transport listener.
type Config struct {
	VsockPort uint32
	ListenTCP string
}

// Listen opens either a TCP listener (when cfg.ListenTCP is non-empty) or an
// AF_VSOCK listener on cfg.VsockPort (Linux only).
func Listen(cfg Config) (net.Listener, error) {
	if addr := strings.TrimSpace(cfg.ListenTCP); addr != "" {
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			return nil, fmt.Errorf("transport: listen tcp %q: %w", addr, err)
		}
		return ln, nil
	}
	port := cfg.VsockPort
	if port == 0 {
		port = DefaultVsockPort
	}
	return listenVsock(port)
}
