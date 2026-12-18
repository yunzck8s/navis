//go:build windows

package vm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/Microsoft/go-winio/pkg/guid"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// EventSink receives JSON-RPC notification events emitted by the VM manager or forwarded
// from navis-guestd (stdout, stderr, exit, fs_delete_blocked, vm_state_changed).
type EventSink func(event string, payload any)

// ManagerOptions configures a Cowork VM Manager.
type ManagerOptions struct {
	Config              VMConfig
	HCS                 HCSClient
	Probe               HostProbe
	Transport           HVSockTransport
	Network             *NetworkManager
	Logger              *slog.Logger
	EventSink           EventSink
	OnIdleTimeoutChange func(time.Duration)
	// PathValidator overrides ValidateWritePathAsUser when set (primarily for tests).
	PathValidator func(ctx context.Context, rawPath string, mode vmproto.MountMode) (string, error)
}

// Manager owns the Windows HCS v2 Linux Utility VM lifecycle, Plan9 shares, HvSocket
// guest RPC bridge, gvisor-tap-vsock network stack, and all vmproto RPC handlers.
type Manager struct {
	hcs                 HCSClient
	probe               HostProbe
	transport           HVSockTransport
	network             *NetworkManager
	plan9               *Plan9Manager
	logger              *slog.Logger
	onIdleTimeoutChange func(time.Duration)
	pathValidator       func(ctx context.Context, rawPath string, mode vmproto.MountMode) (string, error)

	sinkMu    sync.RWMutex
	eventSink EventSink

	mu              sync.Mutex
	cfg             VMConfig
	hideGlobs       []string
	state           string
	vmID            string
	handle          ComputeSystemHandle
	vmCtx           context.Context
	vmCancel        context.CancelFunc
	netListener     *HVSocketListener
	guestPeer       *vmproto.Peer
	guestConnected  bool
	guestReadyCh    chan struct{}
	activeProcesses map[string]struct{}
	lastHCSJSON     string
}

// NewManager constructs a VM Manager with production defaults for omitted dependencies.
func NewManager(opts ManagerOptions) *Manager {
	if opts.HCS == nil {
		opts.HCS = NewWindowsHCSClient()
	}
	if opts.Probe == nil {
		opts.Probe = NewWindowsHostProbe()
	}
	if opts.Transport == nil {
		opts.Transport = NewWinIOHVSockTransport()
	}
	if opts.Network == nil {
		opts.Network = NewNetworkManager(nil)
	}
	if opts.Logger == nil {
		opts.Logger = slog.Default()
	}
	if opts.PathValidator == nil {
		opts.PathValidator = func(ctx context.Context, rawPath string, mode vmproto.MountMode) (string, error) {
			return ValidateWritePathAsUser(rawPath, mode, CallerTokenFromContext(ctx))
		}
	}

	return &Manager{
		hcs:                 opts.HCS,
		probe:               opts.Probe,
		transport:           opts.Transport,
		network:             opts.Network,
		plan9:               NewPlan9Manager(),
		logger:              opts.Logger,
		eventSink:           opts.EventSink,
		onIdleTimeoutChange: opts.OnIdleTimeoutChange,
		pathValidator:       opts.PathValidator,
		cfg:                 opts.Config,
		state:               vmproto.VMStateStopped,
		guestReadyCh:        make(chan struct{}),
		activeProcesses:     make(map[string]struct{}),
	}
}

// SetEventSink sets or replaces the callback that receives forwarded guest and VM events.
func (m *Manager) SetEventSink(sink EventSink) {
	m.sinkMu.Lock()
	m.eventSink = sink
	m.sinkMu.Unlock()
}

func (m *Manager) emitEvent(event string, payload any) {
	m.sinkMu.RLock()
	sink := m.eventSink
	m.sinkMu.RUnlock()
	if sink != nil {
		sink(event, payload)
	}
}

