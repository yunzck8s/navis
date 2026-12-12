package harness

import "strings"

// mergeEnv returns a copy of base with overrides applied. Keys are matched
// case-insensitively so child processes never see duplicate or stale host
// variables (notably on Windows). Entries whose final value is empty ("KEY=")
// are omitted from the resulting environment.
func mergeEnv(base, overrides []string) []string {
	type entry struct {
		key string
		val string
		raw string
	}
	index := make(map[string]int, len(base)+len(overrides))
	var entries []entry

	apply := func(list []string) {
		for _, kv := range list {
			k, v, ok := strings.Cut(kv, "=")
			if !ok || k == "" {
				continue
			}
			norm := strings.ToUpper(k)
			if i, exists := index[norm]; exists {
				entries[i] = entry{key: k, val: v, raw: kv}
			} else {
				index[norm] = len(entries)
				entries = append(entries, entry{key: k, val: v, raw: kv})
			}
		}
	}

	apply(base)
	apply(overrides)

	out := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.val == "" {
			continue
		}
		out = append(out, e.raw)
	}
	return out
}
