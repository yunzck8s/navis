package stream

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeClusterProvider struct {
	mu        sync.Mutex
	restCfg   *rest.Config
	clientset kubernetes.Interface
	prefs     store.K8sCluster
	usedCount atomic.Int32
}

func (f *fakeClusterProvider) GetClusterConfig(_ context.Context, _ string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.restCfg, f.clientset, nil, nil
}

func (f *fakeClusterProvider) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	return types.ClusterSummary{ID: clusterID, Name: "test-cluster", Status: types.ClusterStatusAccessGranted}, true
}

func (f *fakeClusterProvider) ListClusterSummaries() []types.ClusterSummary {
	return nil
}

func (f *fakeClusterProvider) MarkClusterUsed(_ string) func() {
	f.usedCount.Add(1)
	return func() {
		f.usedCount.Add(-1)
	}
}

func (f *fakeClusterProvider) GetClusterPrefs(_ string) (store.K8sCluster, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.prefs, f.prefs.ID != ""
}

type fakeWatchProvider struct {
	mu          sync.Mutex
	unsubCalled atomic.Int32
	deltaCh     chan types.WatchDelta
}

func (w *fakeWatchProvider) Subscribe(_ context.Context, _ string, _ types.GVR, _ []string) (string, []types.CompactItem, string, <-chan types.WatchDelta, func(), error) {
	w.mu.Lock()
	ch := make(chan types.WatchDelta, 16)
	w.deltaCh = ch
	w.mu.Unlock()

	snapshot := []types.CompactItem{
		{UID: "uid-1", Name: "pod-a", Namespace: "default", Kind: "Pod", APIVersion: "v1", GVR: "v1/pods", Status: "Running"},
	}
	unsub := func() {
		w.unsubCalled.Add(1)
	}
	return "sub-1", snapshot, "100", ch, unsub, nil
}

func (w *fakeWatchProvider) ListResources(_ context.Context, _ string, _ types.GVR, _ []string) ([]types.CompactItem, error) {
	return nil, nil
}

func (w *fakeWatchProvider) GetResource(_ context.Context, _ string, _ types.GVR, _, _ string) (*unstructured.Unstructured, error) {
	return nil, nil
}

type fakeExecutor struct {
	fn func(ctx context.Context, opts remotecommand.StreamOptions) error
}

func (e *fakeExecutor) Stream(opts remotecommand.StreamOptions) error {
	return e.StreamWithContext(context.Background(), opts)
}

func (e *fakeExecutor) StreamWithContext(ctx context.Context, opts remotecommand.StreamOptions) error {
	return e.fn(ctx, opts)
}

func TestParseLogLine(t *testing.T) {
	fallback := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	entry := ParseLogLine("app", "2026-12-15T03:47:17.123456789Z hello world", fallback, false)
	if entry.Container != "app" || entry.Line != "hello world" {
		t.Fatalf("unexpected entry: %+v", entry)
	}
	wantTs := time.Date(2026, 12, 15, 3, 47, 17, 123456789, time.UTC).UnixMilli()
	if entry.TsMs != wantTs {
		t.Fatalf("got tsMs=%d, want %d", entry.TsMs, wantTs)
	}

	plain := ParseLogLine("sidecar", "no timestamp here", fallback, false)
	if plain.TsMs != fallback.UnixMilli() || plain.Line != "no timestamp here" {
		t.Fatalf("unexpected plain entry: %+v", plain)
	}
}

func TestLogStreamerMultiContainerConcurrencyAndMerge(t *testing.T) {
	var active atomic.Int32
	var maxActive atomic.Int32

	var containers []corev1.Container
	for i := 1; i <= 6; i++ {
		containers = append(containers, corev1.Container{Name: fmt.Sprintf("c%d", i)})
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/namespaces/default/pods/demo" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(&corev1.Pod{
				ObjectMeta: metav1.ObjectMeta{Name: "demo", Namespace: "default"},
				Spec:       corev1.PodSpec{Containers: containers},
			})
			return
		}
		if strings.HasSuffix(r.URL.Path, "/log") {
			cur := active.Add(1)
			for {
				prev := maxActive.Load()
				if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
					break
				}
			}
			time.Sleep(20 * time.Millisecond)
			active.Add(-1)

			cName := r.URL.Query().Get("container")
			switch cName {
			case "c1":
				_, _ = fmt.Fprintln(w, "2026-12-15T01:00:00.200Z c1-second")
				_, _ = fmt.Fprintln(w, "2026-12-15T01:00:00.400Z c1-fourth")
			case "c2":
				_, _ = fmt.Fprintln(w, "2026-12-15T01:00:00.100Z c2-first")
				_, _ = fmt.Fprintln(w, "2026-12-15T01:00:00.300Z c2-third")
			default:
				_, _ = fmt.Fprintf(w, "2026-12-15T01:00:01.000Z %s-last\n", cName)
			}
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	cfg := &rest.Config{Host: srv.URL}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatalf("NewForConfig: %v", err)
	}
	provider := &fakeClusterProvider{restCfg: cfg, clientset: cs}
	streamer := NewLogStreamer(provider)

	entries, err := streamer.FetchRecentLogs(context.Background(), "c1", "default", "demo", "", 100, false)
	if err != nil {
		t.Fatalf("FetchRecentLogs: %v", err)
	}
	if maxActive.Load() > 4 {
		t.Fatalf("concurrency exceeded 4: maxActive=%d", maxActive.Load())
	}
	if len(entries) != 8 {
		t.Fatalf("expected 8 merged entries, got %d", len(entries))
	}
	wantOrder := []string{"c2-first", "c1-second", "c2-third", "c1-fourth"}
	for i, w := range wantOrder {
		if entries[i].Line != w {
			t.Fatalf("entry[%d] = %q, want %q", i, entries[i].Line, w)
		}
	}
}