// HandleRPC dispatches all vmproto RPC methods to the VM Manager.
func (m *Manager) HandleRPC(ctx context.Context, method string, params json.RawMessage) (any, error) {
	switch method {
	case vmproto.MethodConfigure:
		var p vmproto.ConfigureParams
		if err := unmarshalOptionalParams(params, &p); err != nil {
			return nil, err
		}
		return m.Configure(ctx, p)

	case vmproto.MethodStartVM:
		var p vmproto.StartVMParams
		if err := unmarshalOptionalParams(params, &p); err != nil {
			return nil, err
		}
		return m.StartVM(ctx, p)

	case vmproto.MethodStopVM:
		var p vmproto.StopVMParams
		if err := unmarshalOptionalParams(params, &p); err != nil {
			return nil, err
		}
		return m.StopVM(ctx, p)

	case vmproto.MethodIsRunning:
		return m.IsRunning(), nil

	case vmproto.MethodIsGuestConnected:
		return m.IsGuestConnected(), nil

	case vmproto.MethodGetHostMemory:
		return m.GetHostMemory()

	case vmproto.MethodMountPath:
		var p vmproto.MountPathParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.MountPath(ctx, p)

	case vmproto.MethodSpawn:
		var p vmproto.SpawnParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.Spawn(ctx, p)

	case vmproto.MethodExec:
		var p vmproto.ExecParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.Exec(ctx, p)

	case vmproto.MethodFSRead:
		var p vmproto.FSReadParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.FSRead(ctx, p)

	case vmproto.MethodFSWrite:
		var p vmproto.FSWriteParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.FSWrite(ctx, p)

	case vmproto.MethodWriteStdin:
		var p vmproto.WriteStdinParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.WriteStdin(ctx, p)

	case vmproto.MethodKill:
		var p vmproto.KillParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.Kill(ctx, p)

	case vmproto.MethodIsProcessRunning:
		var p vmproto.IsProcessRunningParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.IsProcessRunning(ctx, p)

	case vmproto.MethodForwardPort:
		var p vmproto.ForwardPortParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.ForwardPort(ctx, p)

	case vmproto.MethodRefreshProxy:
		var p vmproto.RefreshProxyParams
		if err := unmarshalOptionalParams(params, &p); err != nil {
			return nil, err
		}
		return m.RefreshProxy(ctx, p)

	case vmproto.MethodInstallCACerts:
		var p vmproto.InstallCACertsParams
		if err := unmarshalRequiredParams(params, &p); err != nil {
			return nil, err
		}
		return m.InstallCACerts(ctx, p)

	case vmproto.MethodSyncTime:
		var p vmproto.SyncTimeParams
		if err := unmarshalOptionalParams(params, &p); err != nil {
			return nil, err
		}
		return m.SyncTime(ctx, p)

	case vmproto.MethodDiagnostics, vmproto.MethodStatus:
		return m.Diagnostics(), nil

	default:
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeMethodNotFound,
			Message: fmt.Sprintf("unknown method %q", method),
		}
	}
}

func unmarshalOptionalParams(raw json.RawMessage, dst any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return &vmproto.RPCError{Code: vmproto.ErrCodeInvalidParams, Message: err.Error()}
	}
	return nil
}

func unmarshalRequiredParams(raw json.RawMessage, dst any) error {
	if len(raw) == 0 || string(raw) == "null" {
		return &vmproto.RPCError{Code: vmproto.ErrCodeInvalidParams, Message: "params are required"}
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return &vmproto.RPCError{Code: vmproto.ErrCodeInvalidParams, Message: err.Error()}
	}
	return nil
}

// Configure updates VM memory, CPU, bundle paths, default hide globs, and idle timeout.
func (m *Manager) Configure(_ context.Context, p vmproto.ConfigureParams) (vmproto.ConfigureResult, error) {
	m.mu.Lock()
	if p.SessionID != "" {
		m.cfg.SessionID = p.SessionID
	}
	if p.MemoryMB > 0 {
		m.cfg.MemoryMB = p.MemoryMB
	}
	if p.CPUCount > 0 {
		m.cfg.CPUCount = p.CPUCount
	}
	if p.BundleDir != "" {
		if p.BundleDir != m.cfg.BundleDir {
			if p.SessionDataPath == "" {
				m.cfg.SessionDataPath = ""
			}
			if p.KernelPath == "" {
				m.cfg.KernelPath = ""
			}
			if p.InitrdPath == "" {
				m.cfg.InitrdPath = ""
			}
			if p.RootfsPath == "" {
				m.cfg.RootfsPath = ""
			}
			if p.NavisBinPath == "" {
				m.cfg.NavisBinPath = ""
			}
		}
		m.cfg.BundleDir = p.BundleDir
	}
	if p.SessionDataPath != "" {
		m.cfg.SessionDataPath = p.SessionDataPath
	}
	if p.KernelPath != "" {
		m.cfg.KernelPath = p.KernelPath
	}
	if p.InitrdPath != "" {
		m.cfg.InitrdPath = p.InitrdPath
	}
	if p.RootfsPath != "" {
		m.cfg.RootfsPath = p.RootfsPath
	}
	if p.NavisBinPath != "" {
		m.cfg.NavisBinPath = p.NavisBinPath
	}
	if p.HideGlobs != nil {
		m.hideGlobs = append([]string(nil), p.HideGlobs...)
	}
	cfgSnapshot := m.cfg
	m.mu.Unlock()

	if cfgSnapshot.MemoryMB == 0 {
		if mem, err := m.probe.GetHostMemory(); err == nil && mem.RecommendedVMMB > 0 {
			m.mu.Lock()
			if m.cfg.MemoryMB == 0 {
				m.cfg.MemoryMB = mem.RecommendedVMMB
			}
			cfgSnapshot = m.cfg
			m.mu.Unlock()
		}
	}

	if p.IdleTimeoutSec > 0 && m.onIdleTimeoutChange != nil {
		m.onIdleTimeoutChange(time.Duration(p.IdleTimeoutSec) * time.Second)
	}

	resolved := cfgSnapshot.ResolveArtifactPaths()
	bundle := CheckBundleReadiness(resolved)
	return vmproto.ConfigureResult{
		Configured:  true,
		MemoryMB:    resolved.MemoryMB,
		CPUCount:    resolved.CPUCount,
		BundleDir:   resolved.BundleDir,
		BundleReady: bundle.Ready,
	}, nil
}

