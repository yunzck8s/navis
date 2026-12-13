package transport_test

import (
	"errors"
	"net"
	"runtime"
	"testing"

	"github.com/yunzck8s/navis/services/guestd/internal/transport"
)

func TestListenTCP(t *testing.T) {
	ln, err := transport.Listen(transport.Config{
		ListenTCP: "127.0.0.1:0",
	})
	if err != nil {
		t.Fatalf("Listen(tcp): %v", err)
	}
	defer ln.Close()

	accepted := make(chan net.Conn, 1)
	go func() {
		c, err := ln.Accept()
		if err == nil {
			accepted <- c
		}
	}()

	client, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatalf("net.Dial: %v", err)
	}
	defer client.Close()

	srvConn := <-accepted
	_ = srvConn.Close()
}

func TestListenVsockNonLinux(t *testing.T) {
	if runtime.GOOS == "linux" {
		t.Skip("AF_VSOCK listen depends on guest kernel module on Linux")
	}
	_, err := transport.Listen(transport.Config{
		VsockPort: transport.DefaultVsockPort,
	})
	if !errors.Is(err, transport.ErrVsockUnsupported) {
		t.Fatalf("Listen(vsock) on %s = %v, want ErrVsockUnsupported", runtime.GOOS, err)
	}
}
