package stream

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/httpstream"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	// EventPortForwardState is emitted on EventBus whenever port-forward entries change.
	EventPortForwardState = "k8s.portforward.state"

	defaultReconnectDelay = 3 * time.Second
	defaultForwardHost    = "127.0.0.1"
	initialReadyTimeout   = 15 * time.Second
)

type forwardTunnel interface {
	Run(stopCh <-chan struct{}, readyCh chan struct{}) error
	LocalPort() (int, error)
}

type tunnelFactoryFn func(
	restCfg *rest.Config,
	clientset kubernetes.Interface,
	namespace, podName string,
	localPort, remotePort int,
) (forwardTunnel, error)

type k8sPortForwardTunnel struct {
	pf *portforward.PortForwarder
}

func (t *k8sPortForwardTunnel) Run(stopCh <-chan struct{}, readyCh chan struct{}) error {
	// portforward.PortForwarder closes readyCh internally when ports are bound.
	return t.pf.ForwardPorts()
}

func (t *k8sPortForwardTunnel) LocalPort() (int, error) {
	ports, err := t.pf.GetPorts()
	if err != nil {
		return 0, err
	}
	if len(ports) == 0 {
		return 0, errors.New("no forwarded ports reported")
	}
	return int(ports[0].Local), nil
}

type managedForward struct {
	mu       sync.Mutex
	info     types.PortForwardInfo
	req      types.StartPortForwardRequest
	cancel   context.CancelFunc
	stopCh   chan struct{}
	stopped  bool
	released func()
}

// PortForwardManager manages 127.0.0.1-bound Kubernetes port-forwards with
// 3-second auto-reconnect and EventBus status broadcasting.
type PortForwardManager struct {
	clients types.ClusterClientProvider
	bus     *eventbus.Bus

	mu             sync.RWMutex
	forwards       map[string]*managedForward
	reconnectDelay time.Duration
	tunnelFactory  tunnelFactoryFn
}

// NewPortForwardManager creates a PortForwardManager backed by ClusterClientProvider and EventBus.
func NewPortForwardManager(clients types.ClusterClientProvider, bus *eventbus.Bus) *PortForwardManager {
	return &PortForwardManager{
		clients:        clients,
		bus:            bus,
		forwards:       make(map[string]*managedForward),
		reconnectDelay: defaultReconnectDelay,
		tunnelFactory:  nil,
	}
}

