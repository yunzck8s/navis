// Package daemon implements the navis-guestd JSON-RPC 2.0 server spoken over
// AF_VSOCK (in Linux Micro-VMs) or TCP (for cross-platform integration tests).
package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const ServiceVersion = "0.1.0"

// Config configures a guestd Daemon instance.
type Config struct {
	CADir            string
	MountRoot        string
	SessionsRoot     string
	ProcessReapDelay time.Duration
	Mounter          Mounter
	TimeSetter       TimeSetter
	CACertUpdater    CACertUpdater
	DefaultHideGlobs []string
	Now              func() time.Time
}

// Daemon serves vmproto JSON-RPC requests for a Cowork guest VM.
type Daemon struct {
	caDir            string
	mountRoot        string
	sessionsRoot     string
	procReapDelay    time.Duration
	mounter          Mounter
	timeSetter       TimeSetter
	caUpdater        CACertUpdater
	defaultHideGlobs []string
	now              func() time.Time

	peerMu sync.RWMutex
	peers  map[*vmproto.Peer]struct{}

	procSeq atomic.Uint64
	procMu  sync.RWMutex
	procs   map[string]*managedProcess

	mountMu sync.RWMutex
	shares  map[string]*mountedShare

	proxyMu sync.RWMutex
	proxy   vmproto.RefreshProxyParams

	closed atomic.Bool
}

// New constructs a Daemon with sensible platform defaults for omitted hooks.
func New(cfg Config) *Daemon {
	caDir := cfg.CADir
	if caDir == "" {
		caDir = "/usr/local/share/ca-certificates/navis"
	}
	mountRoot := cfg.MountRoot
	if mountRoot == "" {
		mountRoot = "/mnt"
	}
	sessionsRoot := cfg.SessionsRoot
	if sessionsRoot == "" {
		sessionsRoot = defaultSessionsRoot
	}
	procReapDelay := cfg.ProcessReapDelay
	if procReapDelay <= 0 {
		procReapDelay = defaultProcessReapDelay
	}
	mounter := cfg.Mounter
	if mounter == nil {
		mounter = newDefaultMounter()
	}
	timeSetter := cfg.TimeSetter
	if timeSetter == nil {
		timeSetter = newDefaultTimeSetter()
	}
	caUpdater := cfg.CACertUpdater
	if caUpdater == nil {
		caUpdater = newDefaultCACertUpdater()
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	return &Daemon{
		caDir:            caDir,
		mountRoot:        mountRoot,
		sessionsRoot:     sessionsRoot,
		procReapDelay:    procReapDelay,
		mounter:          mounter,
		timeSetter:       timeSetter,
		caUpdater:        caUpdater,
		defaultHideGlobs: append([]string(nil), cfg.DefaultHideGlobs...),
		now:              nowFn,
		peers:            make(map[*vmproto.Peer]struct{}),
		procs:            make(map[string]*managedProcess),
		shares:           make(map[string]*mountedShare),
	}
}

// ServeListener accepts incoming connections on ln and serves vmproto RPCs
// until ctx is cancelled or ln is closed.
func (d *Daemon) ServeListener(ctx context.Context, ln net.Listener) error {
	stopClose := make(chan struct{})
	defer close(stopClose)
	go func() {
		select {
		case <-ctx.Done():
			_ = ln.Close()
		case <-stopClose:
		}
	}()

	var wg sync.WaitGroup
	defer wg.Wait()

	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			return err
		}

		wg.Add(1)
		go func(c net.Conn) {
			defer wg.Done()
			_ = d.ServeConn(ctx, c)
		}(conn)
	}
}

// ServeConn serves a single framed vmproto connection until EOF or ctx cancellation.
func (d *Daemon) ServeConn(ctx context.Context, rwc io.ReadWriteCloser) error {
	var peer *vmproto.Peer
	peer = vmproto.NewPeer(rwc, func(reqCtx context.Context, method string, params json.RawMessage) (any, error) {
		return d.handleRPC(reqCtx, peer, method, params)
	}, nil)

	d.addPeer(peer)
	defer d.removePeer(peer)

	return peer.Serve(ctx)
}