// StartVM validates Hyper-V & VM bundle availability, initializes gvisor-tap-vsock,
// creates and boots the HCS v2.1 Linux Utility VM, and connects to navis-guestd over HvSocket.
func (m *Manager) StartVM(ctx context.Context, p vmproto.StartVMParams) (vmproto.StartVMResult, error) {
	m.mu.Lock()
	if m.state == vmproto.VMStateRunning {
		res := vmproto.StartVMResult{
			Started:        true,
			State:          m.state,
			VMID:           m.vmID,
			GuestConnected: m.guestConnected,
		}
		readyCh := m.guestReadyCh
		m.mu.Unlock()
		if p.WaitForGuest && !res.GuestConnected {
			res.GuestConnected = m.waitForGuest(ctx, readyCh, p.TimeoutMs)
		}
		return res, nil
	}
	if m.state == vmproto.VMStateStarting {
		readyCh := m.guestReadyCh
		vmID := m.vmID
		m.mu.Unlock()
		if p.WaitForGuest {
			connected := m.waitForGuest(ctx, readyCh, p.TimeoutMs)
			return vmproto.StartVMResult{
				Started:        true,
				State:          m.IsRunning().State,
				VMID:           vmID,
				GuestConnected: connected,
			}, nil
		}
		return vmproto.StartVMResult{Started: true, State: vmproto.VMStateStarting, VMID: vmID}, nil
	}

	if p.SessionID != "" {
		m.cfg.SessionID = p.SessionID
	}
	cfgSnapshot := m.cfg
	m.mu.Unlock()

	// Check live Hyper-V availability before attempting HCS creation.
	hv := m.probe.CheckHyperV()
	if !hv.HyperVAvailable {
		return vmproto.StartVMResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeHyperVUnavailable,
			Message: fmt.Sprintf("%s: Hyper-V is not available on this host", DiagErrHyperVUnavailable),
		}
	}
	if !hv.VMComputeRunning {
		return vmproto.StartVMResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeHyperVUnavailable,
			Message: fmt.Sprintf("%s: Host Compute Service (vmcompute) is not running", DiagErrVMComputeStopped),
		}
	}

	// Auto-size VM memory if caller did not explicitly configure it.
	if cfgSnapshot.MemoryMB == 0 {
		if mem, err := m.probe.GetHostMemory(); err == nil && mem.RecommendedVMMB > 0 {
			cfgSnapshot.MemoryMB = mem.RecommendedVMMB
		}
	}
	resolved := cfgSnapshot.ResolveArtifactPaths()

	bundle := CheckBundleReadiness(resolved)
	if !bundle.Ready {
		return vmproto.StartVMResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeBundleMissing,
			Message: fmt.Sprintf("%s: missing VM bundle artifacts: %v", DiagErrVMBundleMissing, bundle.MissingArtifacts),
		}
	}

	hcsJSONBytes, err := MarshalHCSConfig(resolved, m.plan9.ActiveShares())
	if err != nil {
		return vmproto.StartVMResult{}, fmt.Errorf("vm: build HCS config: %w", err)
	}

	vmGUID, err := guid.NewV4()
	if err != nil {
		return vmproto.StartVMResult{}, fmt.Errorf("vm: generate VM GUID: %w", err)
	}
	vmID := vmGUID.String()

	if err := m.network.Start(); err != nil {
		return vmproto.StartVMResult{}, err
	}

	m.mu.Lock()
	prevState := m.state
	m.state = vmproto.VMStateStarting
	m.vmID = vmID
	m.lastHCSJSON = string(hcsJSONBytes)
	m.guestConnected = false
	m.guestReadyCh = make(chan struct{})
	readyCh := m.guestReadyCh
	vmCtx, vmCancel := context.WithCancel(context.Background())
	m.vmCtx = vmCtx
	m.vmCancel = vmCancel
	m.mu.Unlock()

	m.emitStateChanged(vmproto.VMStateStarting, prevState, false, "starting compute system")

	handle, err := m.hcs.CreateComputeSystem(vmID, string(hcsJSONBytes))
	if err != nil {
		m.failStart(vmCancel, fmt.Sprintf("HcsCreateComputeSystem failed: %v", err))
		return vmproto.StartVMResult{}, err
	}

	if err := m.hcs.StartComputeSystem(handle); err != nil {
		_ = m.hcs.TerminateComputeSystem(handle, "")
		_ = m.hcs.CloseComputeSystem(handle)
		m.failStart(vmCancel, fmt.Sprintf("HcsStartComputeSystem failed: %v", err))
		return vmproto.StartVMResult{}, err
	}

	// Hyper-V assigns a separate RuntimeId for AF_HYPERV addressing.
	runtimeID, err := m.hcs.RuntimeID(handle)
	if err != nil {
		_ = m.hcs.TerminateComputeSystem(handle, "")
		_ = m.hcs.CloseComputeSystem(handle)
		m.failStart(vmCancel, fmt.Sprintf("query HCS RuntimeId failed: %v", err))
		return vmproto.StartVMResult{}, err
	}
	if netLn, err := NewHVSocketListener(m.transport, runtimeID, resolved.NetworkPort); err == nil {
		if err := netLn.Start(); err == nil {
			m.mu.Lock()
			m.netListener = netLn
			m.mu.Unlock()
			go func() {
				_ = netLn.Serve(vmCtx, func(c net.Conn) {
					defer c.Close()
					_ = m.network.AttachGuestStream(vmCtx, c)
				})
			}()
		}
	}

	m.mu.Lock()
	m.handle = handle
	m.state = vmproto.VMStateRunning
	m.mu.Unlock()

	m.emitStateChanged(vmproto.VMStateRunning, vmproto.VMStateStarting, false, "compute system started")

	// Dial guestd RPC over Hyper-V socket asynchronously.
	go m.connectGuestLoop(vmCtx, runtimeID, resolved.GuestRPCPort)

	guestConnected := false
	if p.WaitForGuest {
		guestConnected = m.waitForGuest(ctx, readyCh, p.TimeoutMs)
	} else {
		m.mu.Lock()
		guestConnected = m.guestConnected
		m.mu.Unlock()
	}

	return vmproto.StartVMResult{
		Started:        true,
		State:          vmproto.VMStateRunning,
		VMID:           vmID,
		GuestConnected: guestConnected,
	}, nil
}

