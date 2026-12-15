package stream

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	nodeShellNamespace         = "kube-system"
	defaultLinuxNodeShellImage = "alpine:3.20"
	defaultWinNodeShellImage   = "mcr.microsoft.com/windows/nanoserver:ltsc2022"
	nodeShellReadyTimeout      = 60 * time.Second
	nodeShellCleanupTimeout    = 15 * time.Second
)

// PtyOpenRequest describes a Pod Exec or Node Shell PTY session request.
type PtyOpenRequest struct {
	SessionID  string
	Kind       string // pod_exec | node_shell
	ClusterID  string
	Namespace  string
	Pod        string
	Container  string
	NodeName   string
	Shell      string
	Cols       uint16
	Rows       uint16
	Image      string
	PullSecret string
}

// PtyCallbacks receives streaming PTY output and exit notifications.
type PtyCallbacks struct {
	OnOutput func(data []byte)
	OnExit   func(exitCode int, reason string)
}

// ExecResult captures the output of a non-interactive RunExecCommand call.
type ExecResult struct {
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	ExitCode int    `json:"exitCode"`
}

// PtySession represents a live interactive Pod Exec or Node Shell session.
type PtySession struct {
	ID          string
	ClusterID   string
	Kind        string
	NodePodName string

	cancel      context.CancelFunc
	stdinW      *io.PipeWriter
	sizeQueue   *terminalSizeQueue
	closeOnce   sync.Once
	cleanupFunc func()
}

type nodeShellPodRef struct {
	clusterID string
	namespace string
	podName   string
}

type executorFactoryFn func(cfg *rest.Config, execURL *url.URL) (remotecommand.Executor, error)

// ExecManager manages interactive PTY sessions (Pod Exec + ephemeral Node Shell
// Pods) and one-shot non-interactive command execution.
type ExecManager struct {
	clients types.ClusterClientProvider

	mu              sync.Mutex
	sessions        map[string]*PtySession
	nodeShellPods   map[string]nodeShellPodRef
	executorFactory executorFactoryFn
	podPollInterval time.Duration
}

// NewExecManager constructs an ExecManager backed by ClusterClientProvider.
func NewExecManager(clients types.ClusterClientProvider) *ExecManager {
	return &ExecManager{
		clients:         clients,
		sessions:        make(map[string]*PtySession),
		nodeShellPods:   make(map[string]nodeShellPodRef),
		executorFactory: defaultExecutorFactory,
		podPollInterval: 250 * time.Millisecond,
	}
}

func defaultExecutorFactory(cfg *rest.Config, execURL *url.URL) (remotecommand.Executor, error) {
	wsExec, wsErr := remotecommand.NewWebSocketExecutor(cfg, "GET", execURL.String())
	spdyExec, spdyErr := remotecommand.NewSPDYExecutor(cfg, "POST", execURL)
	if wsErr != nil && spdyErr != nil {
		return nil, fmt.Errorf("create exec transport: ws=%v, spdy=%v", wsErr, spdyErr)
	}
	if wsErr != nil {
		return spdyExec, nil
	}
	if spdyErr != nil {
		return wsExec, nil
	}
	return remotecommand.NewFallbackExecutor(wsExec, spdyExec, func(err error) bool {
		return httpstream.IsUpgradeFailure(err) || httpstream.IsHTTPSProxyError(err)
	})
}

