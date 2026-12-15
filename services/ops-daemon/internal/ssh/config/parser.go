// Package config parses, watches, imports, and exports OpenSSH client
// configuration files (~/.ssh/config and Include globs) in read-only mode.
package config

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	// MaxConfigFileSize caps any single OpenSSH config file read (2 MiB).
	MaxConfigFileSize int64 = 2 << 20
	// MaxIncludeDepth caps recursive Include nesting to prevent runaway graphs.
	MaxIncludeDepth = 16
	// MaxIncludedFiles caps total files expanded during a single parse.
	MaxIncludedFiles = 128
)

// ParsedHost represents a concrete (non-wildcard) Host resolved from OpenSSH config.
type ParsedHost struct {
	Alias               string
	SourcePath          string
	HostName            string
	User                string
	Port                int
	IdentityFiles       []string
	ProxyJump           []types.ProxyJumpHop
	ProxyCommand        string
	ForwardAgent        bool
	VerifyHostKey       bool
	ServerAliveInterval int
	ServerAliveCountMax int
	ConnectTimeoutSec   int
}

// ParseResult holds all resolved hosts and discovered source files from a parse.
type ParseResult struct {
	Hosts         []ParsedHost
	Sources       []types.ConfigSource
	CycleDetected bool
}

type configBlock struct {
	sourcePath string
	patterns   []string
	directives []directive
}

type directive struct {
	key   string
	value string
}

type parseState struct {
	homeDir       string
	blocks        []configBlock
	sources       []types.ConfigSource
	sourceIndex   map[string]int
	inStack       map[string]bool
	fileCount     int
	cycleDetected bool
}

// ComputeConfigHostID derives a deterministic ID for an ~/.ssh/config discovered host.
func ComputeConfigHostID(sourcePath, alias string) string {
	clean := cleanPath(sourcePath)
	sum := sha256.Sum256([]byte(clean + ":" + alias))
	return "sshcfg_" + hex.EncodeToString(sum[:])[:16]
}

// ParseFile parses an OpenSSH config file on disk, expanding Include globs with
// cycle protection and applying OpenSSH first-match-wins option resolution.
func ParseFile(configPath, homeDir string) (ParseResult, error) {
	if strings.TrimSpace(homeDir) == "" {
		if h, err := os.UserHomeDir(); err == nil {
			homeDir = h
		}
	}
	st := &parseState{
		homeDir:     homeDir,
		sourceIndex: make(map[string]int),
		inStack:     make(map[string]bool),
	}
	absPath := cleanPath(expandTilde(configPath, homeDir))
	if err := st.parseFileRecursive(absPath, true, 0); err != nil {
		return ParseResult{Sources: st.sources, CycleDetected: st.cycleDetected}, err
	}
	hosts := resolveBlocks(st.blocks, homeDir)
	countBySource := make(map[string]int, len(st.sources))
	for _, h := range hosts {
		countBySource[cleanPath(h.SourcePath)]++
	}
	for i := range st.sources {
		st.sources[i].HostCount = countBySource[cleanPath(st.sources[i].Path)]
	}
	return ParseResult{
		Hosts:         hosts,
		Sources:       st.sources,
		CycleDetected: st.cycleDetected,
	}, nil
}

// ParseOpenSSHConfigString parses raw OpenSSH config text (e.g. for import).
// Include directives inside pasted text are ignored for safety.
func ParseOpenSSHConfigString(content, sourceName, homeDir string) ([]ParsedHost, error) {
	if strings.TrimSpace(homeDir) == "" {
		if h, err := os.UserHomeDir(); err == nil {
			homeDir = h
		}
	}
	if int64(len(content)) > MaxConfigFileSize {
		return nil, types.NewError(types.ErrCodeFileTooLarge, "OpenSSH config exceeds 2 MiB limit")
	}
	st := &parseState{
		homeDir:     homeDir,
		sourceIndex: make(map[string]int),
		inStack:     make(map[string]bool),
	}
	if err := st.parseReader(strings.NewReader(content), sourceName, "", 0, false); err != nil {
		return nil, err
	}
	return resolveBlocks(st.blocks, homeDir), nil
}

