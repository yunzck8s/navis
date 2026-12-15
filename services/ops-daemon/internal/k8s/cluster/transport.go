package cluster

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"

	"golang.org/x/net/proxy"
	"golang.org/x/sync/semaphore"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	// DefaultMaxConcurrentREST caps simultaneous non-watch REST/Discovery calls per cluster.
	DefaultMaxConcurrentREST int64 = 5
)

// TransportOptions configures TLS roots and concurrency limits for cluster transports.
type TransportOptions struct {
	ExtraRootCAsPEM   []byte
	CustomCAData      []byte
	CustomCAFiles     []string
	MaxConcurrentREST int64
}

// ConfigureTransport clones baseCfg and applies per-cluster TLS, proxy, and
// weighted semaphore concurrency limits.
func ConfigureTransport(
	baseCfg *rest.Config,
	prefs store.K8sCluster,
	opts TransportOptions,
	sem *semaphore.Weighted,
) (*rest.Config, error) {
	cfg, err := ConfigureTLSAndProxy(baseCfg, prefs, opts)
	if err != nil {
		return nil, err
	}
	if sem == nil {
		maxConc := opts.MaxConcurrentREST
		if maxConc <= 0 {
			maxConc = DefaultMaxConcurrentREST
		}
		sem = semaphore.NewWeighted(maxConc)
	}
	WrapSemaphore(cfg, sem)
	return cfg, nil
}

// ConfigureTLSAndProxy clones baseCfg and applies per-cluster TLS and proxy settings
// without wrapping the RoundTripper in non-Transport wrappers yet.
func ConfigureTLSAndProxy(
	baseCfg *rest.Config,
	prefs store.K8sCluster,
	opts TransportOptions,
) (*rest.Config, error) {
	if baseCfg == nil {
		return nil, fmt.Errorf("cluster transport: nil rest.Config")
	}
	cfg := rest.CopyConfig(baseCfg)

	if err := applyTLS(cfg, prefs, opts); err != nil {
		return nil, err
	}
	if err := applyProxy(cfg, prefs.ProxyURL); err != nil {
		return nil, err
	}
	return cfg, nil
}

// WrapSemaphore wraps cfg.WrapTransport with a weighted semaphore limiter for non-streaming requests.
func WrapSemaphore(cfg *rest.Config, sem *semaphore.Weighted) {
	wrapSemaphoreTransport(cfg, sem)
}

func applyTLS(cfg *rest.Config, prefs store.K8sCluster, opts TransportOptions) error {
	if prefs.InsecureSkipVerify {
		cfg.TLSClientConfig.Insecure = true
		cfg.TLSClientConfig.CAFile = ""
		cfg.TLSClientConfig.CAData = nil
		return nil
	}

	var extraPEM []byte
	if len(opts.ExtraRootCAsPEM) > 0 {
		extraPEM = append(extraPEM, opts.ExtraRootCAsPEM...)
		extraPEM = append(extraPEM, '\n')
	}
	if len(opts.CustomCAData) > 0 {
		extraPEM = append(extraPEM, opts.CustomCAData...)
		extraPEM = append(extraPEM, '\n')
	}
	for _, f := range opts.CustomCAFiles {
		if strings.TrimSpace(f) == "" {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			return fmt.Errorf("cluster transport: read custom CA %s: %w", f, err)
		}
		extraPEM = append(extraPEM, b...)
		extraPEM = append(extraPEM, '\n')
	}

	if len(extraPEM) == 0 {
		return nil
	}

	// Merge system CAs + kubeconfig CA + custom CAs into RootCAs via WrapTransport
	// so system roots remain trusted alongside custom CAs.
	var existingPEM []byte
	if len(cfg.TLSClientConfig.CAData) > 0 {
		existingPEM = append(existingPEM, cfg.TLSClientConfig.CAData...)
		existingPEM = append(existingPEM, '\n')
	} else if cfg.TLSClientConfig.CAFile != "" {
		b, err := os.ReadFile(cfg.TLSClientConfig.CAFile)
		if err != nil {
			return fmt.Errorf("cluster transport: read kubeconfig CA %s: %w", cfg.TLSClientConfig.CAFile, err)
		}
		existingPEM = append(existingPEM, b...)
		existingPEM = append(existingPEM, '\n')
	}

	combinedPEM := append(existingPEM, extraPEM...)
	pool, err := x509.SystemCertPool()
	if err != nil || pool == nil {
		pool = x509.NewCertPool()
	}
	if ok := pool.AppendCertsFromPEM(combinedPEM); !ok {
		return fmt.Errorf("cluster transport: failed to parse custom CA PEM")
	}

	prevWrap := cfg.WrapTransport
	cfg.WrapTransport = func(rt http.RoundTripper) http.RoundTripper {
		if prevWrap != nil {
			rt = prevWrap(rt)
		}
		if tp, ok := rt.(*http.Transport); ok {
			cloned := tp.Clone()
			if cloned.TLSClientConfig == nil {
				cloned.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
			}
			cloned.TLSClientConfig.RootCAs = pool
			return cloned
		}
		return rt
	}
	return nil
}