func (m *Manager) failStart(vmCancel context.CancelFunc, reason string) {
	vmCancel()
	_ = m.network.Close()
	m.mu.Lock()
	prev := m.state
	m.state = vmproto.VMStateError
	m.handle = 0
	m.guestConnected = false
	m.mu.Unlock()
	m.emitStateChanged(vmproto.VMStateError, prev, false, reason)
}

func (m *Manager) waitForGuest(ctx context.Context, readyCh <-chan struct{}, timeoutMs int) bool {
	if timeoutMs <= 0 {
		timeoutMs = 15000
	}
	timer := time.NewTimer(time.Duration(timeoutMs) * time.Millisecond)
	defer timer.Stop()
	select {
	case <-readyCh:
		return true
	case <-timer.C:
		return false
	case <-ctx.Done():
		return false
	}
}

func (m *Manager) connectGuestLoop(vmCtx context.Context, vmGUID guid.GUID, port uint32) {
	backoff := 100 * time.Millisecond
	// Bound outstanding native operations, including attempts blocked during boot.
	slots := make(chan struct{}, 8)
	for {
		if vmCtx.Err() != nil {
			return
		}
		dialCtx, cancel := context.WithTimeout(vmCtx, 2*time.Second)
		conn, err := dialGuest(dialCtx, slots, func() (net.Conn, error) {
			return m.transport.Dial(dialCtx, vmGUID, port)
		})
		cancel()
		if err != nil {
			select {
			case <-vmCtx.Done():
				return
			case <-time.After(backoff):
				if backoff < 1*time.Second {
					backoff *= 2
				}
			}
			continue
		}

		m.AttachGuestConn(vmCtx, conn)
		// If guest disconnects while VM is still running, wait briefly before retrying.
		backoff = 200 * time.Millisecond
		select {
		case <-vmCtx.Done():
			return
		case <-time.After(backoff):
		}
	}
}

// AttachGuestConn binds an established HvSocket connection to a vmproto.Peer and runs
// its read loop until disconnection or context cancellation.
func (m *Manager) AttachGuestConn(ctx context.Context, conn net.Conn) {
	peer := vmproto.NewPeer(conn, nil, m.onGuestEvent)

	m.mu.Lock()
	if m.guestPeer != nil {
		_ = m.guestPeer.Close()
	}
	m.guestPeer = peer
	m.guestConnected = true
	state := m.state
	select {
	case <-m.guestReadyCh:
	default:
		close(m.guestReadyCh)
	}
	m.mu.Unlock()

	go m.replayStateToGuest(ctx, peer)

	m.emitStateChanged(state, state, true, "guest connected")

	_ = peer.Serve(ctx)

	m.mu.Lock()
	wasCurrent := m.guestPeer == peer
	if wasCurrent {
		m.guestPeer = nil
		m.guestConnected = false
		m.guestReadyCh = make(chan struct{})
		for pid := range m.activeProcesses {
			delete(m.activeProcesses, pid)
		}
	}
	curState := m.state
	m.mu.Unlock()

	if wasCurrent && curState == vmproto.VMStateRunning {
		m.emitStateChanged(curState, curState, false, "guest disconnected")
	}
}