func TestBuildNodeShellPodSpec(t *testing.T) {
	linuxPod := BuildNodeShellPodSpec("node-1", "node-shell-abc", "", "my-pull-secret", false)
	if linuxPod.Namespace != "kube-system" || !linuxPod.Spec.HostPID || !linuxPod.Spec.HostNetwork || !linuxPod.Spec.HostIPC {
		t.Fatalf("unexpected linux node-shell pod spec: %+v", linuxPod.Spec)
	}
	if linuxPod.Spec.Containers[0].Image != defaultLinuxNodeShellImage {
		t.Fatalf("unexpected default linux image: %s", linuxPod.Spec.Containers[0].Image)
	}
	if len(linuxPod.Spec.ImagePullSecrets) != 1 || linuxPod.Spec.ImagePullSecrets[0].Name != "my-pull-secret" {
		t.Fatalf("expected pull secret on linux pod")
	}

	winPod := BuildNodeShellPodSpec("win-node", "node-shell-win", "mcr.microsoft.com/custom:1", "", true)
	if winPod.Spec.SecurityContext == nil || winPod.Spec.SecurityContext.WindowsOptions == nil || !*winPod.Spec.SecurityContext.WindowsOptions.HostProcess {
		t.Fatalf("expected HostProcess on windows node-shell pod")
	}
	if winPod.Spec.Containers[0].Image != "mcr.microsoft.com/custom:1" {
		t.Fatalf("unexpected custom image: %s", winPod.Spec.Containers[0].Image)
	}
}