func applyProxy(cfg *rest.Config, rawProxy string) error {
	trimmed := strings.TrimSpace(rawProxy)
	if trimmed == "" {
		if cfg.Proxy == nil && cfg.Dial == nil {
			cfg.Proxy = http.ProxyFromEnvironment
		}
		return nil
	}

	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return fmt.Errorf("cluster transport: invalid proxyUrl %q", rawProxy)
	}

	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "http", "https":
		cfg.Proxy = http.ProxyURL(u)
	case "socks5", "socks5h":
		var auth *proxy.Auth
		if u.User != nil {
			pw, _ := u.User.Password()
			auth = &proxy.Auth{
				User:     u.User.Username(),
				Password: pw,
			}
		}
		dialer, err := proxy.SOCKS5("tcp", u.Host, auth, proxy.Direct)
		if err != nil {
			return fmt.Errorf("cluster transport: socks5 proxy %s: %w", u.Host, err)
		}
		cfg.Proxy = nil
		if ctxDialer, ok := dialer.(proxy.ContextDialer); ok {
			cfg.Dial = ctxDialer.DialContext
		} else {
			cfg.Dial = func(_ context.Context, network, addr string) (net.Conn, error) {
				return dialer.Dial(network, addr)
			}
		}
	default:
		return fmt.Errorf("cluster transport: unsupported proxy scheme %q (expected http, https, socks5, socks5h)", u.Scheme)
	}
	return nil
}

func wrapSemaphoreTransport(cfg *rest.Config, sem *semaphore.Weighted) {
	prevWrap := cfg.WrapTransport
	cfg.WrapTransport = func(rt http.RoundTripper) http.RoundTripper {
		if prevWrap != nil {
			rt = prevWrap(rt)
		}
		return &semaphoreRoundTripper{
			base: rt,
			sem:  sem,
		}
	}
}

type semaphoreRoundTripper struct {
	base http.RoundTripper
	sem  *semaphore.Weighted
}

func (s *semaphoreRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	// Long-lived Watch and SPDY/WebSocket streams must not starve the 5-slot REST semaphore.
	if isStreamingRequest(req) {
		return s.base.RoundTrip(req)
	}
	if err := s.sem.Acquire(req.Context(), 1); err != nil {
		return nil, err
	}
	defer s.sem.Release(1)
	return s.base.RoundTrip(req)
}

func isStreamingRequest(req *http.Request) bool {
	if req == nil {
		return false
	}
	if req.Header.Get("Upgrade") != "" {
		return true
	}
	if req.URL != nil {
		q := req.URL.Query()
		if q.Get("watch") == "true" || q.Get("watch") == "1" || q.Get("follow") == "true" {
			return true
		}
	}
	return false
}