func (m *Manager) replayStateToGuest(ctx context.Context, peer *vmproto.Peer) {
	callCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	// Replay staged CA certs.
	if certs := m.network.CachedCACerts(); len(certs) > 0 {
		var res vmproto.InstallCACertsResult
		if err := peer.Call(callCtx, vmproto.MethodInstallCACerts, vmproto.InstallCACertsParams{PEMCerts: certs}, &res); err != nil {
			m.logger.Debug("replay installCACerts to guest", "err", err)
		}
	}

	// Replay staged proxy config.
	proxyCfg := m.network.ProxyConfig()
	if proxyCfg.HTTPProxy != "" || proxyCfg.HTTPSProxy != "" || proxyCfg.NoProxy != "" || proxyCfg.AutoConfigURL != "" {
		var res vmproto.RefreshProxyResult
		if err := peer.Call(callCtx, vmproto.MethodRefreshProxy, proxyCfg, &res); err != nil {
			m.logger.Debug("replay refreshProxy to guest", "err", err)
		}
	}

	// Replay staged active Plan9 mounts.
	for _, share := range m.plan9.ActiveShares() {
		var res vmproto.MountPathResult
		err := peer.Call(callCtx, vmproto.MethodMountPath, vmproto.MountPathParams{
			ShareName: share.ShareName,
			Plan9Port: uint32(share.Port),
			HostPath:  share.HostPath,
			GuestPath: share.GuestPath,
			Mode:      share.Mode,
			HideGlobs: share.HideGlobs,
		}, &res)
		if err != nil {
			m.logger.Debug("replay mountPath to guest", "share", share.ShareName, "err", err)
		}
	}
}

func (m *Manager) onGuestEvent(event string, raw json.RawMessage) {
	if event == vmproto.EventExit && len(raw) > 0 {
		var exitEv vmproto.ExitEvent
		if err := json.Unmarshal(raw, &exitEv); err == nil && exitEv.ProcessID != "" {
			m.mu.Lock()
			delete(m.activeProcesses, exitEv.ProcessID)
			m.mu.Unlock()
		}
	}
	// Forward raw JSON notification payload verbatim to subscribed pipe clients.
	var payload any
	if len(raw) > 0 {
		payload = raw
	}
	m.emitEvent(event, payload)
}

func (m *Manager) emitStateChanged(state, prev string, guestConnected bool, reason string) {
	m.emitEvent(vmproto.EventVMStateChanged, vmproto.VMStateChangedEvent{
		State:          state,
		PreviousState:  prev,
		GuestConnected: guestConnected,
		Reason:         reason,
		Timestamp:      time.Now().UnixMilli(),
	})
}

// StopVM shuts down or terminates the HCS Utility VM and cleans up network and HvSocket state.
func (m *Manager) StopVM(_ context.Context, p vmproto.StopVMParams) (vmproto.StopVMResult, error) {
	m.mu.Lock()
	if m.state == vmproto.VMStateStopped {
		m.mu.Unlock()
		return vmproto.StopVMResult{Stopped: true, State: vmproto.VMStateStopped}, nil
	}
	prevState := m.state
	m.state = vmproto.VMStateStopping
	handle := m.handle
	vmCancel := m.vmCancel
	guestPeer := m.guestPeer
	netLn := m.netListener
	m.handle = 0
	m.vmCancel = nil
	m.guestPeer = nil
	m.netListener = nil
	m.guestConnected = false
	m.guestReadyCh = make(chan struct{})
	for pid := range m.activeProcesses {
		delete(m.activeProcesses, pid)
	}
	m.mu.Unlock()

	m.emitStateChanged(vmproto.VMStateStopping, prevState, false, "stopping compute system")

	if vmCancel != nil {
		vmCancel()
	}
	if guestPeer != nil {
		_ = guestPeer.Close()
	}
	if netLn != nil {
		_ = netLn.Close()
	}
	_ = m.network.Close()

	var stopErr error
	if handle != 0 {
		if p.Force {
			stopErr = m.hcs.TerminateComputeSystem(handle, "")
		} else {
			if err := m.hcs.ShutdownComputeSystem(handle, ""); err != nil {
				stopErr = m.hcs.TerminateComputeSystem(handle, "")
			}
		}
		if closeErr := m.hcs.CloseComputeSystem(handle); closeErr != nil && stopErr == nil {
			stopErr = closeErr
		}
	}

	m.mu.Lock()
	m.state = vmproto.VMStateStopped
	m.vmID = ""
	m.mu.Unlock()

	m.emitStateChanged(vmproto.VMStateStopped, vmproto.VMStateStopping, false, "compute system stopped")

	if stopErr != nil {
		return vmproto.StopVMResult{Stopped: true, State: vmproto.VMStateStopped}, stopErr
	}
	return vmproto.StopVMResult{Stopped: true, State: vmproto.VMStateStopped}, nil
}