func (st *parseState) recordSource(src types.ConfigSource) {
	key := cleanPath(src.Path)
	if src.ID == "" {
		sum := sha256.Sum256([]byte(key))
		src.ID = "sshsrc_" + hex.EncodeToString(sum[:])[:12]
	}
	if src.Kind == "" {
		switch {
		case IsWSLUNCPath(key):
			src.Kind = "wsl"
		case src.IsPrimary:
			src.Kind = "default"
		default:
			src.Kind = "include"
		}
	}
	src.Enabled = true
	if idx, exists := st.sourceIndex[key]; exists {
		st.sources[idx] = src
		return
	}
	st.sourceIndex[key] = len(st.sources)
	st.sources = append(st.sources, src)
}

func (st *parseState) parseFileRecursive(path string, isPrimary bool, depth int) error {
	now := time.Now().UTC()
	canonical := canonicalPath(path)
	if st.inStack[canonical] || depth > MaxIncludeDepth {
		st.cycleDetected = true
		return nil
	}
	if st.fileCount >= MaxIncludedFiles {
		return nil
	}

	info, err := os.Stat(path)
	if err != nil {
		src := types.ConfigSource{
			Path:          path,
			IsPrimary:     isPrimary,
			Exists:        false,
			LastScannedAt: &now,
		}
		if !os.IsNotExist(err) {
			src.LastError = err.Error()
		}
		st.recordSource(src)
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if info.IsDir() {
		return nil
	}
	if info.Size() > MaxConfigFileSize {
		errMsg := fmt.Sprintf("config file exceeds %d bytes limit", MaxConfigFileSize)
		st.recordSource(types.ConfigSource{
			Path:          path,
			IsPrimary:     isPrimary,
			Exists:        true,
			LastScannedAt: &now,
			LastError:     errMsg,
		})
		return nil
	}

	data, err := os.ReadFile(path)
	if err != nil {
		st.recordSource(types.ConfigSource{
			Path:          path,
			IsPrimary:     isPrimary,
			Exists:        true,
			LastScannedAt: &now,
			LastError:     err.Error(),
		})
		return nil
	}

	st.fileCount++
	st.inStack[canonical] = true
	defer delete(st.inStack, canonical)

	st.recordSource(types.ConfigSource{
		Path:          path,
		IsPrimary:     isPrimary,
		Exists:        true,
		LastScannedAt: &now,
	})

	baseDir := filepath.Dir(path)
	return st.parseReader(bytes.NewReader(data), path, baseDir, depth, true)
}

func (st *parseState) parseReader(r io.Reader, sourcePath, baseDir string, depth int, followIncludes bool) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), int(MaxConfigFileSize))

	var cur *configBlock
	flush := func() {
		if cur != nil {
			st.blocks = append(st.blocks, *cur)
			cur = nil
		}
	}

	for scanner.Scan() {
		line := stripComment(scanner.Text())
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		key, val, ok := splitDirective(line)
		if !ok {
			continue
		}
		lowerKey := strings.ToLower(key)

		switch lowerKey {
		case "include":
			if !followIncludes {
				continue
			}
			// OpenSSH applies Include at top-level or inside Host blocks. Flush current
			// block before included files and reopen matching patterns if needed.
			var resumePatterns []string
			if cur != nil {
				resumePatterns = append([]string(nil), cur.patterns...)
				flush()
			}
			for _, pat := range splitFieldsQuoted(val) {
				matches := st.expandIncludeGlob(pat, baseDir)
				for _, m := range matches {
					_ = st.parseFileRecursive(m, false, depth+1)
				}
			}
			if len(resumePatterns) > 0 {
				cur = &configBlock{sourcePath: sourcePath, patterns: resumePatterns}
			}
		case "host":
			flush()
			patterns := splitFieldsQuoted(val)
			if len(patterns) > 0 {
				cur = &configBlock{sourcePath: sourcePath, patterns: patterns}
			}
		case "match":
			// Skip Match blocks cleanly without attributing their options to the previous Host block.
			flush()
		default:
			if cur == nil {
				cur = &configBlock{sourcePath: sourcePath, patterns: []string{"*"}}
			}
			cur.directives = append(cur.directives, directive{key: lowerKey, value: unquote(val)})
		}
	}
	flush()
	return scanner.Err()
}

