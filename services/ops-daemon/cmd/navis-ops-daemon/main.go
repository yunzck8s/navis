package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/api"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const daemonVersion = "0.2.0"

type startupBanner struct {
	Addr        string `json:"addr"`
	Token       string `json:"token"`
	GatewayAddr string `json:"gatewayAddr,omitempty"`
	MCPURL      string `json:"mcpUrl"`
	DataDir     string `json:"dataDir"`
	Version     string `json:"version"`
}

func main() {
	// Send diagnostic logs to stderr so stdout carries ONLY the clean JSON startup line.
	log.SetOutput(os.Stderr)

	addr := flag.String("addr", "127.0.0.1:0", "Primary loopback HTTP/WS control-plane listen address")
	gatewayAddr := flag.String("gateway-addr", "", "Optional second listen address for VM virtual gateway (/proxy/* and /mcp only)")
	dataDir := flag.String("data-dir", defaultDataDir(), "Directory for SQLite WAL database and daemon state")
	token := flag.String("token", "", "Bearer token for control API, WebSocket, and MCP (auto-generated if empty)")
	workspaceDir := flag.String("workspace-dir", "", "Default Cowork workspace directory for built-in MCP tools")
	approvalTimeout := flag.Duration("approval-timeout", 5*time.Minute, "Default HITL approval wait timeout")
	flag.Parse()

	if *token == "" {
		var buf [32]byte
		if _, err := rand.Read(buf[:]); err != nil {
			log.Fatalf("generate token: %v", err)
		}
		*token = hex.EncodeToString(buf[:])
	}

	dbPath := filepath.Join(*dataDir, "navis-ops-daemon.db")
	st, err := store.Open(dbPath)
	if err != nil {
		log.Fatalf("open store %s: %v", dbPath, err)
	}
	defer st.Close()

	if *workspaceDir != "" {
		if err := st.NormalizeSessionWorkspaceDirs(context.Background(), *workspaceDir); err != nil {
			log.Printf("normalize session workspace dirs: %v", err)
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	bus := eventbus.New()
	gw, err := gateway.New(ctx, st, bus)
	if err != nil {
		log.Fatalf("init gateway: %v", err)
	}
	gate := policy.NewApprovalGate(st, bus, *approvalTimeout)
	mcpSrv := mcp.New(daemonVersion, *token, *workspaceDir, st, gate)
	sched := scheduler.New(st, bus, 15*time.Second)
	sched.Start(ctx)
	defer sched.Stop()

	apiSrv := api.New(*token, st, bus, gw, gate, mcpSrv, sched)

	ctrlLn, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen %s: %v", *addr, err)
	}
	ctrlHTTP := &http.Server{
		Handler:           apiSrv.ControlHandler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	var gwHTTP *http.Server
	var gwActualAddr string
	if *gatewayAddr != "" {
		gwLn, err := net.Listen("tcp", *gatewayAddr)
		if err != nil {
			log.Fatalf("listen gateway %s: %v", *gatewayAddr, err)
		}
		gwActualAddr = gwLn.Addr().String()
		gwHTTP = &http.Server{
			Handler:           apiSrv.GatewayHandler(),
			ReadHeaderTimeout: 10 * time.Second,
		}
		go func() {
			if err := gwHTTP.Serve(gwLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("gateway listener stopped: %v", err)
			}
		}()
	}

	go func() {
		if err := ctrlHTTP.Serve(ctrlLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("control listener stopped: %v", err)
		}
	}()

	actualAddr := ctrlLn.Addr().String()
	banner := startupBanner{
		Addr:        actualAddr,
		Token:       *token,
		GatewayAddr: gwActualAddr,
		MCPURL:      "http://" + actualAddr + "/mcp",
		DataDir:     *dataDir,
		Version:     daemonVersion,
	}
	b, _ := json.Marshal(banner)
	fmt.Fprintln(os.Stdout, string(b))

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = ctrlHTTP.Shutdown(shutdownCtx)
	if gwHTTP != nil {
		_ = gwHTTP.Shutdown(shutdownCtx)
	}
}

func defaultDataDir() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return filepath.Join(os.TempDir(), "navis-ops-daemon")
	}
	return filepath.Join(dir, "Navis", "ops-daemon")
}