// IsRunning returns current VM lifecycle running state.
func (m *Manager) IsRunning() vmproto.IsRunningResult {
	m.mu.Lock()
	defer m.mu.Unlock()
	return vmproto.IsRunningResult{
		Running: m.state == vmproto.VMStateRunning,
		State:   m.state,
		VMID:    m.vmID,
	}
}

// IsGuestConnected reports whether the HvSocket RPC connection to navis-guestd is live.
func (m *Manager) IsGuestConnected() vmproto.IsGuestConnectedResult {
	m.mu.Lock()
	defer m.mu.Unlock()
	return vmproto.IsGuestConnectedResult{
		Connected: m.guestConnected,
		State:     m.state,
	}
}

// GetHostMemory returns live host physical memory and recommended VM allocation.
func (m *Manager) GetHostMemory() (vmproto.GetHostMemoryResult, error) {
	return m.probe.GetHostMemory()
}

// MountPath validates the host path through systemDriveGate + ValidateWritePathAsUser,
// updates the Plan9 share state machine (ro/rw/rwd/off), applies live HCS Plan9 modifications
// if the VM is running, and forwards mountPath to guestd when connected.
func (m *Manager) MountPath(ctx context.Context, p vmproto.MountPathParams) (vmproto.MountPathResult, error) {
	m.mu.Lock()
	defaultGlobs := append([]string(nil), m.hideGlobs...)
	m.mu.Unlock()

	globs := p.HideGlobs
	if len(globs) == 0 {
		globs = defaultGlobs
	}

	tr, err := m.plan9.AddPlan9Share(
		p.ShareName,
		p.HostPath,
		p.GuestPath,
		p.Mode,
		globs,
		func(rawPath string, mode vmproto.MountMode) (string, error) {
			return m.pathValidator(ctx, rawPath, mode)
		},
	)
	if err != nil {
		return vmproto.MountPathResult{}, err
	}

	m.mu.Lock()
	handle := m.handle
	running := m.state == vmproto.VMStateRunning
	peer := m.guestPeer
	connected := m.guestConnected
	m.mu.Unlock()

	if running && handle != 0 && tr.HCSChanged {
		if tr.RemoveOld != nil {
			reqJSON, err := MarshalPlan9ModifyRequest("Remove", *tr.RemoveOld)
			if err != nil {
				return vmproto.MountPathResult{}, err
			}
			if err := m.hcs.ModifyComputeSystem(handle, reqJSON); err != nil {
				return vmproto.MountPathResult{}, fmt.Errorf("vm: HCS remove Plan9 share %q: %w", p.ShareName, err)
			}
		}
		if tr.AddNew != nil {
			reqJSON, err := MarshalPlan9ModifyRequest("Add", *tr.AddNew)
			if err != nil {
				return vmproto.MountPathResult{}, err
			}
			if err := m.hcs.ModifyComputeSystem(handle, reqJSON); err != nil {
				return vmproto.MountPathResult{}, fmt.Errorf("vm: HCS add Plan9 share %q: %w", p.ShareName, err)
			}
		}
	}

	if connected && peer != nil {
		var guestRes vmproto.MountPathResult
		guestReq := vmproto.MountPathParams{
			SessionID: p.SessionID,
			ShareName: tr.State.ShareName,
			Plan9Port: uint32(tr.State.Port),
			HostPath:  tr.State.HostPath,
			GuestPath: tr.State.GuestPath,
			Mode:      tr.State.Mode,
			HideGlobs: tr.State.HideGlobs,
		}
		if err := peer.Call(ctx, vmproto.MethodMountPath, guestReq, &guestRes); err != nil {
			return vmproto.MountPathResult{}, err
		}
	}

	return vmproto.MountPathResult{
		Mounted:   tr.State.Active,
		ShareName: tr.State.ShareName,
		HostPath:  tr.State.HostPath,
		GuestPath: tr.State.GuestPath,
		Mode:      tr.State.Mode,
	}, nil
}

func (m *Manager) requireGuestPeer() (*vmproto.Peer, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state != vmproto.VMStateRunning {
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeVMNotRunning,
			Message: "Cowork VM is not running",
		}
	}
	if !m.guestConnected || m.guestPeer == nil {
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeGuestDisconnected,
			Message: "guest daemon is not connected",
		}
	}
	return m.guestPeer, nil
}