func (st *parseState) expandIncludeGlob(pattern, baseDir string) []string {
	expanded := expandTilde(unquote(pattern), st.homeDir)
	if !filepath.IsAbs(expanded) {
		if baseDir != "" {
			expanded = filepath.Join(baseDir, expanded)
		} else if st.homeDir != "" {
			expanded = filepath.Join(st.homeDir, ".ssh", expanded)
		}
	}
	matches, err := filepath.Glob(expanded)
	if err != nil || len(matches) == 0 {
		return nil
	}
	sort.Strings(matches)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		out = append(out, cleanPath(m))
	}
	return out
}

func resolveBlocks(blocks []configBlock, homeDir string) []ParsedHost {
	// Discover concrete (non-wildcard, non-negated) host aliases in order of first appearance.
	type aliasOrigin struct {
		alias      string
		sourcePath string
	}
	seen := make(map[string]bool)
	var aliases []aliasOrigin
	for _, blk := range blocks {
		for _, pat := range blk.patterns {
			if pat == "" || strings.HasPrefix(pat, "!") || strings.ContainsAny(pat, "*?") {
				continue
			}
			if !seen[pat] {
				seen[pat] = true
				aliases = append(aliases, aliasOrigin{alias: pat, sourcePath: blk.sourcePath})
			}
		}
	}

	hosts := make([]ParsedHost, 0, len(aliases))
	for _, origin := range aliases {
		ph := ParsedHost{
			Alias:         origin.alias,
			SourcePath:    origin.sourcePath,
			VerifyHostKey: true,
		}
		var (
			hasHostName         bool
			hasUser             bool
			hasPort             bool
			hasProxyJump        bool
			hasProxyCommand     bool
			hasForwardAgent     bool
			hasVerifyHostKey    bool
			hasAliveInterval    bool
			hasAliveCountMax    bool
			hasConnectTimeout   bool
			seenIdentityFiles   = make(map[string]bool)
		)

		for _, blk := range blocks {
			if !matchHostPatterns(blk.patterns, origin.alias) {
				continue
			}
			for _, d := range blk.directives {
				switch d.key {
				case "hostname":
					if !hasHostName && d.value != "" {
						ph.HostName = d.value
						hasHostName = true
					}
				case "user":
					if !hasUser && d.value != "" {
						ph.User = d.value
						hasUser = true
					}
				case "port":
					if !hasPort {
						if p, err := strconv.Atoi(strings.TrimSpace(d.value)); err == nil && p > 0 && p <= 65535 {
							ph.Port = p
							hasPort = true
						}
					}
				case "identityfile":
					if d.value != "" {
						expanded := expandTilde(d.value, homeDir)
						if !seenIdentityFiles[expanded] {
							seenIdentityFiles[expanded] = true
							ph.IdentityFiles = append(ph.IdentityFiles, expanded)
						}
					}
				case "proxyjump":
					if !hasProxyJump && d.value != "" {
						hasProxyJump = true
						if !strings.EqualFold(strings.TrimSpace(d.value), "none") {
							ph.ProxyJump = ParseProxyJumpSpec(d.value)
						}
					}
				case "proxycommand":
					if !hasProxyCommand && d.value != "" {
						hasProxyCommand = true
						if !strings.EqualFold(strings.TrimSpace(d.value), "none") {
							ph.ProxyCommand = d.value
						}
					}
				case "forwardagent":
					if !hasForwardAgent {
						ph.ForwardAgent = parseSSHBool(d.value)
						hasForwardAgent = true
					}
				case "stricthostkeychecking":
					if !hasVerifyHostKey {
						low := strings.ToLower(strings.TrimSpace(d.value))
						ph.VerifyHostKey = low != "no" && low != "off"
						hasVerifyHostKey = true
					}
				case "serveraliveinterval":
					if !hasAliveInterval {
						if n, err := strconv.Atoi(strings.TrimSpace(d.value)); err == nil && n >= 0 {
							ph.ServerAliveInterval = n
							hasAliveInterval = true
						}
					}
				case "serveralivecountmax":
					if !hasAliveCountMax {
						if n, err := strconv.Atoi(strings.TrimSpace(d.value)); err == nil && n > 0 {
							ph.ServerAliveCountMax = n
							hasAliveCountMax = true
						}
					}
				case "connecttimeout":
					if !hasConnectTimeout {
						if n, err := strconv.Atoi(strings.TrimSpace(d.value)); err == nil && n > 0 {
							ph.ConnectTimeoutSec = n
							hasConnectTimeout = true
						}
					}
				}
			}
		}

		if ph.HostName == "" {
			ph.HostName = origin.alias
		} else {
			ph.HostName = strings.ReplaceAll(ph.HostName, "%h", origin.alias)
		}
		if ph.Port == 0 {
			ph.Port = 22
		}
		hosts = append(hosts, ph)
	}
	return hosts
}