// OpenPTY starts an interactive Pod Exec or ephemeral Node Shell PTY session.
func (m *ExecManager) OpenPTY(ctx context.Context, req PtyOpenRequest, cb PtyCallbacks) (*PtySession, error) {
	if m.clients == nil {
		return nil, errors.New("cluster client provider is nil")
	}
	if req.SessionID == "" {
		return nil, errors.New("sessionId is required")
	}
	if req.ClusterID == "" {
		return nil, errors.New("clusterId is required")
	}

	kind := req.Kind
	if kind == "" {
		kind = "pod_exec"
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	restCfg, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		release()
		return nil, fmt.Errorf("get cluster client: %w", err)
	}

	sessionCtx, cancel := context.WithCancel(ctx)
	targetNS := req.Namespace
	targetPod := req.Pod
	targetContainer := req.Container
	var cmd []string
	var nodeShellPod string

	cleanupNodePod := func() {}

	switch kind {
	case "pod_exec":
		if targetNS == "" || targetPod == "" {
			cancel()
			release()
			return nil, errors.New("namespace and pod are required for pod_exec")
		}
		if targetContainer == "" {
			pod, getErr := clientset.CoreV1().Pods(targetNS).Get(sessionCtx, targetPod, metav1.GetOptions{})
			if getErr == nil && len(pod.Spec.Containers) > 0 {
				targetContainer = pod.Spec.Containers[0].Name
			}
		}
		if strings.TrimSpace(req.Shell) != "" {
			cmd = []string{strings.TrimSpace(req.Shell)}
		} else {
			cmd = []string{"sh", "-c", "command -v bash >/dev/null 2>&1 && exec bash || exec sh"}
		}

	case "node_shell":
		if strings.TrimSpace(req.NodeName) == "" {
			cancel()
			release()
			return nil, errors.New("nodeName is required for node_shell")
		}
		node, nodeErr := clientset.CoreV1().Nodes().Get(sessionCtx, req.NodeName, metav1.GetOptions{})
		if nodeErr != nil {
			cancel()
			release()
			return nil, fmt.Errorf("get node %s: %w", req.NodeName, nodeErr)
		}
		isWindows := isWindowsNode(node)
		image := strings.TrimSpace(req.Image)
		pullSecret := strings.TrimSpace(req.PullSecret)
		if image == "" || pullSecret == "" {
			if prefs, ok := m.clients.GetClusterPrefs(req.ClusterID); ok {
				if image == "" {
					image = strings.TrimSpace(prefs.NodeShellImage)
				}
				if pullSecret == "" && prefs.CustomLabels != nil {
					pullSecret = strings.TrimSpace(prefs.CustomLabels["navis.io/node-shell-pull-secret"])
				}
			}
		}

		podName := "node-shell-" + randomHex(6)
		podSpec := BuildNodeShellPodSpec(req.NodeName, podName, image, pullSecret, isWindows)
		created, createErr := clientset.CoreV1().Pods(nodeShellNamespace).Create(sessionCtx, podSpec, metav1.CreateOptions{})
		if createErr != nil {
			cancel()
			release()
			return nil, fmt.Errorf("create node-shell pod: %w", createErr)
		}
		nodeShellPod = created.Name
		targetNS = nodeShellNamespace
		targetPod = created.Name
		targetContainer = "shell"

		podRefKey := req.ClusterID + "/" + nodeShellNamespace + "/" + created.Name
		m.mu.Lock()
		m.nodeShellPods[podRefKey] = nodeShellPodRef{
			clusterID: req.ClusterID,
			namespace: nodeShellNamespace,
			podName:   created.Name,
		}
		m.mu.Unlock()

		var podCleanOnce sync.Once
		cleanupNodePod = func() {
			podCleanOnce.Do(func() {
				m.deleteNodeShellPod(clientset, req.ClusterID, nodeShellNamespace, created.Name)
			})
		}

		waitCtx, waitCancel := context.WithTimeout(sessionCtx, nodeShellReadyTimeout)
		waitErr := m.waitForPodRunning(waitCtx, clientset, nodeShellNamespace, created.Name)
		waitCancel()
		if waitErr != nil {
			cleanupNodePod()
			cancel()
			release()
			return nil, fmt.Errorf("wait for node-shell pod ready: %w", waitErr)
		}

		if isWindows {
			shell := strings.TrimSpace(req.Shell)
			if shell == "" {
				shell = "powershell.exe"
			}
			cmd = []string{shell}
		} else {
			shell := strings.TrimSpace(req.Shell)
			if shell == "" {
				cmd = []string{"nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "--", "/bin/sh", "-c", "command -v bash >/dev/null 2>&1 && exec bash || exec sh"}
			} else {
				cmd = []string{"nsenter", "--target", "1", "--mount", "--uts", "--ipc", "--net", "--pid", "--", shell}
			}
		}

	default:
		cancel()
		release()
		return nil, fmt.Errorf("unsupported pty kind %q", req.Kind)
	}

	execURL, err := buildPodExecURL(clientset, restCfg, targetNS, targetPod, targetContainer, cmd, true, true, true, true)
	if err != nil {
		cleanupNodePod()
		cancel()
		release()
		return nil, err
	}

	executor, err := m.executorFactory(restCfg, execURL)
	if err != nil {
		cleanupNodePod()
		cancel()
		release()
		return nil, err
	}

	stdinR, stdinW := io.Pipe()
	sizeQueue := newTerminalSizeQueue(req.Cols, req.Rows)

	sess := &PtySession{
		ID:          req.SessionID,
		ClusterID:   req.ClusterID,
		Kind:        kind,
		NodePodName: nodeShellPod,
		cancel:      cancel,
		stdinW:      stdinW,
		sizeQueue:   sizeQueue,
		cleanupFunc: func() {
			cancel()
			_ = stdinW.Close()
			_ = stdinR.Close()
			sizeQueue.Close()
			cleanupNodePod()
			release()
		},
	}

	m.mu.Lock()
	if prev, exists := m.sessions[req.SessionID]; exists {
		m.mu.Unlock()
		_ = prev.Close()
		m.mu.Lock()
	}
	m.sessions[req.SessionID] = sess
	m.mu.Unlock()

	outWriter := &callbackWriter{fn: cb.OnOutput}

	go func() {
		defer func() {
			m.mu.Lock()
			if cur, ok := m.sessions[req.SessionID]; ok && cur == sess {
				delete(m.sessions, req.SessionID)
			}
			m.mu.Unlock()
			sess.closeResources()
		}()

		streamErr := executor.StreamWithContext(sessionCtx, remotecommand.StreamOptions{
			Stdin:             stdinR,
			Stdout:            outWriter,
			Stderr:            outWriter,
			Tty:               true,
			TerminalSizeQueue: sizeQueue,
		})

		exitCode := 0
		reason := ""
		if streamErr != nil {
			reason = streamErr.Error()
			var codeErr utilexec.CodeExitError
			if errors.As(streamErr, &codeErr) {
				exitCode = codeErr.ExitStatus()
			} else if errors.Is(streamErr, context.Canceled) {
				exitCode = 0
				reason = "closed"
			} else {
				exitCode = 1
			}
		}
		if cb.OnExit != nil {
			cb.OnExit(exitCode, reason)
		}
	}()

	return sess, nil
}

// WriteInput writes raw terminal bytes to an active PTY session.
func (m *ExecManager) WriteInput(sessionID string, data []byte) error {
	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("pty session %q not found", sessionID)
	}
	if len(data) == 0 {
		return nil
	}
	_, err := sess.stdinW.Write(data)
	return err
}