func (m *Manager) injectProxyEnv(base map[string]string) map[string]string {
	proxyCfg := m.network.ProxyConfig()
	if proxyCfg.HTTPProxy == "" && proxyCfg.HTTPSProxy == "" && proxyCfg.NoProxy == "" {
		return base
	}
	env := make(map[string]string, len(base)+6)
	for k, v := range base {
		env[k] = v
	}
	if proxyCfg.HTTPProxy != "" && env["HTTP_PROXY"] == "" && env["http_proxy"] == "" {
		env["HTTP_PROXY"] = proxyCfg.HTTPProxy
		env["http_proxy"] = proxyCfg.HTTPProxy
	}
	if proxyCfg.HTTPSProxy != "" && env["HTTPS_PROXY"] == "" && env["https_proxy"] == "" {
		env["HTTPS_PROXY"] = proxyCfg.HTTPSProxy
		env["https_proxy"] = proxyCfg.HTTPSProxy
	}
	if proxyCfg.NoProxy != "" && env["NO_PROXY"] == "" && env["no_proxy"] == "" {
		env["NO_PROXY"] = proxyCfg.NoProxy
		env["no_proxy"] = proxyCfg.NoProxy
	}
	return env
}

// Spawn launches a subprocess inside the Cowork guest via navis-guestd.
func (m *Manager) Spawn(ctx context.Context, p vmproto.SpawnParams) (vmproto.SpawnResult, error) {
	if p.Command == "" {
		return vmproto.SpawnResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "command is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.SpawnResult{}, err
	}

	// Inject cached host proxy env vars if caller did not explicitly override them.
	p.Env = m.injectProxyEnv(p.Env)

	var res vmproto.SpawnResult
	if err := peer.Call(ctx, vmproto.MethodSpawn, p, &res); err != nil {
		return vmproto.SpawnResult{}, err
	}
	if res.ProcessID != "" {
		m.mu.Lock()
		m.activeProcesses[res.ProcessID] = struct{}{}
		m.mu.Unlock()
	}
	return res, nil
}

// Exec executes a bounded one-shot command inside the Cowork guest via navis-guestd.
func (m *Manager) Exec(ctx context.Context, p vmproto.ExecParams) (vmproto.ExecResult, error) {
	if p.Command == "" {
		return vmproto.ExecResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "command is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.ExecResult{}, err
	}

	// Inject cached host proxy env vars if caller did not explicitly override them.
	p.Env = m.injectProxyEnv(p.Env)

	var res vmproto.ExecResult
	if err := peer.Call(ctx, vmproto.MethodExec, p, &res); err != nil {
		return vmproto.ExecResult{}, err
	}
	return res, nil
}

// FSRead reads a file inside the Cowork guest /sessions/ tree via navis-guestd.
func (m *Manager) FSRead(ctx context.Context, p vmproto.FSReadParams) (vmproto.FSReadResult, error) {
	if p.Path == "" {
		return vmproto.FSReadResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "path is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.FSReadResult{}, err
	}
	var res vmproto.FSReadResult
	if err := peer.Call(ctx, vmproto.MethodFSRead, p, &res); err != nil {
		return vmproto.FSReadResult{}, err
	}
	return res, nil
}

// FSWrite writes a file inside the Cowork guest /sessions/ tree via navis-guestd.
func (m *Manager) FSWrite(ctx context.Context, p vmproto.FSWriteParams) (vmproto.FSWriteResult, error) {
	if p.Path == "" {
		return vmproto.FSWriteResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "path is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.FSWriteResult{}, err
	}
	var res vmproto.FSWriteResult
	if err := peer.Call(ctx, vmproto.MethodFSWrite, p, &res); err != nil {
		return vmproto.FSWriteResult{}, err
	}
	return res, nil
}

// WriteStdin writes data (or EOF) to a running guest process's stdin.
func (m *Manager) WriteStdin(ctx context.Context, p vmproto.WriteStdinParams) (vmproto.WriteStdinResult, error) {
	if p.ProcessID == "" {
		return vmproto.WriteStdinResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "processId is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.WriteStdinResult{}, err
	}
	var res vmproto.WriteStdinResult
	if err := peer.Call(ctx, vmproto.MethodWriteStdin, p, &res); err != nil {
		return vmproto.WriteStdinResult{}, err
	}
	return res, nil
}

// Kill delivers a signal to a running guest process.
func (m *Manager) Kill(ctx context.Context, p vmproto.KillParams) (vmproto.KillResult, error) {
	if p.ProcessID == "" {
		return vmproto.KillResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "processId is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.KillResult{}, err
	}
	var res vmproto.KillResult
	if err := peer.Call(ctx, vmproto.MethodKill, p, &res); err != nil {
		return vmproto.KillResult{}, err
	}
	return res, nil
}