func TestExecManagerPodExecNodeShellAndRunCommand(t *testing.T) {
	cs := fake.NewSimpleClientset(
		&corev1.Node{
			ObjectMeta: metav1.ObjectMeta{
				Name:   "worker-1",
				Labels: map[string]string{"kubernetes.io/os": "linux"},
			},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "app-1", Namespace: "default"},
			Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "main"}}},
		},
	)
	provider := &fakeClusterProvider{
		restCfg:   &rest.Config{Host: "http://localhost"},
		clientset: cs,
		prefs:     store.K8sCluster{ID: "cl-1", NodeShellImage: "busybox:1.36"},
	}
	mgr := NewExecManager(provider)
	mgr.podPollInterval = 10 * time.Millisecond

	var sawResize atomic.Bool
	mgr.executorFactory = func(_ *rest.Config, execURL *url.URL) (remotecommand.Executor, error) {
		return &fakeExecutor{
			fn: func(ctx context.Context, opts remotecommand.StreamOptions) error {
				if opts.Tty && opts.TerminalSizeQueue != nil {
					sz := opts.TerminalSizeQueue.Next()
					if sz != nil && sz.Width == 120 && sz.Height == 40 {
						sawResize.Store(true)
					}
					_, _ = opts.Stdout.Write([]byte("ready:" + execURL.Path + "\n"))
					buf := make([]byte, 64)
					n, _ := opts.Stdin.Read(buf)
					if n > 0 {
						_, _ = opts.Stdout.Write(buf[:n])
					}
					<-ctx.Done()
					return context.Canceled
				}
				_, _ = opts.Stdout.Write([]byte("ok-out"))
				_, _ = opts.Stderr.Write([]byte("ok-err"))
				return utilexec.CodeExitError{Err: fmt.Errorf("exit 2"), Code: 2}
			},
		}, nil
	}

	// 1. Non-interactive RunExecCommand
	res, err := mgr.RunExecCommand(context.Background(), "cl-1", "default", "app-1", "", []string{"ls", "-la"})
	if err != nil {
		t.Fatalf("RunExecCommand: %v", err)
	}
	if res.Stdout != "ok-out" || res.Stderr != "ok-err" || res.ExitCode != 2 {
		t.Fatalf("unexpected ExecResult: %+v", res)
	}

	// 2. Node Shell PTY + automatic pod running transition + defer delete on close
	go func() {
		for i := 0; i < 40; i++ {
			pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
			for _, p := range pods.Items {
				if p.Status.Phase != corev1.PodRunning {
					pCopy := p.DeepCopy()
					pCopy.Status.Phase = corev1.PodRunning
					_, _ = cs.CoreV1().Pods(nodeShellNamespace).UpdateStatus(context.Background(), pCopy, metav1.UpdateOptions{})
				}
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()

	var outBuf bytes.Buffer
	var outMu sync.Mutex
	exited := make(chan int, 1)
	sess, err := mgr.OpenPTY(context.Background(), PtyOpenRequest{
		SessionID: "s1",
		Kind:      "node_shell",
		ClusterID: "cl-1",
		NodeName:  "worker-1",
		Cols:      120,
		Rows:      40,
	}, PtyCallbacks{
		OnOutput: func(data []byte) {
			outMu.Lock()
			outBuf.Write(data)
			outMu.Unlock()
		},
		OnExit: func(code int, _ string) {
			exited <- code
		},
	})
	if err != nil {
		t.Fatalf("OpenPTY node_shell: %v", err)
	}
	if sess.NodePodName == "" || !strings.HasPrefix(sess.NodePodName, "node-shell-") {
		t.Fatalf("expected node-shell-* pod name, got %q", sess.NodePodName)
	}

	if err := mgr.WriteInput("s1", []byte("whoami\n")); err != nil {
		t.Fatalf("WriteInput: %v", err)
	}
	if err := mgr.Resize("s1", 132, 50); err != nil {
		t.Fatalf("Resize: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		outMu.Lock()
		s := outBuf.String()
		outMu.Unlock()
		if strings.Contains(s, "whoami") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !sawResize.Load() {
		t.Fatalf("expected initial terminal size to be consumed")
	}

	if err := mgr.CloseSession("s1"); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	select {
	case <-exited:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for pty exit")
	}

	// Verify ephemeral node-shell pod was cleaned up
	pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
	if len(pods.Items) != 0 {
		t.Fatalf("expected node-shell pod deleted on close, found %d", len(pods.Items))
	}
}

type mockTunnel struct {
	localPort int
	dropFirst atomic.Bool
	runCount  atomic.Int32
}

func (t *mockTunnel) Run(stopCh <-chan struct{}, readyCh chan struct{}) error {
	n := t.runCount.Add(1)
	close(readyCh)
	if n == 1 && t.dropFirst.Load() {
		return fmt.Errorf("simulated stream drop")
	}
	<-stopCh
	return nil
}

func (t *mockTunnel) LocalPort() (int, error) {
	return t.localPort, nil
}

func TestPortForwardLifecycleReconnectAndEventBus(t *testing.T) {
	cs := fake.NewSimpleClientset(
		&corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "default"},
			Spec: corev1.ServiceSpec{
				Selector: map[string]string{"app": "web"},
				Ports:    []corev1.ServicePort{{Port: 80, TargetPort: intstr.FromString("http")}},
			},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "web-pod-1",
				Namespace: "default",
				Labels:    map[string]string{"app": "web"},
			},
			Spec: corev1.PodSpec{
				Containers: []corev1.Container{{
					Name:  "nginx",
					Ports: []corev1.ContainerPort{{Name: "http", ContainerPort: 8080}},
				}},
			},
			Status: corev1.PodStatus{
				Phase: corev1.PodRunning,
				Conditions: []corev1.PodCondition{{
					Type:   corev1.PodReady,
					Status: corev1.ConditionTrue,
				}},
			},
		},
	)
	provider := &fakeClusterProvider{restCfg: &rest.Config{Host: "http://localhost"}, clientset: cs}
	bus := eventbus.New()
	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	mgr := NewPortForwardManager(provider, bus)
	mgr.reconnectDelay = 30 * time.Millisecond

	tun := &mockTunnel{localPort: 45123}
	tun.dropFirst.Store(true)

	var seenTargetPort atomic.Int32
	mgr.tunnelFactory = func(_ *rest.Config, _ kubernetes.Interface, _, _ string, _, remotePort int) (forwardTunnel, error) {
		seenTargetPort.Store(int32(remotePort))
		return tun, nil
	}

	info, err := mgr.Start(context.Background(), types.StartPortForwardRequest{
		ClusterID:  "cl-1",
		Namespace:  "default",
		TargetType: "service",
		TargetName: "web",
		RemotePort: 80,
		LocalPort:  0,
	})
	if err != nil {
		t.Fatalf("Start portforward: %v", err)
	}
	if got := seenTargetPort.Load(); got != 8080 {
		t.Fatalf("expected named targetPort resolved to 8080, got %d", got)
	}
	if info.LocalHost != "127.0.0.1" || info.LocalPort != 45123 || info.Status != "active" {
		t.Fatalf("unexpected forward info: %+v", info)
	}

	// Wait for simulated drop + reconnect (runCount reaches 2)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if tun.runCount.Load() >= 2 {
			cur := mgr.List("cl-1")
			if len(cur) == 1 && cur[0].Status == "active" {
				break
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	if tun.runCount.Load() < 2 {
		t.Fatalf("expected port-forward auto-reconnect, runCount=%d", tun.runCount.Load())
	}

	if err := mgr.Stop(info.ID); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if got := mgr.List(""); len(got) != 0 {
		t.Fatalf("expected empty active forwards after Stop, got %d", len(got))
	}

	// Verify EventBus emitted k8s.portforward.state events
	sawEvent := false
	for i := 0; i < 10; i++ {
		select {
		case ev := <-evCh:
			if ev.Type == EventPortForwardState {
				sawEvent = true
			}
		default:
		}
	}
	if !sawEvent {
		t.Fatalf("expected %s event on EventBus", EventPortForwardState)
	}
}

func TestWSHubLeaseAuthAndMultiplexing(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "p1", Namespace: "default"},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "app"}}},
	})
	provider := &fakeClusterProvider{restCfg: &rest.Config{Host: "http://localhost"}, clientset: cs}
	watcher := &fakeWatchProvider{}
	logs := NewLogStreamer(provider)
	execMgr := NewExecManager(provider)
	execMgr.executorFactory = func(_ *rest.Config, _ *url.URL) (remotecommand.Executor, error) {
		return &fakeExecutor{
			fn: func(ctx context.Context, opts remotecommand.StreamOptions) error {
				buf := make([]byte, 32)
				n, err := opts.Stdin.Read(buf)
				if n > 0 {
					_, _ = opts.Stdout.Write([]byte("echo:" + string(buf[:n])))
				}
				if err != nil && err != io.EOF {
					return err
				}
				<-ctx.Done()
				return nil
			},
		}, nil
	}

	hub := NewWSHub(provider, watcher, logs, execMgr)
	hub.pingInterval = 50 * time.Millisecond

	mux := http.NewServeMux()
	mux.HandleFunc("/ws/k8s", hub.HandleWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	defer hub.Close()

	// Unauthorized without token
	resp, err := http.Get(srv.URL + "/ws/k8s")
	if err != nil {
		t.Fatalf("GET /ws/k8s: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/k8s"
	lease, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease: %v", err)
	}
	if lease.StreamToken == "" || lease.WSURL != wsURL || lease.ExpiresAt == "" {
		t.Fatalf("invalid lease: %+v", lease)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, lease.WSURL+"?token="+lease.StreamToken, nil)
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	defer conn.CloseNow()

	// 1. Watch subscribe -> snapshot -> delta -> relist_required -> unsub
	subWatch, _ := json.Marshal(types.WsClientFrame{
		Op:        "sub.watch",
		ReqID:     "w1",
		ClusterID: "cl-1",
		GVR:       "v1/pods",
	})
	if err := conn.Write(ctx, websocket.MessageText, subWatch); err != nil {
		t.Fatalf("write sub.watch: %v", err)
	}

	readFrame := func() types.WsServerFrame {
		_, data, rErr := conn.Read(ctx)
		if rErr != nil {
			t.Fatalf("ws Read: %v", rErr)
		}
		var f types.WsServerFrame
		if uErr := json.Unmarshal(data, &f); uErr != nil {
			t.Fatalf("unmarshal frame: %v", uErr)
		}
		return f
	}

	snap := readFrame()
	if snap.Op != "watch.snapshot" || snap.ReqID != "w1" || len(snap.Items) != 1 {
		t.Fatalf("expected watch.snapshot, got %+v", snap)
	}
	liveStatus := readFrame()
	if liveStatus.Op != "watch.status" || liveStatus.ReqID != "w1" || liveStatus.WatchState != "live" {
		t.Fatalf("expected watch.status live, got %+v", liveStatus)
	}

	watcher.mu.Lock()
	dCh := watcher.deltaCh
	watcher.mu.Unlock()
	dCh <- types.WatchDelta{
		WatchState: "reconnecting",
		Attempt:    2,
		Reason:     "eof",
	}
	reconn := readFrame()
	if reconn.Op != "watch.status" || reconn.WatchState != "reconnecting" || reconn.Attempt != 2 {
		t.Fatalf("expected watch.status reconnecting, got %+v", reconn)
	}

	dCh <- types.WatchDelta{
		Seq:         1,
		DeletedUIDs: []string{"uid-1"},
	}
	delta := readFrame()
	if delta.Op != "watch.delta" || delta.Seq != 1 || len(delta.DeletedUIDs) != 1 {
		t.Fatalf("expected watch.delta, got %+v", delta)
	}

	dCh <- types.WatchDelta{RelistRequired: true, Reason: "buffer_overflow"}
	relist := readFrame()
	if relist.Op != "watch.relist_required" || relist.Reason != "buffer_overflow" {
		t.Fatalf("expected watch.relist_required, got %+v", relist)
	}

	unsubWatch, _ := json.Marshal(types.WsClientFrame{Op: "unsub.watch", ReqID: "w1"})
	_ = conn.Write(ctx, websocket.MessageText, unsubWatch)

	// 2. PTY open -> pty.in -> pty.out -> pty.close -> pty.exit
	ptyOpen, _ := json.Marshal(types.WsClientFrame{
		Op:        "pty.open",
		ReqID:     "t1",
		Kind:      "pod_exec",
		ClusterID: "cl-1",
		Namespace: "default",
		Pod:       "p1",
		Cols:      80,
		Rows:      24,
	})
	_ = conn.Write(ctx, websocket.MessageText, ptyOpen)

	ptyIn, _ := json.Marshal(types.WsClientFrame{
		Op:         "pty.in",
		ReqID:      "t1",
		DataBase64: base64.StdEncoding.EncodeToString([]byte("hi")),
	})
	_ = conn.Write(ctx, websocket.MessageText, ptyIn)

	ptyOut := readFrame()
	if ptyOut.Op != "pty.out" || ptyOut.ReqID != "t1" {
		t.Fatalf("expected pty.out, got %+v", ptyOut)
	}
	rawOut, _ := base64.StdEncoding.DecodeString(ptyOut.DataBase64)
	if string(rawOut) != "echo:hi" {
		t.Fatalf("expected echo:hi, got %q", string(rawOut))
	}

	ptyClose, _ := json.Marshal(types.WsClientFrame{Op: "pty.close", ReqID: "t1"})
	_ = conn.Write(ctx, websocket.MessageText, ptyClose)

	ptyExit := readFrame()
	if ptyExit.Op != "pty.exit" || ptyExit.ReqID != "t1" {
		t.Fatalf("expected pty.exit, got %+v", ptyExit)
	}

	if watcher.unsubCalled.Load() == 0 {
		t.Fatalf("expected watcher unsub to be invoked")
	}

	// Revoke lease check (fresh unconsumed token)
	revokeLease, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease revoke: %v", err)
	}
	if !hub.RevokeStreamToken(revokeLease.StreamToken) {
		t.Fatalf("expected RevokeStreamToken to return true")
	}
	if _, ok := hub.ValidateStreamToken(revokeLease.StreamToken); ok {
		t.Fatalf("expected revoked token to fail validation")
	}

	// Single-use consumption check: original lease token cannot be reused
	if _, resp2, dErr := websocket.Dial(ctx, lease.WSURL+"?token="+lease.StreamToken, nil); dErr == nil || (resp2 != nil && resp2.StatusCode != http.StatusUnauthorized) {
		t.Fatalf("expected already-consumed token to be rejected with 401, err=%v resp=%v", dErr, resp2)
	}
}

