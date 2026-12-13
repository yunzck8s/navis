//go:build windows

package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/yunzck8s/navis/services/cowork-svc/internal/pipe"
	"github.com/yunzck8s/navis/services/cowork-svc/internal/vm"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows/svc"
)

const defaultServiceName = "NavisCoworkSvc"

type appConfig struct {
	console        bool
	serviceName    string
	pipePath       string
	bundleDir      string
	idleTimeout    time.Duration
	allowAnyClient bool
	allowedExes    []string
}

type coworkApp struct {
	cfg         appConfig
	logger      *slog.Logger
	vmMgr       *vm.Manager
	idleChecker *pipe.IdleSessionChecker
	pipeServer  *pipe.Server
}

func newCoworkApp(cfg appConfig, logger *slog.Logger) (*coworkApp, error) {
	if logger == nil {
		logger = slog.Default()
	}

	var idleChecker *pipe.IdleSessionChecker

	vmMgr := vm.NewManager(vm.ManagerOptions{
		Config: vm.VMConfig{
			BundleDir: cfg.bundleDir,
		},
		Logger: logger.With("component", "vm"),
		OnIdleTimeoutChange: func(d time.Duration) {
			if idleChecker != nil {
				idleChecker.UpdateTimeout(d)
			}
		},
	})

	idleChecker = pipe.NewIdleSessionChecker(pipe.IdleCheckerConfig{
		Timeout:     cfg.idleTimeout,
		ActiveWork:  vmMgr.ActiveProcessCount,
		IsVMRunning: func() bool { return vmMgr.IsRunning().Running },
		OnIdle: func(ctx context.Context) {
			logger.Info("idle timeout reached with no active sessions or processes; shutting down Cowork VM", "timeout", cfg.idleTimeout)
			stopCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			if _, err := vmMgr.StopVM(stopCtx, vmproto.StopVMParams{}); err != nil {
				logger.Warn("idle VM shutdown returned error", "err", err)
			}
		},
	})

	var verifier pipe.PeerVerifier
	if cfg.allowAnyClient {
		logger.Warn("running with --allow-any-client (dev/test only; peer verification relaxed)")
		verifier = pipe.AllowAnyPeerVerifier{}
	} else {
		strict, err := pipe.NewStrictPeerVerifier(pipe.StrictPolicy{
			RequireSameUser:    true,
			AllowedExecutables: cfg.allowedExes,
		})
		if err != nil {
			return nil, fmt.Errorf("init strict peer verifier: %w", err)
		}
		verifier = strict
	}

	rpcHandler := func(ctx context.Context, method string, params json.RawMessage) (any, error) {
		if tok, ok := pipe.ClientTokenFromContext(ctx); ok {
			ctx = vm.WithCallerToken(ctx, tok)
		}
		return vmMgr.HandleRPC(ctx, method, params)
	}

	pipeSrv, err := pipe.NewServer(pipe.ServerConfig{
		PipePath:       cfg.pipePath,
		Verifier:       verifier,
		Handler:        rpcHandler,
		IdleChecker:    idleChecker,
		Logger:         logger.With("component", "pipe"),
		AllowAnyClient: cfg.allowAnyClient,
	})
	if err != nil {
		return nil, fmt.Errorf("init pipe server: %w", err)
	}

	vmMgr.SetEventSink(pipeSrv.BroadcastEvent)

	return &coworkApp{
		cfg:         cfg,
		logger:      logger,
		vmMgr:       vmMgr,
		idleChecker: idleChecker,
		pipeServer:  pipeSrv,
	}, nil
}

func (a *coworkApp) run(ctx context.Context) error {
	if err := a.pipeServer.Listen(); err != nil {
		return err
	}
	a.idleChecker.Start(ctx)

	a.logger.Info("navis-cowork-svc started",
		"pipe", a.cfg.pipePath,
		"bundleDir", a.cfg.bundleDir,
		"idleTimeout", a.cfg.idleTimeout.String(),
		"allowAnyClient", a.cfg.allowAnyClient,
	)

	serveErr := a.pipeServer.Serve(ctx)

	a.idleChecker.Stop()
	if err := a.vmMgr.Close(); err != nil {
		a.logger.Warn("error closing VM manager during shutdown", "err", err)
	}
	return serveErr
}

