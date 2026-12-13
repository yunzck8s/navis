package policy

import (
	"path"
	"strings"
)

// DefaultHideGlobs lists sensitive files and directories hidden by hidefs by default.
var DefaultHideGlobs = []string{
	".env",
	".env.*",
	"*.pem",
	"*.key",
	"id_rsa",
	"id_ed25519",
	".git",
	".git/**",
}

type compiledGlob struct {
	raw       string
	hasSlash  bool
	segments  []string
	hasDouble bool
}

func compileGlobs(patterns []string) []compiledGlob {
	seen := make(map[string]struct{}, len(patterns))
	out := make([]compiledGlob, 0, len(patterns))
	for _, raw := range patterns {
		norm := normalizeGlobPattern(raw)
		if norm == "" {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}

		hasSlash := strings.Contains(norm, "/")
		segs := strings.Split(norm, "/")
		hasDouble := false
		for _, s := range segs {
			if s == "**" {
				hasDouble = true
				break
			}
		}
		out = append(out, compiledGlob{
			raw:       norm,
			hasSlash:  hasSlash,
			segments:  segs,
			hasDouble: hasDouble,
		})
	}
	return out
}

func normalizeGlobPattern(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return ""
	}
	p = strings.ReplaceAll(p, "\\", "/")
	for strings.HasPrefix(p, "./") {
		p = strings.TrimPrefix(p, "./")
	}
	p = strings.TrimPrefix(p, "/")
	p = strings.TrimSuffix(p, "/")
	if p == "" || p == "." {
		return ""
	}
	return p
}

// matchNormalizedPath reports whether a clean, slash-separated relative path
// (e.g. "sub/.env", ".git/HEAD", "certs/server.pem") matches the compiled glob.
// Any match on an ancestor directory automatically hides all of its descendants.
func (g compiledGlob) matchNormalizedPath(rel string) bool {
	if rel == "" || rel == "." {
		return false
	}
	pathSegs := strings.Split(rel, "/")

	// Simple basename/segment pattern (no '/'): match any segment in the path.
	// This ensures ".env" hides both ".env" and "app/.env", and ".git" hides ".git/config".
	if !g.hasSlash {
		for _, seg := range pathSegs {
			if ok, err := path.Match(g.raw, seg); err == nil && ok {
				return true
			}
		}
		return false
	}

	// Path-scoped pattern (contains '/'): check full path and every ancestor prefix
	// so hiding a directory path hides everything inside it.
	for end := 1; end <= len(pathSegs); end++ {
		if matchSegments(g.segments, pathSegs[:end]) {
			return true
		}
	}
	return false
}

// matchSegments matches pattern segments (supporting "**" for 0+ segments and
// path.Match wildcards per segment) against path segments.
func matchSegments(patSegs, pathSegs []string) bool {
	return matchSegmentsAt(patSegs, pathSegs, 0, 0)
}

func matchSegmentsAt(patSegs, pathSegs []string, pi, si int) bool {
	for pi < len(patSegs) {
		if patSegs[pi] == "**" {
			for pi+1 < len(patSegs) && patSegs[pi+1] == "**" {
				pi++
			}
			if pi == len(patSegs)-1 {
				return true
			}
			for k := si; k <= len(pathSegs); k++ {
				if matchSegmentsAt(patSegs, pathSegs, pi+1, k) {
					return true
				}
			}
			return false
		}
		if si >= len(pathSegs) {
			return false
		}
		ok, err := path.Match(patSegs[pi], pathSegs[si])
		if err != nil || !ok {
			return false
		}
		pi++
		si++
	}
	return si == len(pathSegs)
}