func TestWsServerFrameMarshalJSONNonOmittedFields(t *testing.T) {
	// 1. Empty watch.snapshot MUST emit items: [] and resourceVersion: ""
	snapBytes, err := json.Marshal(types.WsServerFrame{
		Op:    "watch.snapshot",
		ReqID: "w-empty",
	})
	if err != nil {
		t.Fatalf("marshal watch.snapshot: %v", err)
	}
	var snapMap map[string]any
	if err := json.Unmarshal(snapBytes, &snapMap); err != nil {
		t.Fatalf("unmarshal watch.snapshot: %v", err)
	}
	if len(snapMap) != 4 {
		t.Fatalf("expected exact 4 keys on watch.snapshot, got %v", snapMap)
	}
	if items, ok := snapMap["items"].([]any); !ok || len(items) != 0 {
		t.Fatalf("expected non-null empty items array, got %#v", snapMap["items"])
	}
	if rv, ok := snapMap["resourceVersion"].(string); !ok || rv != "" {
		t.Fatalf("expected string resourceVersion, got %#v", snapMap["resourceVersion"])
	}

	// 2. Partial watch.delta (seq=0, only deletedUids set) MUST emit seq, added:[], modified:[], deletedUids:[...]
	deltaBytes, err := json.Marshal(types.WsServerFrame{
		Op:          "watch.delta",
		ReqID:       "w-delta",
		Seq:         0,
		DeletedUIDs: []string{"uid-9"},
	})
	if err != nil {
		t.Fatalf("marshal watch.delta: %v", err)
	}
	var deltaMap map[string]any
	if err := json.Unmarshal(deltaBytes, &deltaMap); err != nil {
		t.Fatalf("unmarshal watch.delta: %v", err)
	}
	if len(deltaMap) != 6 {
		t.Fatalf("expected exact 6 keys on watch.delta, got %v", deltaMap)
	}
	if seq, ok := deltaMap["seq"].(float64); !ok || seq != 0 {
		t.Fatalf("expected seq=0, got %#v", deltaMap["seq"])
	}
	if added, ok := deltaMap["added"].([]any); !ok || len(added) != 0 {
		t.Fatalf("expected added=[], got %#v", deltaMap["added"])
	}
	if modified, ok := deltaMap["modified"].([]any); !ok || len(modified) != 0 {
		t.Fatalf("expected modified=[], got %#v", deltaMap["modified"])
	}
	if del, ok := deltaMap["deletedUids"].([]any); !ok || len(del) != 1 || del[0] != "uid-9" {
		t.Fatalf("expected deletedUids=[uid-9], got %#v", deltaMap["deletedUids"])
	}

	// 3. Empty log.chunk, pty.exit(0), and backpressure(0)
	logBytes, _ := json.Marshal(types.WsServerFrame{Op: "log.chunk", ReqID: "l-1"})
	var logMap map[string]any
	_ = json.Unmarshal(logBytes, &logMap)
	if entries, ok := logMap["entries"].([]any); !ok || len(entries) != 0 {
		t.Fatalf("expected entries=[], got %#v", logMap["entries"])
	}

	exitZero := 0
	exitBytes, _ := json.Marshal(types.WsServerFrame{Op: "pty.exit", ReqID: "p-1", ExitCode: &exitZero})
	var exitMap map[string]any
	_ = json.Unmarshal(exitBytes, &exitMap)
	if ec, ok := exitMap["exitCode"].(float64); !ok || ec != 0 {
		t.Fatalf("expected exitCode=0, got %#v", exitMap["exitCode"])
	}

	bpBytes, _ := json.Marshal(types.WsServerFrame{Op: "backpressure", ReqID: "b-1", DroppedCount: 0})
	var bpMap map[string]any
	_ = json.Unmarshal(bpBytes, &bpMap)
	if dc, ok := bpMap["droppedCount"].(float64); !ok || dc != 0 {
		t.Fatalf("expected droppedCount=0, got %#v", bpMap["droppedCount"])
	}

	refBytes, _ := json.Marshal(types.WsServerFrame{Op: "auth.refreshed", ReqID: "r-1", ExpiresAt: "2026-12-15T15:00:00Z"})
	var refMap map[string]any
	_ = json.Unmarshal(refBytes, &refMap)
	if refMap["op"] != "auth.refreshed" || refMap["expiresAt"] != "2026-12-15T15:00:00Z" {
		t.Fatalf("unexpected auth.refreshed JSON: %#v", refMap)
	}

	stBytes, _ := json.Marshal(types.WsServerFrame{Op: "watch.status", ReqID: "w-1", WatchState: "degraded", Attempt: 3, Reason: "timeout"})
	var stMap map[string]any
	_ = json.Unmarshal(stBytes, &stMap)
	if stMap["op"] != "watch.status" || stMap["watchState"] != "degraded" || stMap["attempt"].(float64) != 3 {
		t.Fatalf("unexpected watch.status JSON: %#v", stMap)
	}
}