// windowsService implements golang.org/x/sys/windows/svc.Handler for Windows SCM.
type windowsService struct {
	app    *coworkApp
	logger *slog.Logger
}

func (ws *windowsService) Execute(_ []string, r <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	const cmdsAccepted = svc.AcceptStop | svc.AcceptShutdown

	changes <- svc.Status{State: svc.StartPending}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := ws.app.pipeServer.Listen(); err != nil {
		ws.logger.Error("service failed to bind named pipe", "err", err)
		return false, 1
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- ws.app.run(ctx)
	}()

	changes <- svc.Status{State: svc.Running, Accepts: cmdsAccepted}

	for {
		select {
		case err := <-errCh:
			if err != nil {
				ws.logger.Error("service terminated with error", "err", err)
				changes <- svc.Status{State: svc.StopPending}
				return false, 1
			}
			changes <- svc.Status{State: svc.StopPending}
			return false, 0

		case c := <-r:
			switch c.Cmd {
			case svc.Interrogate:
				changes <- c.CurrentStatus
			case svc.Stop, svc.Shutdown:
				changes <- svc.Status{State: svc.StopPending}
				cancel()
				<-errCh
				return false, 0
			default:
				ws.logger.Warn("unexpected Windows service control request", "cmd", c.Cmd)
			}
		}
	}
}

func defaultBundleDir() string {
	if env := strings.TrimSpace(os.Getenv("NAVIS_VM_BUNDLE_DIR")); env != "" {
		return env
	}
	if pd := strings.TrimSpace(os.Getenv("ProgramData")); pd != "" {
		return filepath.Join(pd, "Navis", "vm-bundle")
	}
	return ""
}

func parseAllowedExes(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func main() {
	var (
		consoleFlag        = flag.Bool("console", false, "run in foreground console mode instead of Windows Service SCM")
		serviceNameFlag    = flag.String("service-name", defaultServiceName, "Windows service name")
		pipeFlag           = flag.String("pipe", pipe.DefaultPipePath, "Windows Named Pipe path")
		bundleDirFlag      = flag.String("bundle-dir", "", "directory containing Cowork VM image bundle (vmlinux, initrd-micro, rootfs.vhdx, navis-bin.vhdx)")
		idleTimeoutFlag    = flag.Duration("idle-timeout", 30*time.Minute, "automatic VM shutdown timeout when no sessions/processes are active")
		allowAnyClientFlag = flag.Bool("allow-any-client", false, "disable strict peer verification (dev/test only)")
		allowedExeFlag     = flag.String("allowed-exe", "", "comma-separated list of permitted client executable names or paths")
	)
	flag.Parse()

	bundleDir := strings.TrimSpace(*bundleDirFlag)
	if bundleDir == "" {
		bundleDir = defaultBundleDir()
	}

	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))

	cfg := appConfig{
		console:        *consoleFlag,
		serviceName:    *serviceNameFlag,
		pipePath:       *pipeFlag,
		bundleDir:      bundleDir,
		idleTimeout:    *idleTimeoutFlag,
		allowAnyClient: *allowAnyClientFlag,
		allowedExes:    parseAllowedExes(*allowedExeFlag),
	}

	app, err := newCoworkApp(cfg, logger)
	if err != nil {
		logger.Error("failed to initialize navis-cowork-svc", "err", err)
		os.Exit(1)
	}

	isWinSvc, err := svc.IsWindowsService()
	if err != nil {
		logger.Warn("failed to detect Windows service session; defaulting to console mode", "err", err)
		isWinSvc = false
	}

	if isWinSvc && !cfg.console {
		if err := svc.Run(cfg.serviceName, &windowsService{app: app, logger: logger}); err != nil {
			logger.Error("Windows service execution failed", "service", cfg.serviceName, "err", err)
			os.Exit(1)
		}
		return
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := app.run(ctx); err != nil {
		logger.Error("navis-cowork-svc exited with error", "err", err)
		os.Exit(1)
	}
}