// Resize forwards terminal dimension updates to an active PTY session.
func (m *ExecManager) Resize(sessionID string, cols, rows uint16) error {
	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("pty session %q not found", sessionID)
	}
	sess.sizeQueue.Push(cols, rows)
	return nil
}

// CloseSession closes an active PTY session and triggers ephemeral Pod cleanup.
func (m *ExecManager) CloseSession(sessionID string) error {
	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()
	if !ok {
		return nil
	}
	return sess.Close()
}

// CloseAll terminates all active PTY sessions and deletes any remaining node-shell Pods.
func (m *ExecManager) CloseAll() {
	m.mu.Lock()
	sessions := make([]*PtySession, 0, len(m.sessions))
	for id, s := range m.sessions {
		sessions = append(sessions, s)
		delete(m.sessions, id)
	}
	pods := make([]nodeShellPodRef, 0, len(m.nodeShellPods))
	for k, ref := range m.nodeShellPods {
		pods = append(pods, ref)
		delete(m.nodeShellPods, k)
	}
	m.mu.Unlock()

	for _, s := range sessions {
		_ = s.Close()
	}

	if len(pods) > 0 && m.clients != nil {
		ctx, cancel := context.WithTimeout(context.Background(), nodeShellCleanupTimeout)
		defer cancel()
		for _, ref := range pods {
			_, cs, _, err := m.clients.GetClusterConfig(ctx, ref.clusterID)
			if err == nil && cs != nil {
				m.deleteNodeShellPod(cs, ref.clusterID, ref.namespace, ref.podName)
			}
		}
	}
}

// Close stops the PTY session and releases its resources.
func (s *PtySession) Close() error {
	s.closeResources()
	return nil
}

func (s *PtySession) closeResources() {
	s.closeOnce.Do(func() {
		if s.cleanupFunc != nil {
			s.cleanupFunc()
		}
	})
}