func TestWSHubOriginGuardClusterScopeAndNodeShellPrefs(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Node{
		ObjectMeta: metav1.ObjectMeta{
			Name:   "worker-1",
			Labels: map[string]string{"kubernetes.io/os": "linux"},
		},
	})
	provider := &fakeClusterProvider{
		restCfg:   &rest.Config{Host: "http://localhost"},
		clientset: cs,
		prefs: store.K8sCluster{
			ID:             "cl-1",
			NodeShellImage: "custom-registry/tools:1.0",
			CustomLabels:   map[string]string{"navis.io/node-shell-pull-secret": "regcred"},
		},
	}
	watcher := &fakeWatchProvider{}
	logs := NewLogStreamer(provider)
	execMgr := NewExecManager(provider)
	execMgr.podPollInterval = 10 * time.Millisecond
	execMgr.executorFactory = func(_ *rest.Config, _ *url.URL) (remotecommand.Executor, error) {
		return &fakeExecutor{
			fn: func(ctx context.Context, opts remotecommand.StreamOptions) error {
				<-ctx.Done()
				return nil
			},
		}, nil
	}

	hub := NewWSHub(provider, watcher, logs, execMgr)
	mux := http.NewServeMux()
	mux.HandleFunc("/ws/k8s", hub.HandleWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	defer hub.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/k8s"
	lease, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease: %v", err)
	}

	// 1. Disallowed external origins -> HTTP 403
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, badOrigin := range []string{"https://evil.example.com", "http://localhost.evil.com:8080"} {
		_, resp, dErr := websocket.Dial(ctx, lease.WSURL+"?token="+lease.StreamToken, &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": []string{badOrigin}},
		})
		if dErr == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 for origin %q, got err=%v resp=%v", badOrigin, dErr, resp)
		}
	}

	// 2. Allowed origins succeed (each dial consumes a single-use token)
	for _, goodOrigin := range []string{"file://", "app://navis", "http://127.0.0.1:5173", "http://localhost:3000"} {
		originLease, lErr := hub.IssueStreamLease("cl-1", wsURL)
		if lErr != nil {
			t.Fatalf("IssueStreamLease for origin %q: %v", goodOrigin, lErr)
		}
		c, _, dErr := websocket.Dial(ctx, originLease.WSURL+"?token="+originLease.StreamToken, &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": []string{goodOrigin}},
		})
		if dErr != nil {
			t.Fatalf("expected origin %q to succeed, got %v", goodOrigin, dErr)
		}
		_ = c.Close(websocket.StatusNormalClosure, "")
	}

	// 3. Scoped clusterId mismatch -> watch.error forbidden_cluster_scope
	scopeLease, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease scope: %v", err)
	}
	conn, _, err := websocket.Dial(ctx, scopeLease.WSURL+"?token="+scopeLease.StreamToken, nil)
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	defer conn.CloseNow()

	badScope, _ := json.Marshal(types.WsClientFrame{
		Op:        "sub.watch",
		ReqID:     "w-bad",
		ClusterID: "cl-other",
		GVR:       "v1/pods",
	})
	if err := conn.Write(ctx, websocket.MessageText, badScope); err != nil {
		t.Fatalf("write badScope: %v", err)
	}
	_, msg, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read error frame: %v", err)
	}
	var errFrame types.WsServerFrame
	if err := json.Unmarshal(msg, &errFrame); err != nil {
		t.Fatalf("unmarshal error frame: %v", err)
	}
	if errFrame.Op != "watch.error" || errFrame.Code != "forbidden_cluster_scope" || errFrame.ReqID != "w-bad" {
		t.Fatalf("expected forbidden_cluster_scope watch.error, got %+v", errFrame)
	}

	// 4. Node shell open via WS propagates NodeShellImage and CustomLabels["navis.io/node-shell-pull-secret"]
	go func() {
		for i := 0; i < 40; i++ {
			pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
			for _, p := range pods.Items {
				if p.Status.Phase != corev1.PodRunning {
					pCopy := p.DeepCopy()
					pCopy.Status.Phase = corev1.PodRunning
					_, _ = cs.CoreV1().Pods(nodeShellNamespace).UpdateStatus(context.Background(), pCopy, metav1.UpdateOptions{})
				}
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()

	ptyOpen, _ := json.Marshal(types.WsClientFrame{
		Op:        "pty.open",
		ReqID:     "ns-1",
		Kind:      "node_shell",
		ClusterID: "cl-1",
		NodeName:  "worker-1",
		Cols:      80,
		Rows:      24,
	})
	if err := conn.Write(ctx, websocket.MessageText, ptyOpen); err != nil {
		t.Fatalf("write pty.open: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	var createdPod *corev1.Pod
	for time.Now().Before(deadline) {
		pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
		if len(pods.Items) > 0 {
			createdPod = &pods.Items[0]
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if createdPod == nil {
		t.Fatalf("expected node-shell pod to be created")
	}
	if createdPod.Spec.Containers[0].Image != "custom-registry/tools:1.0" {
		t.Fatalf("expected custom NodeShellImage, got %s", createdPod.Spec.Containers[0].Image)
	}
	if len(createdPod.Spec.ImagePullSecrets) != 1 || createdPod.Spec.ImagePullSecrets[0].Name != "regcred" {
		t.Fatalf("expected pull secret regcred on node-shell pod, got %+v", createdPod.Spec.ImagePullSecrets)
	}
	ptyClose, _ := json.Marshal(types.WsClientFrame{Op: "pty.close", ReqID: "ns-1"})
	_ = conn.Write(ctx, websocket.MessageText, ptyClose)
}

func TestWSHubAuthRefreshAndDiscoveryInferGVR(t *testing.T) {
	cs := fake.NewSimpleClientset()
	cs.Resources = []*metav1.APIResourceList{
		{
			GroupVersion: "cert-manager.io/v1",
			APIResources: []metav1.APIResource{
				{Name: "clusterissuers", Namespaced: false, Kind: "ClusterIssuer"},
				{Name: "certificates", Namespaced: true, Kind: "Certificate"},
			},
		},
	}
	provider := &fakeClusterProvider{restCfg: &rest.Config{Host: "http://localhost"}, clientset: cs}
	watcher := &fakeWatchProvider{}
	hub := NewWSHub(provider, watcher, nil, nil)

	// 1. Discovery-aware inferNamespacedGVR
	for _, clusterScoped := range []string{
		"networking.k8s.io/v1/ingressclasses",
		"scheduling.k8s.io/v1/priorityclasses",
		"admissionregistration.k8s.io/v1/mutatingwebhookconfigurations",
		"admissionregistration.k8s.io/v1/validatingwebhookconfigurations",
		"storage.k8s.io/v1/volumeattachments",
		"cert-manager.io/v1/clusterissuers",
	} {
		gvr, _ := types.ParseGVR(clusterScoped)
		inferred := hub.inferNamespacedGVR(context.Background(), "cl-1", gvr, nil)
		if inferred.Namespaced {
			t.Fatalf("expected %s to be inferred as cluster-scoped (Namespaced=false)", clusterScoped)
		}
	}
	certGVR, _ := types.ParseGVR("cert-manager.io/v1/certificates")
	if !hub.inferNamespacedGVR(context.Background(), "cl-1", certGVR, nil).Namespaced {
		t.Fatalf("expected cert-manager.io/v1/certificates to be namespaced")
	}

	// 2. auth.refresh in-band lease renewal
	mux := http.NewServeMux()
	mux.HandleFunc("/ws/k8s", hub.HandleWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	defer hub.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/k8s"
	lease1, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease 1: %v", err)
	}
	lease2, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease 2: %v", err)
	}
	otherScopeLease, err := hub.IssueStreamLease("cl-2", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease other: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, lease1.WSURL+"?token="+lease1.StreamToken, nil)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer conn.CloseNow()

	// Valid auth.refresh returns auth.refreshed
	reqValid, _ := json.Marshal(types.WsClientFrame{
		Op:          "auth.refresh",
		ReqID:       "auth-1",
		StreamToken: lease2.StreamToken,
	})
	if err := conn.Write(ctx, websocket.MessageText, reqValid); err != nil {
		t.Fatalf("write auth.refresh: %v", err)
	}
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read auth.refreshed: %v", err)
	}
	var resValid types.WsServerFrame
	_ = json.Unmarshal(data, &resValid)
	if resValid.Op != "auth.refreshed" || resValid.ReqID != "auth-1" || resValid.ExpiresAt == "" {
		t.Fatalf("expected auth.refreshed, got %+v", resValid)
	}

	// Invalid token returns watch.error unauthorized and closes socket
	reqBad, _ := json.Marshal(types.WsClientFrame{
		Op:          "auth.refresh",
		ReqID:       "auth-2",
		StreamToken: "bogus-token",
	})
	_ = conn.Write(ctx, websocket.MessageText, reqBad)
	_, data, err = conn.Read(ctx)
	if err != nil {
		t.Fatalf("read watch.error: %v", err)
	}
	var resBad types.WsServerFrame
	_ = json.Unmarshal(data, &resBad)
	if resBad.Op != "watch.error" || resBad.Code != "unauthorized" || resBad.ReqID != "auth-2" {
		t.Fatalf("expected unauthorized watch.error, got %+v", resBad)
	}
	if _, _, rErr := conn.Read(ctx); rErr == nil {
		t.Fatalf("expected socket to close after invalid auth.refresh")
	}

	// Mismatched cluster scope returns watch.error unauthorized and closes socket
	lease3, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease 3: %v", err)
	}
	conn2, _, err := websocket.Dial(ctx, lease3.WSURL+"?token="+lease3.StreamToken, nil)
	if err != nil {
		t.Fatalf("Dial conn2: %v", err)
	}
	defer conn2.CloseNow()
	reqScope, _ := json.Marshal(types.WsClientFrame{
		Op:          "auth.refresh",
		ReqID:       "auth-3",
		StreamToken: otherScopeLease.StreamToken,
	})
	_ = conn2.Write(ctx, websocket.MessageText, reqScope)
	_, data, err = conn2.Read(ctx)
	if err != nil {
		t.Fatalf("read scope error: %v", err)
	}
	var resScope types.WsServerFrame
	_ = json.Unmarshal(data, &resScope)
	if resScope.Op != "watch.error" || resScope.Code != "unauthorized" || resScope.ReqID != "auth-3" {
		t.Fatalf("expected scope unauthorized watch.error, got %+v", resScope)
	}
	if _, _, rErr := conn2.Read(ctx); rErr == nil {
		t.Fatalf("expected socket to close after scope mismatch auth.refresh")
	}
}

func TestWSHubLeaseExpiryTimerSameReqIDNoLeakAndNodeShellOverride(t *testing.T) {
	cs := fake.NewSimpleClientset(&corev1.Node{
		ObjectMeta: metav1.ObjectMeta{
			Name:   "worker-1",
			Labels: map[string]string{"kubernetes.io/os": "linux"},
		},
	})
	provider := &fakeClusterProvider{
		restCfg:   &rest.Config{Host: "http://localhost"},
		clientset: cs,
		prefs:     store.K8sCluster{ID: "cl-1", NodeShellImage: "prefs/image:1.0"},
	}
	watcher := &fakeWatchProvider{}
	execMgr := NewExecManager(provider)
	execMgr.podPollInterval = 10 * time.Millisecond
	execMgr.executorFactory = func(_ *rest.Config, _ *url.URL) (remotecommand.Executor, error) {
		return &fakeExecutor{
			fn: func(ctx context.Context, _ remotecommand.StreamOptions) error {
				<-ctx.Done()
				return nil
			},
		}, nil
	}
	hub := NewWSHub(provider, watcher, nil, execMgr)
	hub.leaseTTL = 120 * time.Millisecond

	mux := http.NewServeMux()
	mux.HandleFunc("/ws/k8s", hub.HandleWS)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	defer hub.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws/k8s"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// 1. Unscoped lease narrows scope on auth.refresh and closes when lease expires without refresh
	unscoped, err := hub.IssueStreamLease("", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease unscoped: %v", err)
	}
	scopedRefresh, err := hub.IssueStreamLease("cl-1", wsURL)
	if err != nil {
		t.Fatalf("IssueStreamLease scoped: %v", err)
	}
	conn, _, err := websocket.Dial(ctx, unscoped.WSURL+"?token="+unscoped.StreamToken, nil)
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer conn.CloseNow()

	refFrame, _ := json.Marshal(types.WsClientFrame{
		Op:          "auth.refresh",
		ReqID:       "ref-1",
		StreamToken: scopedRefresh.StreamToken,
	})
	_ = conn.Write(ctx, websocket.MessageText, refFrame)
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read auth.refreshed: %v", err)
	}
	var refRes types.WsServerFrame
	_ = json.Unmarshal(data, &refRes)
	if refRes.Op != "auth.refreshed" {
		t.Fatalf("expected auth.refreshed, got %+v", refRes)
	}

	// Narrowed scope now rejects cl-2
	badCluster, _ := json.Marshal(types.WsClientFrame{
		Op:        "sub.watch",
		ReqID:     "w-bad",
		ClusterID: "cl-2",
		GVR:       "v1/pods",
	})
	_ = conn.Write(ctx, websocket.MessageText, badCluster)
	_, data, err = conn.Read(ctx)
	if err != nil {
		t.Fatalf("read scope err: %v", err)
	}
	var scopeRes types.WsServerFrame
	_ = json.Unmarshal(data, &scopeRes)
	if scopeRes.Op != "watch.error" || scopeRes.Code != "forbidden_cluster_scope" {
		t.Fatalf("expected forbidden_cluster_scope after scope narrowing, got %+v", scopeRes)
	}

	//Wait for expiry timer to close the session automatically
	if _, _, expErr := conn.Read(ctx); expErr == nil {
		t.Fatalf("expected WS session to close after lease expiry")
	}

	// 2. Same-reqId sub.watch replacement does not leak/delete newer entry & frame.NodeShellImage overrides prefs
	hub.leaseTTL = 5 * time.Second
	l2, _ := hub.IssueStreamLease("cl-1", wsURL)
	conn2, _, err := websocket.Dial(ctx, l2.WSURL+"?token="+l2.StreamToken, nil)
	if err != nil {
		t.Fatalf("Dial conn2: %v", err)
	}
	defer conn2.CloseNow()

	for _, g := range []string{"v1/pods", "v1/services"} {
		f, _ := json.Marshal(types.WsClientFrame{
			Op:        "sub.watch",
			ReqID:     "same-req",
			ClusterID: "cl-1",
			GVR:       g,
		})
		_ = conn2.Write(ctx, websocket.MessageText, f)
	}
	// Read frames until second watch.snapshot arrives, then unsub.watch must cancel second subscription cleanly
	snapCount := 0
	for snapCount < 2 {
		_, d, rErr := conn2.Read(ctx)
		if rErr != nil {
			t.Fatalf("read sub frames: %v", rErr)
		}
		var sf types.WsServerFrame
		_ = json.Unmarshal(d, &sf)
		if sf.Op == "watch.snapshot" {
			snapCount++
		}
	}
	unsubF, _ := json.Marshal(types.WsClientFrame{Op: "unsub.watch", ReqID: "same-req"})
	_ = conn2.Write(ctx, websocket.MessageText, unsubF)

	deadline := time.Now().Add(2 * time.Second)
	for watcher.unsubCalled.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if watcher.unsubCalled.Load() < 2 {
		t.Fatalf("expected both replaced and active watches unsubscribed, got unsubCalled=%d", watcher.unsubCalled.Load())
	}

	// 3. pty.open node_shell prefers frame.NodeShellImage
	go func() {
		for i := 0; i < 40; i++ {
			pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
			for _, p := range pods.Items {
				if p.Status.Phase != corev1.PodRunning {
					pc := p.DeepCopy()
					pc.Status.Phase = corev1.PodRunning
					_, _ = cs.CoreV1().Pods(nodeShellNamespace).UpdateStatus(context.Background(), pc, metav1.UpdateOptions{})
				}
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	ptyOpen, _ := json.Marshal(types.WsClientFrame{
		Op:             "pty.open",
		ReqID:          "ns-override",
		Kind:           "node_shell",
		ClusterID:      "cl-1",
		NodeName:       "worker-1",
		NodeShellImage: "override/tools:2.0",
		Cols:           80,
		Rows:           24,
	})
	_ = conn2.Write(ctx, websocket.MessageText, ptyOpen)
	deadline = time.Now().Add(2 * time.Second)
	var podImg string
	for time.Now().Before(deadline) {
		pods, _ := cs.CoreV1().Pods(nodeShellNamespace).List(context.Background(), metav1.ListOptions{})
		if len(pods.Items) > 0 {
			podImg = pods.Items[0].Spec.Containers[0].Image
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if podImg != "override/tools:2.0" {
		t.Fatalf("expected frame.NodeShellImage override/tools:2.0, got %q", podImg)
	}
}
