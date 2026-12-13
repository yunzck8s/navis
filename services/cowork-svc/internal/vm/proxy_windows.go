//go:build windows

package vm

import (
	"os"
	"strings"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows/registry"
)

// readHostProxyConfig resolves proxy configuration from process environment variables
// first and then falls back to Windows Internet Settings registry keys.
func readHostProxyConfig() vmproto.RefreshProxyParams {
	cfg := vmproto.RefreshProxyParams{
		HTTPProxy:  firstNonEmpty(os.Getenv("HTTP_PROXY"), os.Getenv("http_proxy")),
		HTTPSProxy: firstNonEmpty(os.Getenv("HTTPS_PROXY"), os.Getenv("https_proxy")),
		NoProxy:    firstNonEmpty(os.Getenv("NO_PROXY"), os.Getenv("no_proxy")),
	}
	if cfg.HTTPProxy != "" || cfg.HTTPSProxy != "" {
		return cfg
	}

	k, err := registry.OpenKey(
		registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
		registry.QUERY_VALUE,
	)
	if err != nil {
		return cfg
	}
	defer k.Close()

	if autoURL, _, err := k.GetStringValue("AutoConfigURL"); err == nil && strings.TrimSpace(autoURL) != "" {
		cfg.AutoConfigURL = strings.TrimSpace(autoURL)
	}

	enabled, _, err := k.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return cfg
	}

	if proxyServer, _, err := k.GetStringValue("ProxyServer"); err == nil && strings.TrimSpace(proxyServer) != "" {
		parseWindowsProxyServer(strings.TrimSpace(proxyServer), &cfg)
	}
	if override, _, err := k.GetStringValue("ProxyOverride"); err == nil && strings.TrimSpace(override) != "" {
		parts := strings.Split(override, ";")
		cleaned := make([]string, 0, len(parts))
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if p == "" || strings.EqualFold(p, "<local>") {
				continue
			}
			cleaned = append(cleaned, p)
		}
		if len(cleaned) > 0 && cfg.NoProxy == "" {
			cfg.NoProxy = strings.Join(cleaned, ",")
		}
	}
	return cfg
}

func parseWindowsProxyServer(raw string, out *vmproto.RefreshProxyParams) {
	if !strings.Contains(raw, "=") {
		url := ensureProxyScheme(raw)
		out.HTTPProxy = url
		out.HTTPSProxy = url
		return
	}
	for _, entry := range strings.Split(raw, ";") {
		kv := strings.SplitN(strings.TrimSpace(entry), "=", 2)
		if len(kv) != 2 {
			continue
		}
		scheme := strings.ToLower(strings.TrimSpace(kv[0]))
		val := strings.TrimSpace(kv[1])
		if val == "" {
			continue
		}
		switch scheme {
		case "http":
			out.HTTPProxy = ensureProxyScheme(val)
		case "https":
			out.HTTPSProxy = ensureProxyScheme(val)
		}
	}
}

func ensureProxyScheme(addr string) string {
	if strings.Contains(addr, "://") {
		return addr
	}
	return "http://" + addr
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
