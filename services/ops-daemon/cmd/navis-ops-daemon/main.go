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
	"strings"
	"syscall"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/api"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	sshconfig "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/config"
	sshdialer "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	sshknownhosts "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	sshmonitor "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/monitor"
	sshpty "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/pty"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	sshstream "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/stream"
	sshtunnel "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/tunnel"
	sshvault "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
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
	caBundlePEM := flag.String("ca-bundle-pem", "", "Optional path to extra root CA bundle PEM file for Kubernetes API servers")
	flag.Parse()

	var extraRootCAsPEM []byte
	if path := strings.TrimSpace(*caBundlePEM); path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			log.Printf("read ca-bundle-pem %s: %v", path, err)
		} else {
			extraRootCAsPEM = b
		}
	}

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

	kubeconfigMgr := kubeconfig.NewManager(st, bus, kubeconfig.Options{
		DataDir: *dataDir,
	})
	clusterMgr := cluster.NewManager(st, kubeconfigMgr, bus, cluster.Options{
		ExtraRootCAsPEM: extraRootCAsPEM,
	})
	crdReg := watch.NewCRDRegistry(clusterMgr, watch.CRDOptions{})
	multiplexer := watch.NewMultiplexer(clusterMgr, crdReg, watch.Options{})
	logStreamer := stream.NewLogStreamer(clusterMgr)
	execMgr := stream.NewExecManager(clusterMgr)
	portForwards := stream.NewPortForwardManager(clusterMgr, bus)
	wsHub := stream.NewWSHub(clusterMgr, multiplexer, logStreamer, execMgr)
	mutator := actions.NewMutator(clusterMgr)
	applier := actions.NewApplier(clusterMgr)
	helmClient := helm.NewClient(clusterMgr)
	metricsProv := metrics.NewProvider(clusterMgr)

	if err := kubeconfigMgr.Start(ctx); err != nil {
		log.Printf("start kubeconfig manager: %v", err)
	}
	if err := clusterMgr.Start(ctx); err != nil {
		log.Printf("start cluster manager: %v", err)
	}

	sshVault := sshvault.NewEnvelope()
	sshKnownHosts := sshknownhosts.NewVerifier(st)
	sshConfigMgr := sshconfig.NewManager(st, bus, sshconfig.Options{})
	sshDialer := sshdialer.NewManager(st, sshVault, sshKnownHosts, bus, sshdialer.Options{})
	sshPtyMgr := sshpty.NewManager(sshDialer)
	sshPtyMgr.SetStore(st)
	sshSftpPool := sshsftp.NewPool(sshDialer, sshsftp.PoolOptions{})
	sshSftpSvc := sshsftp.NewService(sshSftpPool, sshDialer)
	sshTransfers := sshsftp.NewTransferManager(sshSftpPool, sshDialer, st)
	sshProbeRunner := sshmonitor.NewSSHProbeRunner(sshDialer)
	sshMonitor := sshmonitor.NewScheduler(sshProbeRunner, sshmonitor.SchedulerOptions{})
	sshProcesses := sshmonitor.NewProcessManager(sshProbeRunner)
	sshTunnels := sshtunnel.NewManager(st, sshDialer, bus, sshtunnel.Options{})
	sshWSHub := sshstream.NewWSHub(sshPtyMgr, sshKnownHosts, sshDialer)
	sshKnownHosts.SetPromptEmitter(sshWSHub.BroadcastHostKeyPrompt)
	sshDialer.SetAuth2FAEmitter(sshWSHub.BroadcastAuth2FAPrompt)
	sshWSHub.SetMonitorHandler(sshMonitor)
	sshWSHub.SetTransferHandler(sshTransfers)
	sshWSHub.SetZmodemHandler(sshPtyMgr.Zmodem())
	sshWSHub.SetTypingNotifier(sshMonitor.NotifyUserTyping)
	sshTransfers.SetBroadcaster(sshWSHub.BroadcastFrame)
	if err := sshConfigMgr.Start(ctx); err != nil {
		log.Printf("start ssh config manager: %v", err)
	}
	go sshTunnels.StartAutoTunnels(ctx, "")

	mcpSrv := mcp.New(daemonVersion, *token, *workspaceDir, st, gate, mcp.WithK8s(mcp.K8sServices{
		Clusters: clusterMgr,
		Watcher:  multiplexer,
		CRDs:     crdReg,
		Logs:     logStreamer,
		Exec:     execMgr,
		Mutator:  mutator,
		Applier:  applier,
		Helm:     helmClient,
		Metrics:  metricsProv,
	}), mcp.WithSSH(mcp.SSHServices{
		Store:     st,
		Dialer:    sshDialer,
		SFTP:      sshSftpSvc,
		Monitor:   sshMonitor,
		Processes: sshProcesses,
		Runner:    sshProbeRunner,
	}))
	sched := scheduler.New(st, bus, 15*time.Second)
	sched.Start(ctx)
	defer sched.Stop()

	apiSrv := api.New(*token, st, bus, gw, gate, mcpSrv, sched, api.WithK8s(api.K8sDeps{
		Kubeconfig:   kubeconfigMgr,
		Clusters:     clusterMgr,
		CRDs:         crdReg,
		Multiplexer:  multiplexer,
		Logs:         logStreamer,
		Exec:         execMgr,
		PortForwards: portForwards,
		WSHub:        wsHub,
		Mutator:      mutator,
		Applier:      applier,
		Helm:         helmClient,
		Metrics:      metricsProv,
	}), api.WithSSH(api.SSHDeps{
		Vault:      sshVault,
		Config:     sshConfigMgr,
		KnownHosts: sshKnownHosts,
		Dialer:     sshDialer,
		PTY:        sshPtyMgr,
		WSHub:      sshWSHub,
		SFTP:       sshSftpSvc,
		Transfers:  sshTransfers,
		Monitor:    sshMonitor,
		Processes:  sshProcesses,
		Tunnels:    sshTunnels,
	}))

	ctrlLn, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("listen %s: %v", *addr, err)
	}
	actualAddr := ctrlLn.Addr().String()
	apiSrv.SetControlAddr(actualAddr)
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
	portForwards.CloseAll()
	execMgr.CloseAll()
	wsHub.Close()
	_ = multiplexer.Close()
	_ = crdReg.Close()
	_ = clusterMgr.Close()
	_ = kubeconfigMgr.Close()
	sshTunnels.Close()
	sshMonitor.Close()
	sshTransfers.Close()
	sshSftpPool.Close()
	sshWSHub.Close()
	sshPtyMgr.CloseAll()
	sshDialer.Close()
	_ = sshConfigMgr.Close()
	sshVault.Lock()
}

func defaultDataDir() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return filepath.Join(os.TempDir(), "navis-ops-daemon")
	}
	return filepath.Join(dir, "Navis", "ops-daemon")
}