// Close terminates active subprocesses, unmounts active shares, and closes
// connected peer connections.
func (d *Daemon) Close() error {
	if !d.closed.CompareAndSwap(false, true) {
		return nil
	}

	d.killAllProcesses()
	d.unmountAllShares(context.Background())

	d.peerMu.Lock()
	peers := make([]*vmproto.Peer, 0, len(d.peers))
	for p := range d.peers {
		peers = append(peers, p)
	}
	d.peerMu.Unlock()

	for _, p := range peers {
		_ = p.Close()
	}
	return nil
}

func (d *Daemon) addPeer(p *vmproto.Peer) {
	d.peerMu.Lock()
	d.peers[p] = struct{}{}
	d.peerMu.Unlock()
}

func (d *Daemon) removePeer(p *vmproto.Peer) {
	d.peerMu.Lock()
	delete(d.peers, p)
	d.peerMu.Unlock()
}

// broadcastEvent sends a JSON-RPC notification to every connected peer.
func (d *Daemon) broadcastEvent(event string, payload any) {
	d.peerMu.RLock()
	peers := make([]*vmproto.Peer, 0, len(d.peers))
	for p := range d.peers {
		peers = append(peers, p)
	}
	d.peerMu.RUnlock()

	for _, p := range peers {
		_ = p.Notify(event, payload)
	}
}

func (d *Daemon) handleRPC(ctx context.Context, peer *vmproto.Peer, method string, params json.RawMessage) (any, error) {
	switch method {
	case vmproto.MethodSpawn:
		return d.handleSpawn(ctx, peer, params)
	case vmproto.MethodExec:
		return d.handleExec(ctx, params)
	case vmproto.MethodFSRead:
		return d.handleFSRead(params)
	case vmproto.MethodFSWrite:
		return d.handleFSWrite(params)
	case vmproto.MethodWriteStdin:
		return d.handleWriteStdin(params)
	case vmproto.MethodKill:
		return d.handleKill(params)
	case vmproto.MethodIsProcessRunning:
		return d.handleIsProcessRunning(params)
	case vmproto.MethodMountPath:
		return d.handleMountPath(ctx, params)
	case vmproto.MethodInstallCACerts:
		return d.handleInstallCACerts(ctx, params)
	case vmproto.MethodSyncTime:
		return d.handleSyncTime(params)
	case vmproto.MethodIsGuestConnected:
		return vmproto.IsGuestConnectedResult{
			Connected: true,
			State:     vmproto.VMStateRunning,
		}, nil
	case vmproto.MethodIsRunning:
		return vmproto.IsRunningResult{
			Running: true,
			State:   vmproto.VMStateRunning,
		}, nil
	case vmproto.MethodRefreshProxy:
		return d.handleRefreshProxy(params)
	case vmproto.MethodDiagnostics, vmproto.MethodStatus:
		return d.handleDiagnostics(), nil
	default:
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeMethodNotFound,
			Message: fmt.Sprintf("guestd: method %q not supported", method),
		}
	}
}

func (d *Daemon) handleRefreshProxy(raw json.RawMessage) (any, error) {
	var p vmproto.RefreshProxyParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, invalidParamsErr(err.Error())
		}
	}
	d.proxyMu.Lock()
	d.proxy = p
	d.proxyMu.Unlock()
	return vmproto.RefreshProxyResult{Applied: true}, nil
}

// ProxyConfig returns the most recently applied proxy settings.
func (d *Daemon) ProxyConfig() vmproto.RefreshProxyParams {
	d.proxyMu.RLock()
	defer d.proxyMu.RUnlock()
	return d.proxy
}

func (d *Daemon) handleDiagnostics() vmproto.DiagnosticsResult {
	d.mountMu.RLock()
	activeShares := len(d.shares)
	d.mountMu.RUnlock()

	d.procMu.RLock()
	activeProcs := 0
	for _, proc := range d.procs {
		if proc.isRunning() {
			activeProcs++
		}
	}
	d.procMu.RUnlock()

	return vmproto.DiagnosticsResult{
		ServiceVersion:  ServiceVersion,
		Platform:        runtime.GOOS + "/" + runtime.GOARCH,
		VMState:         vmproto.VMStateRunning,
		GuestConnected:  true,
		ActiveShares:    activeShares,
		ActiveProcesses: activeProcs,
	}
}

func invalidParamsErr(msg string) error {
	return &vmproto.RPCError{
		Code:    vmproto.ErrCodeInvalidParams,
		Message: msg,
	}
}

func internalErr(msg string) error {
	return &vmproto.RPCError{
		Code:    vmproto.ErrCodeInternalError,
		Message: msg,
	}
}