// RunExecCommand executes a non-interactive command inside a Pod container and
// returns stdout, stderr, and exitCode (used by MCP k8s_exec_command).
func (m *ExecManager) RunExecCommand(
	ctx context.Context,
	clusterID, namespace, pod, container string,
	command []string,
) (ExecResult, error) {
	if m.clients == nil {
		return ExecResult{}, errors.New("cluster client provider is nil")
	}
	if clusterID == "" || namespace == "" || pod == "" {
		return ExecResult{}, errors.New("clusterId, namespace, and pod are required")
	}
	if len(command) == 0 {
		return ExecResult{}, errors.New("command is required")
	}

	release := m.clients.MarkClusterUsed(clusterID)
	defer release()

	restCfg, clientset, _, err := m.clients.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return ExecResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	targetContainer := strings.TrimSpace(container)
	if targetContainer == "" {
		p, getErr := clientset.CoreV1().Pods(namespace).Get(ctx, pod, metav1.GetOptions{})
		if getErr != nil {
			return ExecResult{}, fmt.Errorf("get pod %s/%s: %w", namespace, pod, getErr)
		}
		if len(p.Spec.Containers) == 0 {
			return ExecResult{}, fmt.Errorf("pod %s/%s has no containers", namespace, pod)
		}
		targetContainer = p.Spec.Containers[0].Name
	}

	execURL, err := buildPodExecURL(clientset, restCfg, namespace, pod, targetContainer, command, false, true, true, false)
	if err != nil {
		return ExecResult{}, err
	}

	executor, err := m.executorFactory(restCfg, execURL)
	if err != nil {
		return ExecResult{}, err
	}

	var stdout, stderr bytes.Buffer
	streamErr := executor.StreamWithContext(ctx, remotecommand.StreamOptions{
		Stdout: &stdout,
		Stderr: &stderr,
		Tty:    false,
	})

	res := ExecResult{
		Stdout:   stdout.String(),
		Stderr:   stderr.String(),
		ExitCode: 0,
	}
	if streamErr != nil {
		var codeErr utilexec.CodeExitError
		if errors.As(streamErr, &codeErr) {
			res.ExitCode = codeErr.ExitStatus()
			return res, nil
		}
		res.ExitCode = 1
		return res, streamErr
	}
	return res, nil
}

// BuildNodeShellPodSpec builds the ephemeral kube-system Pod manifest used for
// Linux nsenter or Windows hostProcess node shell sessions.
func BuildNodeShellPodSpec(nodeName, podName, image, pullSecret string, isWindows bool) *corev1.Pod {
	if image == "" {
		if isWindows {
			image = defaultWinNodeShellImage
		} else {
			image = defaultLinuxNodeShellImage
		}
	}

	var pullSecrets []corev1.LocalObjectReference
	if pullSecret != "" {
		pullSecrets = []corev1.LocalObjectReference{{Name: pullSecret}}
	}

	tolerations := []corev1.Toleration{{Operator: corev1.TolerationOpExists}}
	container := corev1.Container{
		Name:            "shell",
		Image:           image,
		ImagePullPolicy: corev1.PullIfNotPresent,
	}

	spec := corev1.PodSpec{
		NodeName:         nodeName,
		RestartPolicy:    corev1.RestartPolicyNever,
		HostNetwork:      true,
		Tolerations:      tolerations,
		ImagePullSecrets: pullSecrets,
	}

	if isWindows {
		hostProcess := true
		user := "NT AUTHORITY\\SYSTEM"
		container.Command = []string{"powershell.exe", "-NoLogo", "-Command", "Start-Sleep -Seconds 86400"}
		container.SecurityContext = &corev1.SecurityContext{
			WindowsOptions: &corev1.WindowsSecurityContextOptions{
				HostProcess:   &hostProcess,
				RunAsUserName: &user,
			},
		}
		spec.SecurityContext = &corev1.PodSecurityContext{
			WindowsOptions: &corev1.WindowsSecurityContextOptions{
				HostProcess:   &hostProcess,
				RunAsUserName: &user,
			},
		}
	} else {
		privileged := true
		spec.HostPID = true
		spec.HostIPC = true
		container.Command = []string{"sh", "-c", "sleep 86400"}
		container.SecurityContext = &corev1.SecurityContext{
			Privileged: &privileged,
		}
	}

	spec.Containers = []corev1.Container{container}
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      podName,
			Namespace: nodeShellNamespace,
			Labels: map[string]string{
				"app.kubernetes.io/managed-by": "navis",
				"navis.io/node-shell":          "true",
			},
		},
		Spec: spec,
	}
}

