//go:build linux

package transport

import (
	"fmt"
	"net"

	"github.com/mdlayher/vsock"
)

func listenVsock(port uint32) (net.Listener, error) {
	ln, err := vsock.Listen(port, nil)
	if err != nil {
		return nil, fmt.Errorf("transport: listen vsock port %d: %w", port, err)
	}
	return ln, nil
}