// List returns active and reconnecting port-forwards, optionally filtered by clusterID.
func (m *PortForwardManager) List(clusterID string) []types.PortForwardInfo {
	m.mu.RLock()
	out := make([]types.PortForwardInfo, 0, len(m.forwards))
	for _, fw := range m.forwards {
		fw.mu.Lock()
		info := fw.info
		fw.mu.Unlock()
		if clusterID == "" || info.ClusterID == clusterID {
			out = append(out, info)
		}
	}
	m.mu.RUnlock()

	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Start opens a 127.0.0.1 port-forward tunnel to a Pod or Service port and
// keeps it alive with 3-second automatic reconnection on drops.
func (m *PortForwardManager) Start(ctx context.Context, req types.StartPortForwardRequest) (types.PortForwardInfo, error) {
	if m.clients == nil {
		return types.PortForwardInfo{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || req.Namespace == "" || req.TargetName == "" {
		return types.PortForwardInfo{}, errors.New("clusterId, namespace, and targetName are required")
	}
	if req.TargetType != "pod" && req.TargetType != "service" {
		return types.PortForwardInfo{}, fmt.Errorf("invalid targetType %q: expected pod or service", req.TargetType)
	}
	if req.RemotePort < 1 || req.RemotePort > 65535 {
		return types.PortForwardInfo{}, fmt.Errorf("invalid remotePort %d", req.RemotePort)
	}
	if req.LocalPort < 0 || req.LocalPort > 65535 {
		return types.PortForwardInfo{}, fmt.Errorf("invalid localPort %d", req.LocalPort)
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	restCfg, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		release()
		return types.PortForwardInfo{}, fmt.Errorf("get cluster client: %w", err)
	}

	podName, targetPort, err := resolveForwardTarget(ctx, clientset, req)
	if err != nil {
		release()
		return types.PortForwardInfo{}, err
	}

	id := "pf_" + randomHex(6)
	fwCtx, cancel := context.WithCancel(context.Background())
	stopCh := make(chan struct{})

	fw := &managedForward{
		info: types.PortForwardInfo{
			ID:         id,
			ClusterID:  req.ClusterID,
			Namespace:  req.Namespace,
			TargetType: req.TargetType,
			TargetName: req.TargetName,
			RemotePort: req.RemotePort,
			LocalPort:  req.LocalPort,
			LocalHost:  defaultForwardHost,
			Status:     "starting",
			CreatedAt:  time.Now().UTC(),
		},
		req:      req,
		cancel:   cancel,
		stopCh:   stopCh,
		released: release,
	}

	tunnel, err := m.openTunnel(restCfg, clientset, req.Namespace, podName, req.LocalPort, targetPort, stopCh)
	if err != nil {
		cancel()
		release()
		return types.PortForwardInfo{}, err
	}

	m.mu.Lock()
	m.forwards[id] = fw
	m.mu.Unlock()
	m.broadcast()

	readyCh := make(chan struct{})
	runErrCh := make(chan error, 1)
	go func() {
		runErrCh <- tunnel.Run(stopCh, readyCh)
	}()

	readyTimer := time.NewTimer(initialReadyTimeout)
	defer readyTimer.Stop()

	select {
	case <-readyCh:
		boundPort, portErr := tunnel.LocalPort()
		if portErr != nil {
			m.removeForward(fw, "error", portErr.Error())
			return types.PortForwardInfo{}, portErr
		}
		fw.mu.Lock()
		fw.info.LocalPort = boundPort
		fw.info.Status = "active"
		fw.info.Error = ""
		snapshot := fw.info
		fw.mu.Unlock()
		m.broadcast()

		go m.supervise(fwCtx, fw, boundPort, runErrCh)
		return snapshot, nil

	case err := <-runErrCh:
		if err == nil {
			err = errors.New("port-forward closed before becoming ready")
		}
		m.removeForward(fw, "error", err.Error())
		return types.PortForwardInfo{}, err

	case <-ctx.Done():
		m.removeForward(fw, "stopped", "")
		return types.PortForwardInfo{}, ctx.Err()

	case <-readyTimer.C:
		err := errors.New("timed out waiting for port-forward ready")
		m.removeForward(fw, "error", err.Error())
		return types.PortForwardInfo{}, err
	}
}

// Stop terminates an active port-forward by ID.
func (m *PortForwardManager) Stop(forwardID string) error {
	m.mu.RLock()
	fw, ok := m.forwards[forwardID]
	m.mu.RUnlock()
	if !ok {
		return fmt.Errorf("port-forward %q not found", forwardID)
	}
	m.removeForward(fw, "stopped", "")
	return nil
}

// CloseAll terminates all active port-forwards.
func (m *PortForwardManager) CloseAll() {
	m.mu.RLock()
	list := make([]*managedForward, 0, len(m.forwards))
	for _, fw := range m.forwards {
		list = append(list, fw)
	}
	m.mu.RUnlock()

	for _, fw := range list {
		m.removeForward(fw, "stopped", "")
	}
}

func (m *PortForwardManager) supervise(ctx context.Context, fw *managedForward, localPort int, initialErrCh <-chan error) {
	err := <-initialErrCh
	for {
		fw.mu.Lock()
		stopped := fw.stopped
		fw.mu.Unlock()
		if stopped || ctx.Err() != nil {
			return
		}

		errMsg := "connection lost"
		if err != nil {
			errMsg = err.Error()
		}
		fw.mu.Lock()
		fw.info.Status = "reconnecting"
		fw.info.Error = errMsg
		fw.mu.Unlock()
		m.broadcast()

		delay := m.reconnectDelay
		if delay <= 0 {
			delay = defaultReconnectDelay
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}

		fw.mu.Lock()
		stopped = fw.stopped
		req := fw.req
		fw.mu.Unlock()
		if stopped || ctx.Err() != nil {
			return
		}

		restCfg, clientset, _, cfgErr := m.clients.GetClusterConfig(ctx, req.ClusterID)
		if cfgErr != nil {
			err = cfgErr
			continue
		}
		podName, targetPort, resErr := resolveForwardTarget(ctx, clientset, req)
		if resErr != nil {
			err = resErr
			continue
		}

		newStopCh := make(chan struct{})
		fw.mu.Lock()
		if fw.stopped {
			fw.mu.Unlock()
			close(newStopCh)
			return
		}
		fw.stopCh = newStopCh
		fw.mu.Unlock()

		tunnel, dialErr := m.openTunnel(restCfg, clientset, req.Namespace, podName, localPort, targetPort, newStopCh)
		if dialErr != nil {
			err = dialErr
			continue
		}

		readyCh := make(chan struct{})
		runErrCh := make(chan error, 1)
		go func() {
			runErrCh <- tunnel.Run(newStopCh, readyCh)
		}()

		select {
		case <-readyCh:
			fw.mu.Lock()
			if !fw.stopped {
				fw.info.Status = "active"
				fw.info.Error = ""
			}
			fw.mu.Unlock()
			m.broadcast()
			err = <-runErrCh
		case err = <-runErrCh:
		case <-ctx.Done():
			return
		}
	}
}

func (m *PortForwardManager) openTunnel(
	restCfg *rest.Config,
	clientset kubernetes.Interface,
	namespace, podName string,
	localPort, remotePort int,
	stopCh <-chan struct{},
) (forwardTunnel, error) {
	if m.tunnelFactory != nil {
		return m.tunnelFactory(restCfg, clientset, namespace, podName, localPort, remotePort)
	}
	readyCh := make(chan struct{})
	// When using real portforward.NewOnAddresses, Run passes the caller's readyCh
	// via a wrapper that stores it; construct lazily inside Run so readyCh matches.
	return &lazyK8sTunnel{
		restCfg:    restCfg,
		clientset:  clientset,
		namespace:  namespace,
		podName:    podName,
		localPort:  localPort,
		remotePort: remotePort,
		unused:     readyCh,
	}, nil
}

type lazyK8sTunnel struct {
	restCfg    *rest.Config
	clientset  kubernetes.Interface
	namespace  string
	podName    string
	localPort  int
	remotePort int
	unused     chan struct{}

	mu sync.Mutex
	pf *portforward.PortForwarder
}

func (t *lazyK8sTunnel) Run(stopCh <-chan struct{}, readyCh chan struct{}) error {
	rawRC := t.clientset.CoreV1().RESTClient()
	var pfURL *url.URL
	if typedRC, ok := rawRC.(*rest.RESTClient); rawRC != nil && (!ok || typedRC != nil) {
		pfURL = rawRC.Post().
			Resource("pods").
			Namespace(t.namespace).
			Name(t.podName).
			SubResource("portforward").
			URL()
	} else {
		base := "http://localhost"
		if t.restCfg != nil && t.restCfg.Host != "" {
			base = t.restCfg.Host
		}
		var parseErr error
		pfURL, parseErr = url.Parse(strings.TrimRight(base, "/") + fmt.Sprintf("/api/v1/namespaces/%s/pods/%s/portforward", t.namespace, t.podName))
		if parseErr != nil {
			return parseErr
		}
	}

	dialer, err := buildPortForwardDialer(t.restCfg, pfURL)
	if err != nil {
		return err
	}

	portSpec := fmt.Sprintf("%d:%d", t.localPort, t.remotePort)
	var errBuf bytes.Buffer
	pf, err := portforward.NewOnAddresses(
		dialer,
		[]string{defaultForwardHost},
		[]string{portSpec},
		stopCh,
		readyCh,
		io.Discard,
		&errBuf,
	)
	if err != nil {
		return err
	}
	t.mu.Lock()
	t.pf = pf
	t.mu.Unlock()

	if err := pf.ForwardPorts(); err != nil {
		if msg := strings.TrimSpace(errBuf.String()); msg != "" {
			return fmt.Errorf("%w: %s", err, msg)
		}
		return err
	}
	return nil
}

func (t *lazyK8sTunnel) LocalPort() (int, error) {
	t.mu.Lock()
	pf := t.pf
	t.mu.Unlock()
	if pf == nil {
		return 0, errors.New("port-forwarder not initialized")
	}
	ports, err := pf.GetPorts()
	if err != nil {
		return 0, err
	}
	if len(ports) == 0 {
		return 0, errors.New("no forwarded ports reported")
	}
	return int(ports[0].Local), nil
}

func buildPortForwardDialer(cfg *rest.Config, pfURL *url.URL) (httpstream.Dialer, error) {
	wsDialer, wsErr := portforward.NewSPDYOverWebsocketDialer(pfURL, cfg)
	rt, upgrader, spdyErr := spdy.RoundTripperFor(cfg)
	var spdyDialer httpstream.Dialer
	if spdyErr == nil {
		spdyDialer = spdy.NewDialer(upgrader, &http.Client{Transport: rt}, "POST", pfURL)
	}
	if wsErr != nil && spdyDialer == nil {
		return nil, fmt.Errorf("create port-forward dialer: ws=%v, spdy=%v", wsErr, spdyErr)
	}
	if wsErr != nil {
		return spdyDialer, nil
	}
	if spdyDialer == nil {
		return wsDialer, nil
	}
	return portforward.NewFallbackDialer(wsDialer, spdyDialer, func(err error) bool {
		return httpstream.IsUpgradeFailure(err) || httpstream.IsHTTPSProxyError(err)
	}), nil
}

func (m *PortForwardManager) removeForward(fw *managedForward, finalStatus, errMsg string) {
	fw.mu.Lock()
	if fw.stopped {
		fw.mu.Unlock()
		return
	}
	fw.stopped = true
	fw.info.Status = finalStatus
	fw.info.Error = errMsg
	if fw.stopCh != nil {
		close(fw.stopCh)
		fw.stopCh = nil
	}
	cancel := fw.cancel
	release := fw.released
	id := fw.info.ID
	fw.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if release != nil {
		release()
	}

	m.mu.Lock()
	delete(m.forwards, id)
	m.mu.Unlock()

	m.broadcast()
}

func (m *PortForwardManager) broadcast() {
	if m.bus == nil {
		return
	}
	list := m.List("")
	m.bus.Publish(eventbus.Event{
		Type: EventPortForwardState,
		Payload: map[string]any{
			"type":         "portforward.updated",
			"portForwards": list,
			"timestamp":    time.Now().UTC().Format(time.RFC3339),
		},
	})
}

func resolveForwardTarget(ctx context.Context, clientset kubernetes.Interface, req types.StartPortForwardRequest) (string, int, error) {
	if req.TargetType == "pod" {
		return req.TargetName, req.RemotePort, nil
	}

	svc, err := clientset.CoreV1().Services(req.Namespace).Get(ctx, req.TargetName, metav1.GetOptions{})
	if err != nil {
		return "", 0, fmt.Errorf("get service %s/%s: %w", req.Namespace, req.TargetName, err)
	}
	if len(svc.Spec.Selector) == 0 {
		return "", 0, fmt.Errorf("service %s/%s has no pod selector", req.Namespace, req.TargetName)
	}

	var matchedPort *corev1.ServicePort
	for i := range svc.Spec.Ports {
		if int(svc.Spec.Ports[i].Port) == req.RemotePort {
			matchedPort = &svc.Spec.Ports[i]
			break
		}
	}

	selector := labels.Set(svc.Spec.Selector).AsSelector().String()
	podList, err := clientset.CoreV1().Pods(req.Namespace).List(ctx, metav1.ListOptions{
		LabelSelector: selector,
	})
	if err != nil {
		return "", 0, fmt.Errorf("list pods for service %s/%s: %w", req.Namespace, req.TargetName, err)
	}

	pod, ok := selectForwardPod(podList.Items)
	if !ok {
		return "", 0, fmt.Errorf("no running pod found for service %s/%s", req.Namespace, req.TargetName)
	}

	targetPort := req.RemotePort
	if matchedPort != nil {
		tp := matchedPort.TargetPort
		switch tp.Type {
		case intstr.Int:
			if tp.IntVal > 0 {
				targetPort = int(tp.IntVal)
			}
		case intstr.String:
			if tp.StrVal != "" {
				resolved, ok := resolveNamedContainerPort(pod, tp.StrVal)
				if !ok {
					if n, convErr := strconv.Atoi(tp.StrVal); convErr == nil && n > 0 {
						resolved = n
						ok = true
					}
				}
				if !ok {
					return "", 0, fmt.Errorf("unable to resolve targetPort %q on pod %s", tp.StrVal, pod.Name)
				}
				targetPort = resolved
			}
		}
	}
	return pod.Name, targetPort, nil
}

func selectForwardPod(pods []corev1.Pod) (*corev1.Pod, bool) {
	var fallback *corev1.Pod
	for i := range pods {
		p := &pods[i]
		if p.DeletionTimestamp != nil {
			continue
		}
		if p.Status.Phase == corev1.PodRunning {
			for _, cond := range p.Status.Conditions {
				if cond.Type == corev1.PodReady && cond.Status == corev1.ConditionTrue {
					return p, true
				}
			}
			if fallback == nil {
				fallback = p
			}
		}
	}
	if fallback != nil {
		return fallback, true
	}
	return nil, false
}

func resolveNamedContainerPort(pod *corev1.Pod, name string) (int, bool) {
	for _, c := range pod.Spec.Containers {
		for _, p := range c.Ports {
			if p.Name == name && p.ContainerPort > 0 {
				return int(p.ContainerPort), true
			}
		}
	}
	return 0, false
}