func (m *ExecManager) waitForPodRunning(ctx context.Context, clientset kubernetes.Interface, namespace, name string) error {
	interval := m.podPollInterval
	if interval <= 0 {
		interval = 250 * time.Millisecond
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		pod, err := clientset.CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
		if err == nil {
			switch pod.Status.Phase {
			case corev1.PodRunning:
				return nil
			case corev1.PodFailed, corev1.PodSucceeded:
				return fmt.Errorf("node-shell pod entered terminal phase %s", pod.Status.Phase)
			}
		} else if apierrors.IsNotFound(err) {
			return fmt.Errorf("node-shell pod %s/%s deleted unexpectedly", namespace, name)
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

func (m *ExecManager) deleteNodeShellPod(clientset kubernetes.Interface, clusterID, namespace, name string) {
	podRefKey := clusterID + "/" + namespace + "/" + name
	m.mu.Lock()
	delete(m.nodeShellPods, podRefKey)
	m.mu.Unlock()

	delCtx, cancel := context.WithTimeout(context.Background(), nodeShellCleanupTimeout)
	defer cancel()
	zero := int64(0)
	prop := metav1.DeletePropagationBackground
	_ = clientset.CoreV1().Pods(namespace).Delete(delCtx, name, metav1.DeleteOptions{
		GracePeriodSeconds: &zero,
		PropagationPolicy:  &prop,
	})
}

func buildPodExecURL(
	clientset kubernetes.Interface,
	cfg *rest.Config,
	namespace, pod, container string,
	command []string,
	stdin, stdout, stderr, tty bool,
) (*url.URL, error) {
	opts := &corev1.PodExecOptions{
		Container: container,
		Command:   command,
		Stdin:     stdin,
		Stdout:    stdout,
		Stderr:    stderr,
		TTY:       tty,
	}
	rawRC := clientset.CoreV1().RESTClient()
	if typedRC, ok := rawRC.(*rest.RESTClient); rawRC != nil && (!ok || typedRC != nil) {
		return rawRC.Post().
			Resource("pods").
			Name(pod).
			Namespace(namespace).
			SubResource("exec").
			VersionedParams(opts, scheme.ParameterCodec).
			URL(), nil
	}
	// Fallback when using fake.Clientset where RESTClient() is nil.
	base := "http://localhost"
	if cfg != nil && cfg.Host != "" {
		base = cfg.Host
	}
	u, err := url.Parse(strings.TrimRight(base, "/") + fmt.Sprintf("/api/v1/namespaces/%s/pods/%s/exec", namespace, pod))
	if err != nil {
		return nil, err
	}
	q := u.Query()
	if container != "" {
		q.Set("container", container)
	}
	for _, c := range command {
		q.Add("command", c)
	}
	q.Set("stdin", fmt.Sprintf("%t", stdin))
	q.Set("stdout", fmt.Sprintf("%t", stdout))
	q.Set("stderr", fmt.Sprintf("%t", stderr))
	q.Set("tty", fmt.Sprintf("%t", tty))
	u.RawQuery = q.Encode()
	return u, nil
}

func isWindowsNode(node *corev1.Node) bool {
	if node == nil {
		return false
	}
	if strings.EqualFold(node.Labels["kubernetes.io/os"], "windows") {
		return true
	}
	return strings.EqualFold(node.Status.NodeInfo.OperatingSystem, "windows")
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

type terminalSizeQueue struct {
	mu     sync.Mutex
	ch     chan remotecommand.TerminalSize
	done   chan struct{}
	closed bool
}

func newTerminalSizeQueue(cols, rows uint16) *terminalSizeQueue {
	q := &terminalSizeQueue{
		ch:   make(chan remotecommand.TerminalSize, 8),
		done: make(chan struct{}),
	}
	if cols > 0 && rows > 0 {
		q.Push(cols, rows)
	}
	return q
}

func (q *terminalSizeQueue) Push(cols, rows uint16) {
	if cols == 0 || rows == 0 {
		return
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return
	}
	sz := remotecommand.TerminalSize{Width: cols, Height: rows}
	select {
	case q.ch <- sz:
	default:
		// Drop oldest unread resize so the latest size is delivered promptly.
		select {
		case <-q.ch:
		default:
		}
		select {
		case q.ch <- sz:
		default:
		}
	}
}

func (q *terminalSizeQueue) Next() *remotecommand.TerminalSize {
	select {
	case <-q.done:
		return nil
	case sz, ok := <-q.ch:
		if !ok {
			return nil
		}
		return &sz
	}
}

func (q *terminalSizeQueue) Close() {
	q.mu.Lock()
	if !q.closed {
		q.closed = true
		close(q.done)
	}
	q.mu.Unlock()
}

type callbackWriter struct {
	fn func([]byte)
}

func (w *callbackWriter) Write(p []byte) (int, error) {
	if w.fn != nil && len(p) > 0 {
		cp := make([]byte, len(p))
		copy(cp, p)
		w.fn(cp)
	}
	return len(p), nil
}
