//go:build !linux

package transport

import "net"

func listenVsock(port uint32) (net.Listener, error) {
	return nil, ErrVsockUnsupported
}