// IsProcessRunning queries guestd for a process's live status.
func (m *Manager) IsProcessRunning(ctx context.Context, p vmproto.IsProcessRunningParams) (vmproto.IsProcessRunningResult, error) {
	if p.ProcessID == "" {
		return vmproto.IsProcessRunningResult{}, &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: "processId is required",
		}
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.IsProcessRunningResult{}, err
	}
	var res vmproto.IsProcessRunningResult
	if err := peer.Call(ctx, vmproto.MethodIsProcessRunning, p, &res); err != nil {
		return vmproto.IsProcessRunningResult{}, err
	}
	if !res.Running {
		m.mu.Lock()
		delete(m.activeProcesses, p.ProcessID)
		m.mu.Unlock()
	}
	return res, nil
}

// ForwardPort exposes or tears down a TCP port forward into guest 192.168.127.254.
func (m *Manager) ForwardPort(ctx context.Context, p vmproto.ForwardPortParams) (vmproto.ForwardPortResult, error) {
	return m.network.ForwardToVM(ctx, p)
}

// RefreshProxy synchronizes host proxy settings and propagates them to guestd if connected.
func (m *Manager) RefreshProxy(ctx context.Context, p vmproto.RefreshProxyParams) (vmproto.RefreshProxyResult, error) {
	resolved := m.network.RefreshProxy(p)

	m.mu.Lock()
	peer := m.guestPeer
	connected := m.guestConnected
	m.mu.Unlock()

	if connected && peer != nil {
		var guestRes vmproto.RefreshProxyResult
		if err := peer.Call(ctx, vmproto.MethodRefreshProxy, resolved, &guestRes); err != nil {
			return vmproto.RefreshProxyResult{}, err
		}
		return guestRes, nil
	}
	return vmproto.RefreshProxyResult{Applied: true}, nil
}

// InstallCACerts validates and caches PEM CA certificates and propagates them to guestd if connected.
func (m *Manager) InstallCACerts(ctx context.Context, p vmproto.InstallCACertsParams) (vmproto.InstallCACertsResult, error) {
	count, _, err := m.network.InstallCACerts(p)
	if err != nil {
		return vmproto.InstallCACertsResult{}, err
	}

	m.mu.Lock()
	peer := m.guestPeer
	connected := m.guestConnected
	m.mu.Unlock()

	if connected && peer != nil {
		var guestRes vmproto.InstallCACertsResult
		if err := peer.Call(ctx, vmproto.MethodInstallCACerts, p, &guestRes); err != nil {
			return vmproto.InstallCACertsResult{}, err
		}
		return guestRes, nil
	}
	return vmproto.InstallCACertsResult{InstalledCount: count}, nil
}

// SyncTime synchronizes the guest clock with the host wall clock via guestd.
func (m *Manager) SyncTime(ctx context.Context, p vmproto.SyncTimeParams) (vmproto.SyncTimeResult, error) {
	if p.UnixNano == 0 {
		p.UnixNano = time.Now().UnixNano()
	}
	peer, err := m.requireGuestPeer()
	if err != nil {
		return vmproto.SyncTimeResult{}, err
	}
	var res vmproto.SyncTimeResult
	if err := peer.Call(ctx, vmproto.MethodSyncTime, p, &res); err != nil {
		return vmproto.SyncTimeResult{}, err
	}
	return res, nil
}

// Diagnostics returns live Hyper-V, bundle, VM, and workload readiness diagnostics.
func (m *Manager) Diagnostics() vmproto.DiagnosticsResult {
	m.mu.Lock()
	cfg := m.cfg
	state := m.state
	guestConnected := m.guestConnected
	activeProcs := len(m.activeProcesses)
	m.mu.Unlock()

	hv := m.probe.CheckHyperV()
	bundle := CheckBundleReadiness(cfg)
	return BuildDiagnosticsResult(hv, bundle, state, guestConnected, m.plan9.ActiveCount(), activeProcs)
}

// ActiveProcessCount returns the number of currently tracked running guest processes.
func (m *Manager) ActiveProcessCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.activeProcesses)
}

// LastHCSConfigJSON returns the most recently generated HCS v2.1 JSON (useful for diagnostics/tests).
func (m *Manager) LastHCSConfigJSON() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.lastHCSJSON
}

// Plan9 returns the underlying Plan9Manager.
func (m *Manager) Plan9() *Plan9Manager {
	return m.plan9
}

// Network returns the underlying NetworkManager.
func (m *Manager) Network() *NetworkManager {
	return m.network
}

// Close shuts down any running VM and releases resources.
func (m *Manager) Close() error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, err := m.StopVM(ctx, vmproto.StopVMParams{Force: true})
	if err != nil && !errors.Is(err, context.Canceled) {
		return err
	}
	return nil
}
