package cluster

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"k8s.io/client-go/rest"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
)

// DefaultExecTimeout is the maximum duration allowed for an Exec credential plugin.
const DefaultExecTimeout = 30 * time.Second

// ExecAuthError captures diagnostic details from a failed or timed-out Exec
// credential plugin invocation so UI ClusterStatus can surface actionable context.
type ExecAuthError struct {
	ClusterID string
	Command   string
	ExitCode  int
	Stderr    string
	TimedOut  bool
	Err       error
}

func (e *ExecAuthError) Error() string {
	base := fmt.Sprintf("exec credential plugin %q failed", filepath.Base(e.Command))
	if e.TimedOut {
		base = fmt.Sprintf("exec credential plugin %q timed out", filepath.Base(e.Command))
	} else if e.ExitCode != 0 {
		base = fmt.Sprintf("exec credential plugin %q exited with code %d", filepath.Base(e.Command), e.ExitCode)
	}
	if s := strings.TrimSpace(e.Stderr); s != "" {
		return fmt.Sprintf("%s: %s", base, s)
	}
	if e.Err != nil {
		return fmt.Sprintf("%s: %v", base, e.Err)
	}
	return base
}

func (e *ExecAuthError) Unwrap() error { return e.Err }

type execCredentialPayload struct {
	Kind       string               `json:"kind"`
	APIVersion string               `json:"apiVersion"`
	Spec       execCredentialSpec   `json:"spec"`
	Status     *execCredentialReply `json:"status,omitempty"`
}

type execCredentialSpec struct {
	Interactive bool `json:"interactive"`
}

type execCredentialReply struct {
	ExpirationTimestamp   *time.Time `json:"expirationTimestamp,omitempty"`
	Token                 string     `json:"token,omitempty"`
	ClientCertificateData string     `json:"clientCertificateData,omitempty"`
	ClientKeyData         string     `json:"clientKeyData,omitempty"`
}

// IsolatedCacheDir creates and returns a per-cluster isolated KUBECACHEDIR path.
func IsolatedCacheDir(baseDir, clusterID string) string {
	if strings.TrimSpace(baseDir) == "" {
		baseDir = filepath.Join(os.TempDir(), "navis-kubecache")
	}
	safeID := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			return r
		}
		return '_'
	}, clusterID)
	if safeID == "" {
		safeID = "default"
	}
	dir := filepath.Join(baseDir, safeID)
	_ = os.MkdirAll(dir, 0o700)
	return dir
}

// AttachExecProvider replaces restCfg.ExecProvider with a timeout-enforced,
// stderr-capturing, cache-isolated authenticator wrapped onto the HTTP transport.
func AttachExecProvider(
	cfg *rest.Config,
	clusterID string,
	execTimeout time.Duration,
	cacheBaseDir string,
) error {
	if cfg == nil || cfg.ExecProvider == nil {
		return nil
	}
	if cfg.ExecProvider.InteractiveMode == clientcmdapi.AlwaysExecInteractiveMode {
		return &ExecAuthError{
			ClusterID: clusterID,
			Command:   cfg.ExecProvider.Command,
			Err:       errors.New("interactive-only exec credential plugins are unsupported in background daemon"),
		}
	}
	if execTimeout <= 0 {
		execTimeout = DefaultExecTimeout
	}

	execCfg := cfg.ExecProvider.DeepCopy()
	cfg.ExecProvider = nil

	auth := &execAuthenticator{
		clusterID: clusterID,
		execCfg:   execCfg,
		timeout:   execTimeout,
		cacheDir:  IsolatedCacheDir(cacheBaseDir, clusterID),
	}

	prevWrap := cfg.WrapTransport
	cfg.WrapTransport = func(rt http.RoundTripper) http.RoundTripper {
		if prevWrap != nil {
			rt = prevWrap(rt)
		}
		if tp, ok := rt.(*http.Transport); ok && len(cfg.TLSClientConfig.CertData) == 0 && cfg.TLSClientConfig.CertFile == "" {
			cloned := tp.Clone()
			if cloned.TLSClientConfig == nil {
				cloned.TLSClientConfig = &tls.Config{}
			}
			if cloned.TLSClientConfig.GetClientCertificate == nil {
				cloned.TLSClientConfig.GetClientCertificate = func(_ *tls.CertificateRequestInfo) (*tls.Certificate, error) {
					cred, err := auth.getCredential(context.Background(), false)
					if err != nil {
						return nil, err
					}
					if cred.ClientCertificateData == "" || cred.ClientKeyData == "" {
						return &tls.Certificate{}, nil
					}
					cert, err := tls.X509KeyPair([]byte(cred.ClientCertificateData), []byte(cred.ClientKeyData))
					if err != nil {
						return nil, fmt.Errorf("exec credential invalid client certificate: %w", err)
					}
					return &cert, nil
				}
			}
			rt = cloned
		}
		return &execRoundTripper{
			base: rt,
			auth: auth,
		}
	}
	return nil
}