func matchHostPatterns(patterns []string, alias string) bool {
	matchedPositive := false
	for _, pat := range patterns {
		if strings.HasPrefix(pat, "!") {
			if wildcardMatch(pat[1:], alias) {
				return false
			}
			continue
		}
		if wildcardMatch(pat, alias) {
			matchedPositive = true
		}
	}
	return matchedPositive
}

// wildcardMatch implements OpenSSH '*' and '?' glob matching.
func wildcardMatch(pattern, s string) bool {
	pIdx, sIdx := 0, 0
	starIdx, matchIdx := -1, 0
	for sIdx < len(s) {
		if pIdx < len(pattern) && (pattern[pIdx] == '?' || pattern[pIdx] == s[sIdx]) {
			pIdx++
			sIdx++
		} else if pIdx < len(pattern) && pattern[pIdx] == '*' {
			starIdx = pIdx
			matchIdx = sIdx
			pIdx++
		} else if starIdx != -1 {
			pIdx = starIdx + 1
			matchIdx++
			sIdx = matchIdx
		} else {
			return false
		}
	}
	for pIdx < len(pattern) && pattern[pIdx] == '*' {
		pIdx++
	}
	return pIdx == len(pattern)
}

func stripComment(line string) string {
	inQuote := false
	for i := 0; i < len(line); i++ {
		switch line[i] {
		case '"':
			inQuote = !inQuote
		case '#':
			if !inQuote {
				return line[:i]
			}
		}
	}
	return line
}

func splitDirective(line string) (string, string, bool) {
	line = strings.TrimSpace(line)
	if line == "" {
		return "", "", false
	}
	for i := 0; i < len(line); i++ {
		if line[i] == '=' || line[i] == ' ' || line[i] == '\t' {
			key := line[:i]
			rest := strings.TrimSpace(line[i+1:])
			rest = strings.TrimPrefix(rest, "=")
			rest = strings.TrimSpace(rest)
			return key, rest, key != ""
		}
	}
	return "", "", false
}

func splitFieldsQuoted(s string) []string {
	var fields []string
	var cur strings.Builder
	inQuote := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch {
		case ch == '"':
			inQuote = !inQuote
		case !inQuote && (ch == ' ' || ch == '\t'):
			if cur.Len() > 0 {
				fields = append(fields, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteByte(ch)
		}
	}
	if cur.Len() > 0 {
		fields = append(fields, cur.String())
	}
	return fields
}

func unquote(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return s[1 : len(s)-1]
	}
	return s
}

func parseSSHBool(v string) bool {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "yes", "true", "1", "on":
		return true
	default:
		return false
	}
}

func expandTilde(p, homeDir string) string {
	p = strings.TrimSpace(p)
	if p == "" || homeDir == "" {
		return p
	}
	if p == "~" {
		return homeDir
	}
	if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		return filepath.Join(homeDir, p[2:])
	}
	return p
}

func cleanPath(p string) string {
	if p == "" {
		return ""
	}
	if abs, err := filepath.Abs(p); err == nil {
		return filepath.Clean(abs)
	}
	return filepath.Clean(p)
}

func canonicalPath(p string) string {
	cleaned := cleanPath(p)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return filepath.Clean(resolved)
	}
	return cleaned
}
