// Command navis-guestd runs inside the Navis Cowork Linux Micro-VM (or over TCP
// on non-Linux hosts for testing) and serves vmproto JSON-RPC 2.0 requests.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/yunzck8s/navis/services/guestd/internal/daemon"
	"github.com/yunzck8s/navis/services/guestd/internal/transport"
)

func main() {
	var (
		vsockPort = flag.Uint("vsock-port", uint(transport.DefaultVsockPort), "Linux AF_VSOCK port to listen on")
		listenTCP = flag.String("listen-tcp", "", "Optional TCP listen address (e.g. 127.0.0.1:49152) for cross-platform testing")
		caDir     = flag.String("ca-dir", "/usr/local/share/ca-certificates/navis", "Directory to persist installed host CA certificates")
		mountRoot = flag.String("mount-root", "/mnt", "Base directory for guest share mountpoints")
	)
	flag.Parse()

	ln, err := transport.Listen(transport.Config{
		VsockPort: uint32(*vsockPort),
		ListenTCP: *listenTCP,
	})
	if err != nil {
		log.Fatalf("navis-guestd: listen failed: %v", err)
	}
	defer ln.Close()

	d := daemon.New(daemon.Config{
		CADir:     *caDir,
		MountRoot: *mountRoot,
	})
	defer d.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	log.Printf("navis-guestd listening on %s (ca-dir=%s mount-root=%s)", ln.Addr().String(), *caDir, *mountRoot)
	if err := d.ServeListener(ctx, ln); err != nil && err != context.Canceled {
		log.Fatalf("navis-guestd: serve error: %v", err)
	}
}