type execAuthenticator struct {
	clusterID string
	execCfg   *clientcmdapi.ExecConfig
	timeout   time.Duration
	cacheDir  string

	mu     sync.Mutex
	cached *execCredentialReply
}

func (a *execAuthenticator) getCredential(ctx context.Context, forceRefresh bool) (*execCredentialReply, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if !forceRefresh && a.cached != nil && !isCredentialExpired(a.cached) {
		return a.cached, nil
	}

	cred, err := a.runPlugin(ctx)
	if err != nil {
		return nil, err
	}
	a.cached = cred
	return cred, nil
}

func isCredentialExpired(c *execCredentialReply) bool {
	if c == nil {
		return true
	}
	if c.ExpirationTimestamp == nil {
		return false
	}
	// Refresh 30 seconds before expiration.
	return time.Now().Add(30 * time.Second).After(*c.ExpirationTimestamp)
}

func (a *execAuthenticator) runPlugin(ctx context.Context) (*execCredentialReply, error) {
	execCtx, cancel := context.WithTimeout(ctx, a.timeout)
	defer cancel()

	apiVersion := a.execCfg.APIVersion
	if apiVersion == "" {
		apiVersion = "client.authentication.k8s.io/v1"
	}
	infoBytes, _ := json.Marshal(execCredentialPayload{
		Kind:       "ExecCredential",
		APIVersion: apiVersion,
		Spec:       execCredentialSpec{Interactive: false},
	})

	cmd := exec.CommandContext(execCtx, a.execCfg.Command, a.execCfg.Args...)
	env := kubeconfig.SanitizedChildEnv(os.Environ())
	env = append(env,
		"KUBECACHEDIR="+a.cacheDir,
		"KUBERNETES_EXEC_INFO="+string(infoBytes),
	)
	for _, ev := range a.execCfg.Env {
		if strings.EqualFold(ev.Name, "KUBECONFIG") {
			continue
		}
		env = append(env, ev.Name+"="+ev.Value)
	}
	cmd.Env = env

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if err != nil {
		exitCode := 0
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			exitCode = exitErr.ExitCode()
		}
		timedOut := errors.Is(execCtx.Err(), context.DeadlineExceeded)
		return nil, &ExecAuthError{
			ClusterID: a.clusterID,
			Command:   a.execCfg.Command,
			ExitCode:  exitCode,
			Stderr:    truncateDiagnostic(stderr.String(), 1024),
			TimedOut:  timedOut,
			Err:       err,
		}
	}

	var parsed execCredentialPayload
	if err := json.Unmarshal(stdout.Bytes(), &parsed); err != nil {
		return nil, &ExecAuthError{
			ClusterID: a.clusterID,
			Command:   a.execCfg.Command,
			Stderr:    truncateDiagnostic(stderr.String(), 1024),
			Err:       fmt.Errorf("decode ExecCredential JSON: %w", err),
		}
	}
	if parsed.Status == nil || (parsed.Status.Token == "" && parsed.Status.ClientCertificateData == "") {
		return nil, &ExecAuthError{
			ClusterID: a.clusterID,
			Command:   a.execCfg.Command,
			Stderr:    truncateDiagnostic(stderr.String(), 1024),
			Err:       errors.New("exec plugin returned empty status (no token or client certificate)"),
		}
	}
	return parsed.Status, nil
}

type execRoundTripper struct {
	base http.RoundTripper
	auth *execAuthenticator
}

func (rt *execRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	cred, err := rt.auth.getCredential(req.Context(), false)
	if err != nil {
		return nil, err
	}

	cloned := req.Clone(req.Context())
	if cred.Token != "" && cloned.Header.Get("Authorization") == "" {
		cloned.Header.Set("Authorization", "Bearer "+cred.Token)
	}

	resp, err := rt.base.RoundTrip(cloned)
	if err != nil {
		return nil, err
	}

	// Retry once on 401 Unauthorized after forcing a fresh credential fetch.
	if resp.StatusCode == http.StatusUnauthorized {
		_ = resp.Body.Close()
		fresh, refreshErr := rt.auth.getCredential(req.Context(), true)
		if refreshErr != nil {
			return nil, refreshErr
		}
		retryReq := req.Clone(req.Context())
		if fresh.Token != "" {
			retryReq.Header.Set("Authorization", "Bearer "+fresh.Token)
		}
		return rt.base.RoundTrip(retryReq)
	}
	return resp, nil
}

func truncateDiagnostic(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "..."
}
