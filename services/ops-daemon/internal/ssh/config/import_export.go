package config

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// ExportHost defines credential-free host fields eligible for OpenSSH config export.
type ExportHost struct {
	Alias               string
	HostName            string
	User                string
	Port                int
	IdentityFiles       []string
	ProxyJump           []types.ProxyJumpHop
	ProxyCommand        string
	ForwardAgent        bool
	ServerAliveInterval int
	ServerAliveCountMax int
	Note                string
}

// ParseProxyJumpSpec parses an OpenSSH ProxyJump directive value such as
// "bastion1,admin@10.0.0.2:2222" into ordered ProxyJumpHop entries.
func ParseProxyJumpSpec(raw string) []types.ProxyJumpHop {
	parts := strings.Split(raw, ",")
	hops := make([]types.ProxyJumpHop, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" || strings.EqualFold(part, "none") {
			continue
		}
		var hop types.ProxyJumpHop
		rest := part
		if atIdx := strings.LastIndex(rest, "@"); atIdx >= 0 {
			hop.Username = strings.TrimSpace(rest[:atIdx])
			rest = rest[atIdx+1:]
		}
		host, port := splitHostPortDefault(rest, 22)
		hop.Host = host
		hop.Port = port
		if hop.Host != "" {
			hops = append(hops, hop)
		}
	}
	return hops
}

func splitHostPortDefault(spec string, defPort int) (string, int) {
	spec = strings.TrimSpace(spec)
	if strings.HasPrefix(spec, "[") {
		if end := strings.Index(spec, "]"); end > 0 {
			host := spec[1:end]
			rem := spec[end+1:]
			if strings.HasPrefix(rem, ":") {
				if p, err := strconv.Atoi(rem[1:]); err == nil && p > 0 && p <= 65535 {
					return host, p
				}
			}
			return host, defPort
		}
	}
	if strings.Count(spec, ":") == 1 {
		idx := strings.LastIndex(spec, ":")
		if p, err := strconv.Atoi(spec[idx+1:]); err == nil && p > 0 && p <= 65535 {
			return spec[:idx], p
		}
	}
	return spec, defPort
}

// ExportOpenSSHConfig renders selected hosts as a standard OpenSSH config snippet.
// Passwords, passphrases, and private key contents are NEVER exported.
func ExportOpenSSHConfig(hosts []ExportHost) string {
	var b strings.Builder
	b.WriteString("# Exported by Navis SSH Workbench (redacted: passwords and private keys are never exported)\n")
	for _, h := range hosts {
		alias := sanitizeConfigToken(h.Alias)
		if alias == "" {
			alias = sanitizeConfigToken(h.HostName)
		}
		if alias == "" {
			continue
		}
		b.WriteString("\nHost ")
		b.WriteString(alias)
		b.WriteString("\n")
		if h.Note != "" {
			note := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(h.Note), "\r", " "), "\n", " ")
			b.WriteString("    # ")
			b.WriteString(note)
			b.WriteString("\n")
		}
		if h.HostName != "" {
			b.WriteString("    HostName ")
			b.WriteString(sanitizeConfigValue(h.HostName))
			b.WriteString("\n")
		}
		if h.User != "" {
			b.WriteString("    User ")
			b.WriteString(sanitizeConfigValue(h.User))
			b.WriteString("\n")
		}
		if h.Port > 0 && h.Port != 22 {
			b.WriteString(fmt.Sprintf("    Port %d\n", h.Port))
		}
		for _, idFile := range h.IdentityFiles {
			idFile = strings.TrimSpace(idFile)
			if idFile == "" || strings.Contains(idFile, "BEGIN") || strings.ContainsAny(idFile, "\r\n") {
				continue
			}
			b.WriteString("    IdentityFile ")
			b.WriteString(quoteIfSpaces(idFile))
			b.WriteString("\n")
		}
		if len(h.ProxyJump) > 0 {
			specs := make([]string, 0, len(h.ProxyJump))
			for _, hop := range h.ProxyJump {
				target := sanitizeConfigToken(hop.Host)
				if target == "" {
					target = sanitizeConfigToken(hop.HostID)
				}
				if target == "" {
					continue
				}
				var seg strings.Builder
				if hop.Username != "" {
					seg.WriteString(sanitizeConfigToken(hop.Username))
					seg.WriteString("@")
				}
				seg.WriteString(target)
				if hop.Port > 0 && hop.Port != 22 {
					seg.WriteString(fmt.Sprintf(":%d", hop.Port))
				}
				specs = append(specs, seg.String())
			}
			if len(specs) > 0 {
				b.WriteString("    ProxyJump ")
				b.WriteString(strings.Join(specs, ","))
				b.WriteString("\n")
			}
		}
		if h.ProxyCommand != "" {
			b.WriteString("    ProxyCommand ")
			b.WriteString(sanitizeConfigValue(h.ProxyCommand))
			b.WriteString("\n")
		}
		if h.ForwardAgent {
			b.WriteString("    ForwardAgent yes\n")
		}
		if h.ServerAliveInterval > 0 {
			b.WriteString(fmt.Sprintf("    ServerAliveInterval %d\n", h.ServerAliveInterval))
		}
		if h.ServerAliveCountMax > 0 {
			b.WriteString(fmt.Sprintf("    ServerAliveCountMax %d\n", h.ServerAliveCountMax))
		}
	}
	return b.String()
}

// ImportJSONHosts parses either a JSON array of HostSaveInput or `{"hosts": [...]}`.
func ImportJSONHosts(raw []byte) ([]types.HostSaveInput, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, types.NewError(types.ErrCodeInvalid, "empty JSON import payload")
	}
	if trimmed[0] == '[' {
		var list []types.HostSaveInput
		if err := json.Unmarshal(trimmed, &list); err != nil {
			return nil, types.WrapError(types.ErrCodeInvalid, "invalid JSON host list", err)
		}
		return list, nil
	}
	var wrapper struct {
		Hosts []types.HostSaveInput `json:"hosts"`
	}
	if err := json.Unmarshal(trimmed, &wrapper); err != nil {
		return nil, types.WrapError(types.ErrCodeInvalid, "invalid JSON import object", err)
	}
	return wrapper.Hosts, nil
}

func sanitizeConfigToken(s string) string {
	s = strings.TrimSpace(s)
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", "")
	s = strings.ReplaceAll(s, " ", "-")
	s = strings.ReplaceAll(s, "\t", "-")
	return s
}

func sanitizeConfigValue(s string) string {
	s = strings.TrimSpace(s)
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return s
}

func quoteIfSpaces(p string) string {
	if strings.ContainsAny(p, " \t") {
		return `"` + p + `"`
	}
	return p
}
