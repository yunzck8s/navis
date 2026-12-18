//go:build windows

package vm_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Microsoft/go-winio"
	"github.com/Microsoft/go-winio/pkg/guid"
	"github.com/yunzck8s/navis/services/cowork-svc/internal/pipe"
	"github.com/yunzck8s/navis/services/cowork-svc/internal/vm"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

type fakeHCSClient struct {
	mu            sync.Mutex
	nextHandle    vm.ComputeSystemHandle
	createdID     string
	createdJSON   string
	started       bool
	shutdown      bool
	terminated    bool
	closed        bool
	modifications []string
}

func (f *fakeHCSClient) CreateComputeSystem(id string, configJSON string) (vm.ComputeSystemHandle, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.nextHandle++
	f.createdID = id
	f.createdJSON = configJSON
	return f.nextHandle, nil
}

func (f *fakeHCSClient) OpenComputeSystem(_ string) (vm.ComputeSystemHandle, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.nextHandle, nil
}

var testRuntimeID = guid.GUID{Data1: 42}

func (f *fakeHCSClient) RuntimeID(vm.ComputeSystemHandle) (guid.GUID, error) {
	return testRuntimeID, nil
}

func (f *fakeHCSClient) StartComputeSystem(_ vm.ComputeSystemHandle) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.started = true
	return nil
}

func (f *fakeHCSClient) ShutdownComputeSystem(_ vm.ComputeSystemHandle, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.shutdown = true
	return nil
}

func (f *fakeHCSClient) TerminateComputeSystem(_ vm.ComputeSystemHandle, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.terminated = true
	return nil
}

func (f *fakeHCSClient) ModifyComputeSystem(_ vm.ComputeSystemHandle, requestJSON string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.modifications = append(f.modifications, requestJSON)
	return nil
}

func (f *fakeHCSClient) CloseComputeSystem(_ vm.ComputeSystemHandle) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	return nil
}

type staticHostProbe struct {
	hv  vm.HyperVStatus
	mem vmproto.GetHostMemoryResult
}

func (p staticHostProbe) GetHostMemory() (vmproto.GetHostMemoryResult, error) {
	return p.mem, nil
}

func (p staticHostProbe) CheckHyperV() vm.HyperVStatus {
	return p.hv
}

// mockHVSockTransport routes guest RPC Dial(49152) to a mock guestd handler via net.Pipe
// and supports Listen() via loopback TCP for testing HVSocketListener.
type mockHVSockTransport struct {
	mu           sync.Mutex
	dialedPorts  []uint32
	dialedID     guid.GUID
	guestHandler func(peer *vmproto.Peer) vmproto.Handler
	dialOnce     sync.Once
	guestPeer    *vmproto.Peer
	guestReady   chan *vmproto.Peer
}

func newMockHVSockTransport(handlerFactory func(peer *vmproto.Peer) vmproto.Handler) *mockHVSockTransport {
	return &mockHVSockTransport{
		guestHandler: handlerFactory,
		guestReady:   make(chan *vmproto.Peer, 1),
	}
}

func (t *mockHVSockTransport) Listen(_ guid.GUID, _ uint32) (net.Listener, error) {
	return net.Listen("tcp", "127.0.0.1:0")
}

func (t *mockHVSockTransport) Dial(ctx context.Context, id guid.GUID, port uint32) (net.Conn, error) {
	t.mu.Lock()
	t.dialedID = id
	t.dialedPorts = append(t.dialedPorts, port)
	t.mu.Unlock()

	if port != vm.DefaultGuestRPCPort {
		return nil, errors.New("unsupported mock port")
	}

	var hostConn net.Conn
	connected := false
	t.dialOnce.Do(func() {
		cHost, cGuest := net.Pipe()
		var gp *vmproto.Peer
		gp = vmproto.NewPeer(cGuest, func(rctx context.Context, method string, params json.RawMessage) (any, error) {
			return t.guestHandler(gp)(rctx, method, params)
		}, nil)
		t.mu.Lock()
		t.guestPeer = gp
		t.mu.Unlock()
		go func() { _ = gp.Serve(context.Background()) }()
		t.guestReady <- gp
		hostConn = cHost
		connected = true
	})
	if connected {
		return hostConn, nil
	}
	<-ctx.Done()
	return nil, ctx.Err()
}

func createFakeBundleDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range []string{
		vm.ArtifactKernel,
		vm.ArtifactInitrd,
		vm.ArtifactRootfs,
		vm.ArtifactNavisBin,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("stub-"+name), 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	return dir
}

func generateTestCA(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(42),
		Subject:      pkix.Name{CommonName: "Navis Integration Test CA"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		IsCA:         true,
		KeyUsage:     x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("CreateCertificate: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestLiveDiagnosticsAndDegradedErrorCodes(t *testing.T) {
	// 1. Live host probe on this Windows Hyper-V machine with an empty bundle directory.
	emptyBundle := t.TempDir()
	liveMgr := vm.NewManager(vm.ManagerOptions{
		Config: vm.VMConfig{BundleDir: emptyBundle},
		Probe:  vm.NewWindowsHostProbe(),
	})

	diag := liveMgr.Diagnostics()
	if !diag.HyperVAvailable || !diag.VMComputeRunning || !diag.VMMSRunning {
		t.Fatalf("expected live Hyper-V (vmcompute & vmms) running on host, got: %+v", diag)
	}
	if diag.BundleReady {
		t.Fatalf("expected BundleReady=false for empty bundle dir, got %+v", diag)
	}
	if len(diag.MissingArtifacts) != 4 {
		t.Fatalf("expected 4 missing artifacts, got %v", diag.MissingArtifacts)
	}
	if diag.ErrorCode != vm.DiagErrVMBundleMissing {
		t.Fatalf("ErrorCode = %q, want %q", diag.ErrorCode, vm.DiagErrVMBundleMissing)
	}
	if diag.ActionableHint == "" {
		t.Fatal("expected non-empty ActionableHint")
	}

	// StartVM must fail with ErrCodeBundleMissing when artifacts are missing.
	_, err := liveMgr.StartVM(context.Background(), vmproto.StartVMParams{})
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeBundleMissing {
		t.Fatalf("StartVM with missing bundle err = %v, want ErrCodeBundleMissing", err)
	}

	// 2. Synthetic HYPERV_UNAVAILABLE state.
	noHVMgr := vm.NewManager(vm.ManagerOptions{
		Config: vm.VMConfig{BundleDir: createFakeBundleDir(t)},
		Probe: staticHostProbe{
			hv: vm.HyperVStatus{HyperVAvailable: false},
		},
	})
	diagNoHV := noHVMgr.Diagnostics()
	if diagNoHV.ErrorCode != vm.DiagErrHyperVUnavailable {
		t.Fatalf("ErrorCode = %q, want %q", diagNoHV.ErrorCode, vm.DiagErrHyperVUnavailable)
	}
	_, err = noHVMgr.StartVM(context.Background(), vmproto.StartVMParams{})
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeHyperVUnavailable {
		t.Fatalf("StartVM without Hyper-V err = %v, want ErrCodeHyperVUnavailable", err)
	}

	// 3. Synthetic VMCOMPUTE_STOPPED state.
	stoppedHVMgr := vm.NewManager(vm.ManagerOptions{
		Config: vm.VMConfig{BundleDir: createFakeBundleDir(t)},
		Probe: staticHostProbe{
			hv: vm.HyperVStatus{HyperVAvailable: true, VMComputeInstalled: true, VMComputeRunning: false, VMMSRunning: true},
		},
	})
	diagStopped := stoppedHVMgr.Diagnostics()
	if diagStopped.ErrorCode != vm.DiagErrVMComputeStopped {
		t.Fatalf("ErrorCode = %q, want %q", diagStopped.ErrorCode, vm.DiagErrVMComputeStopped)
	}

	// 4. All ready -> empty ErrorCode.
	readyMgr := vm.NewManager(vm.ManagerOptions{
		Config: vm.VMConfig{BundleDir: createFakeBundleDir(t)},
		Probe:  vm.NewWindowsHostProbe(),
	})
	diagReady := readyMgr.Diagnostics()
	if !diagReady.BundleReady || diagReady.ErrorCode != "" {
		t.Fatalf("expected ready diagnostics with empty ErrorCode, got %+v", diagReady)
	}
}

func TestEndToEndNamedPipeManagerMockHvSocketAndEventForwarding(t *testing.T) {
	bundleDir := createFakeBundleDir(t)
	safeWorkspace := t.TempDir()
	hcs := &fakeHCSClient{}

	var guestMu sync.Mutex
	guestMethodsCalled := map[string]int{}
	var lastSpawnEnv map[string]string
	var lastExecEnv map[string]string
	var mountedModes []vmproto.MountMode

	mockTransport := newMockHVSockTransport(func(gp *vmproto.Peer) vmproto.Handler {
		return func(_ context.Context, method string, params json.RawMessage) (any, error) {
			guestMu.Lock()
			guestMethodsCalled[method]++
			guestMu.Unlock()

			switch method {
			case vmproto.MethodInstallCACerts:
				var p vmproto.InstallCACertsParams
				_ = json.Unmarshal(params, &p)
				return vmproto.InstallCACertsResult{InstalledCount: len(p.PEMCerts)}, nil

			case vmproto.MethodRefreshProxy:
				return vmproto.RefreshProxyResult{Applied: true}, nil

			case vmproto.MethodMountPath:
				var p vmproto.MountPathParams
				_ = json.Unmarshal(params, &p)
				guestMu.Lock()
				mountedModes = append(mountedModes, p.Mode)
				guestMu.Unlock()
				return vmproto.MountPathResult{
					Mounted:   p.Mode != vmproto.MountModeOff,
					ShareName: p.ShareName,
					HostPath:  p.HostPath,
					GuestPath: p.GuestPath,
					Mode:      p.Mode,
				}, nil

			case vmproto.MethodSpawn:
				var p vmproto.SpawnParams
				_ = json.Unmarshal(params, &p)
				guestMu.Lock()
				lastSpawnEnv = p.Env
				guestMu.Unlock()
				procID := p.ProcessID
				if procID == "" {
					procID = "proc-42"
				}
				// Stream stdout, stderr, fs_delete_blocked, and exit asynchronously.
				go func() {
					time.Sleep(20 * time.Millisecond)
					_ = gp.Notify(vmproto.EventStdout, vmproto.OutputEvent{ProcessID: procID, Data: "out-line\n", Timestamp: time.Now().UnixMilli()})
					_ = gp.Notify(vmproto.EventStderr, vmproto.OutputEvent{ProcessID: procID, Data: "err-line\n", Timestamp: time.Now().UnixMilli()})
					_ = gp.Notify(vmproto.EventFSDeleteBlocked, vmproto.FSDeleteBlockedEvent{
						ShareName: "workspace",
						Path:      "/mnt/workspace/important.txt",
						Operation: "unlink",
						Mode:      vmproto.MountModeRW,
						Timestamp: time.Now().UnixMilli(),
					})
					_ = gp.Notify(vmproto.EventExit, vmproto.ExitEvent{ProcessID: procID, ExitCode: 0, Timestamp: time.Now().UnixMilli()})
				}()
				return vmproto.SpawnResult{ProcessID: procID, PID: 777}, nil

			case vmproto.MethodWriteStdin:
				var p vmproto.WriteStdinParams
				_ = json.Unmarshal(params, &p)
				return vmproto.WriteStdinResult{Written: len(p.Data)}, nil

			case vmproto.MethodIsProcessRunning:
				return vmproto.IsProcessRunningResult{Running: true, PID: 777}, nil

			case vmproto.MethodKill:
				return vmproto.KillResult{Killed: true}, nil

			case vmproto.MethodSyncTime:
				var p vmproto.SyncTimeParams
				_ = json.Unmarshal(params, &p)
				return vmproto.SyncTimeResult{Synced: true, GuestUnixNano: p.UnixNano, DriftMs: 2}, nil

			case vmproto.MethodExec:
				var p vmproto.ExecParams
				_ = json.Unmarshal(params, &p)
				guestMu.Lock()
				lastExecEnv = p.Env
				guestMu.Unlock()
				if p.Cwd == "/run/navis/9p/workspace" {
					return nil, &vmproto.RPCError{Code: vmproto.ErrCodePathBlocked, Message: "blocked 9p path"}
				}
				return vmproto.ExecResult{
					ExitCode:   0,
					Stdout:     "exec-ok:" + p.Command,
					Stderr:     "",
					DurationMs: 5,
				}, nil

			case vmproto.MethodFSRead:
				var p vmproto.FSReadParams
				_ = json.Unmarshal(params, &p)
				if p.Path == "/mnt/host/workspace/secret" {
					return nil, &vmproto.RPCError{Code: vmproto.ErrCodePathBlocked, Message: "blocked virtiofs path"}
				}
				return vmproto.FSReadResult{
					Content:   "file-body",
					Encoding:  "utf8",
					SizeBytes: 9,
				}, nil

			case vmproto.MethodFSWrite:
				var p vmproto.FSWriteParams
				_ = json.Unmarshal(params, &p)
				if p.Path == "/sessions/s1/mnt/ro/readonly.txt" {
					return nil, &vmproto.RPCError{Code: vmproto.ErrCodeReadOnly, Message: "read-only filesystem"}
				}
				return vmproto.FSWriteResult{
					Path:         p.Path,
					BytesWritten: len(p.Content),
				}, nil

			default:
				return nil, &vmproto.RPCError{Code: vmproto.ErrCodeMethodNotFound, Message: "unknown: " + method}
			}
		}
	})

	mgr := vm.NewManager(vm.ManagerOptions{
		Config:    vm.VMConfig{BundleDir: bundleDir},
		HCS:       hcs,
		Probe:     vm.NewWindowsHostProbe(),
		Transport: mockTransport,
	})
	defer mgr.Close()

	// Wire real Windows Named Pipe server with strict peer auth + event fan-out.
	pipePath := fmt.Sprintf(`\\.\pipe\navis-cowork-e2e-%d-%d`, os.Getpid(), time.Now().UnixNano())
	pipeSrv, err := pipe.NewServer(pipe.ServerConfig{
		PipePath: pipePath,
		Handler: func(ctx context.Context, method string, params json.RawMessage) (any, error) {
			if tok, ok := pipe.ClientTokenFromContext(ctx); ok {
				ctx = vm.WithCallerToken(ctx, tok)
			}
			return mgr.HandleRPC(ctx, method, params)
		},
	})
	if err != nil {
		t.Fatalf("pipe.NewServer: %v", err)
	}
	mgr.SetEventSink(pipeSrv.BroadcastEvent)

	if err := pipeSrv.Listen(); err != nil {
		t.Fatalf("pipeSrv.Listen: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	srvDone := make(chan error, 1)
	go func() { srvDone <- pipeSrv.Serve(ctx) }()
	defer func() {
		cancel()
		<-srvDone
	}()

	// Dial over real Windows Named Pipe as client.
	conn, err := winio.DialPipeContext(ctx, pipePath)
	if err != nil {
		t.Fatalf("DialPipeContext: %v", err)
	}

	type receivedEvent struct {
		name string
		raw  json.RawMessage
	}
	evCh := make(chan receivedEvent, 32)
	client := vmproto.NewPeer(conn, nil, func(event string, params json.RawMessage) {
		evCh <- receivedEvent{name: event, raw: params}
	})
	go func() { _ = client.Serve(ctx) }()
	defer client.Close()

	// Subscribe to all events.
	var subRes vmproto.SubscribeEventsResult
	if err := client.Call(ctx, vmproto.MethodSubscribeEvents, vmproto.SubscribeEventsParams{}, &subRes); err != nil || !subRes.Subscribed {
		t.Fatalf("subscribeEvents: res=%+v err=%v", subRes, err)
	}

	// 1. configure
	var cfgRes vmproto.ConfigureResult
	if err := client.Call(ctx, vmproto.MethodConfigure, vmproto.ConfigureParams{
		SessionID: "sess-e2e",
		MemoryMB:  2048,
		CPUCount:  2,
		BundleDir: bundleDir,
	}, &cfgRes); err != nil {
		t.Fatalf("configure: %v", err)
	}
	if !cfgRes.Configured || !cfgRes.BundleReady || cfgRes.MemoryMB != 2048 {
		t.Fatalf("unexpected configure result: %+v", cfgRes)
	}

	// 2. getHostMemory
	var memRes vmproto.GetHostMemoryResult
	if err := client.Call(ctx, vmproto.MethodGetHostMemory, nil, &memRes); err != nil || memRes.TotalMB == 0 {
		t.Fatalf("getHostMemory: res=%+v err=%v", memRes, err)
	}

	// 3. Stage CA cert and proxy config before startVM (will replay on guest connect).
	var caRes vmproto.InstallCACertsResult
	if err := client.Call(ctx, vmproto.MethodInstallCACerts, vmproto.InstallCACertsParams{
		PEMCerts: []string{generateTestCA(t)},
	}, &caRes); err != nil || caRes.InstalledCount != 1 {
		t.Fatalf("installCACerts: res=%+v err=%v", caRes, err)
	}
	var proxyRes vmproto.RefreshProxyResult
	if err := client.Call(ctx, vmproto.MethodRefreshProxy, vmproto.RefreshProxyParams{
		HTTPProxy:  "http://127.0.0.1:7890",
		HTTPSProxy: "http://127.0.0.1:7890",
		NoProxy:    "localhost",
	}, &proxyRes); err != nil || !proxyRes.Applied {
		t.Fatalf("refreshProxy: res=%+v err=%v", proxyRes, err)
	}

	// 4. startVM (WaitForGuest: true) -> connects to mock guestd over mock HvSocket!
	var startRes vmproto.StartVMResult
	if err := client.Call(ctx, vmproto.MethodStartVM, vmproto.StartVMParams{
		SessionID:    "sess-e2e",
		WaitForGuest: true,
		TimeoutMs:    5000,
	}, &startRes); err != nil {
		t.Fatalf("startVM: %v", err)
	}
	if !startRes.Started || startRes.State != vmproto.VMStateRunning || !startRes.GuestConnected {
		t.Fatalf("unexpected startVM result: %+v", startRes)
	}

	// Verify HCS v2.1 JSON was created and started.
	mockTransport.mu.Lock()
	dialedID := mockTransport.dialedID
	mockTransport.mu.Unlock()
	if dialedID != testRuntimeID {
		t.Fatalf("HvSocket dialed %v instead of HCS RuntimeId %v", dialedID, testRuntimeID)
	}
	hcs.mu.Lock()
	if !hcs.started || hcs.createdJSON == "" {
		hcs.mu.Unlock()
		t.Fatal("expected HCS CreateComputeSystem + StartComputeSystem to be invoked")
	}
	hcs.mu.Unlock()

	// 5. isRunning & isGuestConnected & status
	var runRes vmproto.IsRunningResult
	if err := client.Call(ctx, vmproto.MethodIsRunning, nil, &runRes); err != nil || !runRes.Running {
		t.Fatalf("isRunning: res=%+v err=%v", runRes, err)
	}
	var connRes vmproto.IsGuestConnectedResult
	if err := client.Call(ctx, vmproto.MethodIsGuestConnected, nil, &connRes); err != nil || !connRes.Connected {
		t.Fatalf("isGuestConnected: res=%+v err=%v", connRes, err)
	}
	var statusRes vmproto.DiagnosticsResult
	if err := client.Call(ctx, vmproto.MethodStatus, nil, &statusRes); err != nil || !statusRes.GuestConnected {
		t.Fatalf("status: res=%+v err=%v", statusRes, err)
	}

	// 6. mountPath: blocked system path -> ErrCodeSystemDriveBlocked
	var dummyMount vmproto.MountPathResult
	err = client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
		ShareName: "bad",
		HostPath:  `C:\Windows`,
		Mode:      vmproto.MountModeRO,
	}, &dummyMount)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeSystemDriveBlocked {
		t.Fatalf("expected ErrCodeSystemDriveBlocked for C:\\Windows, got %v", err)
	}

	// 7. mountPath live state transitions: ro -> rw -> rwd -> off
	var mRes vmproto.MountPathResult
	for _, mode := range []vmproto.MountMode{vmproto.MountModeRO, vmproto.MountModeRW, vmproto.MountModeRWD, vmproto.MountModeOff} {
		if err := client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
			ShareName: "workspace",
			HostPath:  safeWorkspace,
			GuestPath: "/mnt/workspace",
			Mode:      mode,
		}, &mRes); err != nil {
			t.Fatalf("mountPath(%s): %v", mode, err)
		}
		if mRes.Mode != mode || mRes.Mounted != (mode != vmproto.MountModeOff) {
			t.Fatalf("mountPath(%s) unexpected result: %+v", mode, mRes)
		}
	}

	// Verify HCS ModifyComputeSystem sequence: Add(ro) + Remove(ro) + Add(rw) + Remove(rw) = 4 calls!
	// (rw -> rwd does NOT modify HCS!)
	hcs.mu.Lock()
	modCount := len(hcs.modifications)
	hcs.mu.Unlock()
	if modCount != 4 {
		t.Fatalf("HCS ModifyComputeSystem calls = %d, want 4 (ro add, ro->rw swap, off remove)", modCount)
	}

	// 8. spawn + writeStdin + isProcessRunning + kill + streamed events round-trip!
	var spawnRes vmproto.SpawnResult
	if err := client.Call(ctx, vmproto.MethodSpawn, vmproto.SpawnParams{
		ProcessID: "proc-e2e",
		Command:   "/bin/sh",
		Args:      []string{"-c", "echo hi"},
	}, &spawnRes); err != nil {
		t.Fatalf("spawn: %v", err)
	}
	if spawnRes.ProcessID != "proc-e2e" || spawnRes.PID != 777 {
		t.Fatalf("unexpected spawnRes: %+v", spawnRes)
	}

	// Verify proxy env vars were injected into spawned process.
	guestMu.Lock()
	if lastSpawnEnv["HTTP_PROXY"] != "http://127.0.0.1:7890" {
		guestMu.Unlock()
		t.Fatalf("expected HTTP_PROXY injected into spawn env, got %+v", lastSpawnEnv)
	}
	guestMu.Unlock()

	var stdinRes vmproto.WriteStdinResult
	if err := client.Call(ctx, vmproto.MethodWriteStdin, vmproto.WriteStdinParams{
		ProcessID: "proc-e2e",
		Data:      "hello\n",
	}, &stdinRes); err != nil || stdinRes.Written != 6 {
		t.Fatalf("writeStdin: res=%+v err=%v", stdinRes, err)
	}

	var procRes vmproto.IsProcessRunningResult
	if err := client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: "proc-e2e",
	}, &procRes); err != nil || !procRes.Running {
		t.Fatalf("isProcessRunning: res=%+v err=%v", procRes, err)
	}

	var killRes vmproto.KillResult
	if err := client.Call(ctx, vmproto.MethodKill, vmproto.KillParams{
		ProcessID: "proc-e2e",
		Signal:    "SIGTERM",
	}, &killRes); err != nil || !killRes.Killed {
		t.Fatalf("kill: res=%+v err=%v", killRes, err)
	}

	// 8b. exec + fsRead + fsWrite forwarding (with proxy env injection and RPC error passthrough)
	var execRes vmproto.ExecResult
	if err := client.Call(ctx, vmproto.MethodExec, vmproto.ExecParams{
		SessionID: "sess-e2e",
		Command:   "rg",
		Args:      []string{"--version"},
		Cwd:       "/sessions/sess-e2e/mnt/workspace",
		TimeoutMs: 5000,
	}, &execRes); err != nil {
		t.Fatalf("exec: %v", err)
	}
	if execRes.ExitCode != 0 || execRes.Stdout != "exec-ok:rg" {
		t.Fatalf("unexpected execRes: %+v", execRes)
	}
	guestMu.Lock()
	if lastExecEnv["HTTP_PROXY"] != "http://127.0.0.1:7890" {
		guestMu.Unlock()
		t.Fatalf("expected HTTP_PROXY injected into exec env, got %+v", lastExecEnv)
	}
	guestMu.Unlock()

	err = client.Call(ctx, vmproto.MethodExec, vmproto.ExecParams{
		Command: "ls",
		Cwd:     "/run/navis/9p/workspace",
	}, &execRes)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
		t.Fatalf("expected ErrCodePathBlocked from exec, got %v", err)
	}

	var readRes vmproto.FSReadResult
	if err := client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{
		Path: "/sessions/sess-e2e/mnt/workspace/README.md",
	}, &readRes); err != nil || readRes.Content != "file-body" {
		t.Fatalf("fsRead: res=%+v err=%v", readRes, err)
	}
	err = client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{
		Path: "/mnt/host/workspace/secret",
	}, &readRes)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
		t.Fatalf("expected ErrCodePathBlocked from fsRead, got %v", err)
	}

	var writeRes vmproto.FSWriteResult
	if err := client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
		Path:    "/sessions/sess-e2e/mnt/workspace/out.txt",
		Content: "hello-vm",
	}, &writeRes); err != nil || writeRes.BytesWritten != 8 {
		t.Fatalf("fsWrite: res=%+v err=%v", writeRes, err)
	}
	err = client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
		Path:    "/sessions/s1/mnt/ro/readonly.txt",
		Content: "x",
	}, &writeRes)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeReadOnly {
		t.Fatalf("expected ErrCodeReadOnly from fsWrite, got %v", err)
	}

	// 9. syncTime
	var timeRes vmproto.SyncTimeResult
	if err := client.Call(ctx, vmproto.MethodSyncTime, vmproto.SyncTimeParams{}, &timeRes); err != nil || !timeRes.Synced {
		t.Fatalf("syncTime: res=%+v err=%v", timeRes, err)
	}

	// 10. forwardPort create & remove
	var fwdRes vmproto.ForwardPortResult
	if err := client.Call(ctx, vmproto.MethodForwardPort, vmproto.ForwardPortParams{
		GuestPort: 3000,
	}, &fwdRes); err != nil || !fwdRes.Active || fwdRes.ListeningAddr == "" {
		t.Fatalf("forwardPort(add): res=%+v err=%v", fwdRes, err)
	}
	if err := client.Call(ctx, vmproto.MethodForwardPort, vmproto.ForwardPortParams{
		GuestPort: 3000,
		Remove:    true,
	}, &fwdRes); err != nil || fwdRes.Active {
		t.Fatalf("forwardPort(remove): res=%+v err=%v", fwdRes, err)
	}

	// Collect forwarded events and verify stdout, stderr, fs_delete_blocked, exit, vm_state_changed arrived!
	seenEvents := map[string]bool{}
	deadline := time.After(3 * time.Second)
	for !(seenEvents[vmproto.EventStdout] && seenEvents[vmproto.EventStderr] && seenEvents[vmproto.EventFSDeleteBlocked] && seenEvents[vmproto.EventExit] && seenEvents[vmproto.EventVMStateChanged]) {
		select {
		case ev := <-evCh:
			seenEvents[ev.name] = true
		case <-deadline:
			t.Fatalf("timed out waiting for expected forwarded events; got %v", seenEvents)
		}
	}

	// After exit event was processed, ActiveProcessCount should be 0.
	if got := mgr.ActiveProcessCount(); got != 0 {
		t.Fatalf("ActiveProcessCount after exit event = %d, want 0", got)
	}

	// 11. stopVM
	var stopRes vmproto.StopVMResult
	if err := client.Call(ctx, vmproto.MethodStopVM, vmproto.StopVMParams{}, &stopRes); err != nil {
		t.Fatalf("stopVM: %v", err)
	}
	if !stopRes.Stopped || stopRes.State != vmproto.VMStateStopped {
		t.Fatalf("unexpected stopVM result: %+v", stopRes)
	}

	hcs.mu.Lock()
	if !hcs.shutdown || !hcs.closed {
		hcs.mu.Unlock()
		t.Fatalf("expected HCS ShutdownComputeSystem + CloseComputeSystem, got shutdown=%v closed=%v", hcs.shutdown, hcs.closed)
	}
	hcs.mu.Unlock()

	if mgr.IsRunning().Running || mgr.IsGuestConnected().Connected {
		t.Fatalf("VM should be stopped and guest disconnected after stopVM")
	}
}
