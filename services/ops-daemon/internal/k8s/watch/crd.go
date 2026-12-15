package watch

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8swatch "k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

var crdGVR = schema.GroupVersionResource{
	Group:    "apiextensions.k8s.io",
	Version:  "v1",
	Resource: "customresourcedefinitions",
}

// CRDOptions configures clustersInUse-gated CRD discovery and watching.
type CRDOptions struct {
	WatchIdleTimeout time.Duration
	TeardownGrace    time.Duration
}

type crdClusterState struct {
	clusterID string
	refCount  int
	cancel    context.CancelFunc
	grace     *time.Timer

	mu   sync.RWMutex
	crds map[string]types.CrdDescriptor // crd.Name -> descriptor
	byGVR map[string]types.CrdDescriptor // gvr.String() -> descriptor
}

// CRDRegistry maintains clustersInUse-gated CustomResourceDefinition discovery,
// GVR mapping, and additionalPrinterColumns metadata.
type CRDRegistry struct {
	clusters types.ClusterClientProvider
	opts     CRDOptions

	mu     sync.Mutex
	inUse  map[string]*crdClusterState
	closed bool
	wg     sync.WaitGroup
}

// NewCRDRegistry creates a CRDRegistry backed by ClusterClientProvider.
func NewCRDRegistry(clusters types.ClusterClientProvider, opts CRDOptions) *CRDRegistry {
	if opts.WatchIdleTimeout <= 0 {
		opts.WatchIdleTimeout = 120 * time.Second
	}
	if opts.TeardownGrace <= 0 {
		opts.TeardownGrace = 30 * time.Second
	}
	return &CRDRegistry{
		clusters: clusters,
		opts:     opts,
		inUse:    make(map[string]*crdClusterState),
	}
}

// MarkClusterInUse increments the in-use reference count for clusterID and starts
// CRD discovery/watch if not already active. Returns an idempotent release func.
func (r *CRDRegistry) MarkClusterInUse(clusterID string) func() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return func() {}
	}
	st, exists := r.inUse[clusterID]
	if !exists {
		st = &crdClusterState{
			clusterID: clusterID,
			crds:      make(map[string]types.CrdDescriptor),
			byGVR:     make(map[string]types.CrdDescriptor),
		}
		r.inUse[clusterID] = st
	}
	if st.grace != nil {
		st.grace.Stop()
		st.grace = nil
	}
	st.refCount++
	shouldStart := st.cancel == nil
	if shouldStart {
		ctx, cancel := context.WithCancel(context.Background())
		st.cancel = cancel
		r.wg.Add(1)
		go r.watchCRDs(ctx, st)
	}
	r.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			r.releaseCluster(clusterID)
		})
	}
}

func (r *CRDRegistry) releaseCluster(clusterID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	st, ok := r.inUse[clusterID]
	if !ok {
		return
	}
	if st.refCount > 0 {
		st.refCount--
	}
	if st.refCount == 0 && st.grace == nil {
		grace := r.opts.TeardownGrace
		st.grace = time.AfterFunc(grace, func() {
			r.mu.Lock()
			cur, ok := r.inUse[clusterID]
			if !ok || cur.refCount > 0 {
				r.mu.Unlock()
				return
			}
			cur.grace = nil
			cancel := cur.cancel
			delete(r.inUse, clusterID)
			r.mu.Unlock()
			if cancel != nil {
				cancel()
			}
		})
	}
}

// IsClusterInUse reports whether clusterID currently has active consumers in clustersInUse.
func (r *CRDRegistry) IsClusterInUse(clusterID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	st, ok := r.inUse[clusterID]
	return ok && st.refCount > 0
}

// ListCRDs returns discovered CRDs for clusterID. If clusterID is not in
// clustersInUse, it returns an empty slice without querying the API server.
func (r *CRDRegistry) ListCRDs(ctx context.Context, clusterID string) ([]types.CrdDescriptor, error) {
	r.mu.Lock()
	st, ok := r.inUse[clusterID]
	inUse := ok && st.refCount > 0
	r.mu.Unlock()
	if !inUse {
		return []types.CrdDescriptor{}, nil
	}

	// Ensure initial list is populated if watch hasn't completed its first sync yet.
	st.mu.RLock()
	empty := len(st.crds) == 0
	st.mu.RUnlock()
	if empty {
		if err := r.syncOnce(ctx, st); err != nil {
			return nil, err
		}
	}

	st.mu.RLock()
	defer st.mu.RUnlock()
	out := make([]types.CrdDescriptor, 0, len(st.crds))
	for _, d := range st.crds {
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// LookupCRD looks up a CRD descriptor by clusterID and GVR.
func (r *CRDRegistry) LookupCRD(clusterID string, gvr types.GVR) (types.CrdDescriptor, bool) {
	r.mu.Lock()
	st, ok := r.inUse[clusterID]
	r.mu.Unlock()
	if !ok {
		return types.CrdDescriptor{}, false
	}
	key := gvr.String()
	st.mu.RLock()
	defer st.mu.RUnlock()
	d, found := st.byGVR[key]
	return d, found
}

// LookupPrinterColumns returns additionalPrinterColumns for a cluster+GVR if known.
func (r *CRDRegistry) LookupPrinterColumns(clusterID string, gvr types.GVR) []types.PrinterColumn {
	if d, ok := r.LookupCRD(clusterID, gvr); ok {
		return d.PrinterColumns
	}
	return nil
}

// Close stops all CRD watches and waits for background goroutines to exit.
func (r *CRDRegistry) Close() error {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	cancels := make([]context.CancelFunc, 0, len(r.inUse))
	for _, st := range r.inUse {
		if st.grace != nil {
			st.grace.Stop()
			st.grace = nil
		}
		if st.cancel != nil {
			cancels = append(cancels, st.cancel)
		}
	}
	r.inUse = make(map[string]*crdClusterState)
	r.mu.Unlock()

	for _, c := range cancels {
		c()
	}
	r.wg.Wait()
	return nil
}

func (r *CRDRegistry) syncOnce(ctx context.Context, st *crdClusterState) error {
	if r.clusters == nil {
		return nil
	}
	_, _, dyn, err := r.clusters.GetClusterConfig(ctx, st.clusterID)
	if err != nil {
		return err
	}
	_, err = r.listAndApply(ctx, dyn, st)
	return err
}

func (r *CRDRegistry) listAndApply(ctx context.Context, dyn dynamic.Interface, st *crdClusterState) (string, error) {
	var all []unstructured.Unstructured
	var continueTok string
	var rv string

	for {
		list, err := dyn.Resource(crdGVR).List(ctx, metav1.ListOptions{
			Limit:    defaultListPageSize,
			Continue: continueTok,
		})
		if err != nil {
			return "", err
		}
		all = append(all, list.Items...)
		rv = list.GetResourceVersion()
		continueTok = list.GetContinue()
		if continueTok == "" {
			break
		}
	}

	nextCRDs := make(map[string]types.CrdDescriptor, len(all))
	nextByGVR := make(map[string]types.CrdDescriptor, len(all))
	for i := range all {
		if desc, ok := parseCRDDescriptor(&all[i]); ok {
			nextCRDs[desc.Name] = desc
			g := types.GVR{
				Group:      desc.Group,
				Version:    desc.Version,
				Resource:   desc.Plural,
				Kind:       desc.Kind,
				Namespaced: strings.EqualFold(desc.Scope, "Namespaced"),
			}
			nextByGVR[g.String()] = desc
		}
	}

	st.mu.Lock()
	st.crds = nextCRDs
	st.byGVR = nextByGVR
	st.mu.Unlock()
	return rv, nil
}

func (r *CRDRegistry) watchCRDs(ctx context.Context, st *crdClusterState) {
	defer r.wg.Done()
	if r.clusters == nil {
		return
	}

	for {
		if ctx.Err() != nil {
			return
		}
		_, _, dyn, err := r.clusters.GetClusterConfig(ctx, st.clusterID)
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
				continue
			}
		}

		rv, err := r.listAndApply(ctx, dyn, st)
		if err != nil {
			if apierrors.IsNotFound(err) || apierrors.IsForbidden(err) {
				// Cluster may not allow CRD listing; back off quietly.
				select {
				case <-ctx.Done():
					return
				case <-time.After(15 * time.Second):
					continue
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(2 * time.Second):
				continue
			}
		}

		for {
			if ctx.Err() != nil {
				return
			}
			w, wErr := dyn.Resource(crdGVR).Watch(ctx, metav1.ListOptions{
				ResourceVersion:     rv,
				AllowWatchBookmarks: true,
			})
			if wErr != nil {
				if apierrors.IsResourceExpired(wErr) {
					break // relist
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(1 * time.Second):
					break
				}
				continue
			}

			relist := r.consumeCRDWatch(ctx, w, st, &rv)
			w.Stop()
			if relist {
				break
			}
		}
	}
}

func (r *CRDRegistry) consumeCRDWatch(ctx context.Context, w k8swatch.Interface, st *crdClusterState, rv *string) (relist bool) {
	idle := time.NewTimer(r.opts.WatchIdleTimeout)
	defer idle.Stop()

	for {
		select {
		case <-ctx.Done():
			return false
		case <-idle.C:
			return false // reconnect watch
		case ev, ok := <-w.ResultChan():
			if !ok {
				return false
			}
			if !idle.Stop() {
				select {
				case <-idle.C:
				default:
				}
			}
			idle.Reset(r.opts.WatchIdleTimeout)

			switch ev.Type {
			case k8swatch.Bookmark:
				if u, ok := ev.Object.(*unstructured.Unstructured); ok && u.GetResourceVersion() != "" {
					*rv = u.GetResourceVersion()
				}
			case k8swatch.Error:
				if stObj, ok := ev.Object.(*metav1.Status); ok && stObj.Code == 410 {
					return true
				}
				return true
			case k8swatch.Added, k8swatch.Modified:
				u, ok := ev.Object.(*unstructured.Unstructured)
				if !ok {
					continue
				}
				if u.GetResourceVersion() != "" {
					*rv = u.GetResourceVersion()
				}
				if desc, ok := parseCRDDescriptor(u); ok {
					g := types.GVR{
						Group:      desc.Group,
						Version:    desc.Version,
						Resource:   desc.Plural,
						Kind:       desc.Kind,
						Namespaced: strings.EqualFold(desc.Scope, "Namespaced"),
					}
					st.mu.Lock()
					st.crds[desc.Name] = desc
					st.byGVR[g.String()] = desc
					st.mu.Unlock()
				}
			case k8swatch.Deleted:
				u, ok := ev.Object.(*unstructured.Unstructured)
				if !ok {
					continue
				}
				if u.GetResourceVersion() != "" {
					*rv = u.GetResourceVersion()
				}
				st.mu.Lock()
				if prev, exists := st.crds[u.GetName()]; exists {
					g := types.GVR{
						Group:      prev.Group,
						Version:    prev.Version,
						Resource:   prev.Plural,
						Kind:       prev.Kind,
						Namespaced: strings.EqualFold(prev.Scope, "Namespaced"),
					}
					delete(st.byGVR, g.String())
					delete(st.crds, u.GetName())
				}
				st.mu.Unlock()
			}
		}
	}
}

func parseCRDDescriptor(u *unstructured.Unstructured) (types.CrdDescriptor, bool) {
	if u == nil {
		return types.CrdDescriptor{}, false
	}
	group, _, _ := unstructured.NestedString(u.Object, "spec", "group")
	scope, _, _ := unstructured.NestedString(u.Object, "spec", "scope")
	plural, _, _ := unstructured.NestedString(u.Object, "spec", "names", "plural")
	singular, _, _ := unstructured.NestedString(u.Object, "spec", "names", "singular")
	kind, _, _ := unstructured.NestedString(u.Object, "spec", "names", "kind")
	categories, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "names", "categories")
	shortNames, _, _ := unstructured.NestedStringSlice(u.Object, "spec", "names", "shortNames")

	versionsRaw, _, _ := unstructured.NestedSlice(u.Object, "spec", "versions")
	var chosenVersion string
	var cols []types.PrinterColumn
	for _, vRaw := range versionsRaw {
		vMap, ok := vRaw.(map[string]any)
		if !ok {
			continue
		}
		served, _ := vMap["served"].(bool)
		storage, _ := vMap["storage"].(bool)
		vName, _ := vMap["name"].(string)
		if !served && chosenVersion != "" {
			continue
		}
		if chosenVersion == "" || storage {
			chosenVersion = vName
			cols = parsePrinterColumns(vMap["additionalPrinterColumns"])
		}
		if storage {
			break
		}
	}
	if group == "" || chosenVersion == "" || plural == "" {
		return types.CrdDescriptor{}, false
	}
	if categories == nil {
		categories = []string{}
	}
	if shortNames == nil {
		shortNames = []string{}
	}
	if cols == nil {
		cols = []types.PrinterColumn{}
	}
	return types.CrdDescriptor{
		Name:           u.GetName(),
		Group:          group,
		Version:        chosenVersion,
		Plural:         plural,
		Singular:       singular,
		Kind:           kind,
		Scope:          scope,
		Categories:     categories,
		ShortNames:     shortNames,
		PrinterColumns: cols,
	}, true
}

func parsePrinterColumns(raw any) []types.PrinterColumn {
	slice, ok := raw.([]any)
	if !ok {
		return nil
	}
	cols := make([]types.PrinterColumn, 0, len(slice))
	for _, item := range slice {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		name, _ := m["name"].(string)
		colType, _ := m["type"].(string)
		desc, _ := m["description"].(string)
		jsonPath, _ := m["jsonPath"].(string)
		format, _ := m["format"].(string)
		var prio *int32
		switch v := m["priority"].(type) {
		case int64:
			p := int32(v)
			prio = &p
		case float64:
			p := int32(v)
			prio = &p
		}
		cols = append(cols, types.PrinterColumn{
			Name:        name,
			Type:        colType,
			Description: desc,
			JSONPath:    jsonPath,
			Priority:    prio,
			Format:      format,
		})
	}
	return cols
}

// EvaluateJSONPath evaluates a Kubernetes CRD additionalPrinterColumns JSONPath
// expression against obj and returns a display string ("" if missing).
// Supports dot-paths, bracketed map keys ['foo.bar/baz'], array indices [0] / [-1] / [*],
// and filter predicates [?(@.field=="val")] / [?(@.field=='val')].
func EvaluateJSONPath(obj map[string]any, expr string) string {
	if obj == nil {
		return ""
	}
	tokens := tokenizeJSONPath(expr)
	if len(tokens) == 0 {
		return ""
	}
	vals := []any{obj}
	for _, tok := range tokens {
		vals = applyJSONPathToken(vals, tok)
		if len(vals) == 0 {
			return ""
		}
	}
	parts := make([]string, 0, len(vals))
	for _, v := range vals {
		if s := formatJSONPathValue(v); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, ",")
}

type jpTokenKind int

const (
	jpKey jpTokenKind = iota
	jpIndex
	jpWildcard
	jpFilter
)

type jpToken struct {
	kind  jpTokenKind
	key   string
	index int
	val   string
}

func tokenizeJSONPath(expr string) []jpToken {
	s := strings.TrimSpace(expr)
	s = strings.TrimPrefix(s, "$")
	s = strings.TrimPrefix(s, "{")
	s = strings.TrimSuffix(s, "}")
	s = strings.TrimSpace(s)

	var tokens []jpToken
	i := 0
	for i < len(s) {
		if s[i] == '.' {
			i++
			continue
		}
		if s[i] == '[' {
			end := findClosingBracket(s, i)
			if end < 0 {
				return nil
			}
			inner := strings.TrimSpace(s[i+1 : end])
			i = end + 1
			tokens = append(tokens, parseBracketToken(inner))
			continue
		}
		// Plain dot-separated key until '.' or '['
		start := i
		for i < len(s) && s[i] != '.' && s[i] != '[' {
			i++
		}
		key := strings.TrimSpace(s[start:i])
		if key != "" {
			if key == "*" {
				tokens = append(tokens, jpToken{kind: jpWildcard})
			} else {
				tokens = append(tokens, jpToken{kind: jpKey, key: key})
			}
		}
	}
	return tokens
}

func findClosingBracket(s string, openIdx int) int {
	inSingle, inDouble := false, false
	depth := 0
	for i := openIdx; i < len(s); i++ {
		c := s[i]
		if c == '\'' && !inDouble {
			inSingle = !inSingle
		} else if c == '"' && !inSingle {
			inDouble = !inDouble
		} else if !inSingle && !inDouble {
			if c == '[' {
				depth++
			} else if c == ']' {
				depth--
				if depth == 0 {
					return i
				}
			}
		}
	}
	return -1
}

func parseBracketToken(inner string) jpToken {
	if inner == "*" {
		return jpToken{kind: jpWildcard}
	}
	if strings.HasPrefix(inner, "?(") && strings.HasSuffix(inner, ")") {
		cond := strings.TrimSpace(inner[2 : len(inner)-1])
		// Support @.field=="val" or @.field=='val'
		if lhs, rhs, ok := strings.Cut(cond, "=="); ok {
			field := strings.TrimSpace(lhs)
			field = strings.TrimPrefix(field, "@.")
			field = strings.TrimPrefix(field, "@")
			val := strings.TrimSpace(rhs)
			val = trimQuotes(val)
			return jpToken{kind: jpFilter, key: field, val: val}
		}
	}
	if (strings.HasPrefix(inner, "'") && strings.HasSuffix(inner, "'")) ||
		(strings.HasPrefix(inner, "\"") && strings.HasSuffix(inner, "\"")) {
		return jpToken{kind: jpKey, key: trimQuotes(inner)}
	}
	if idx, err := strconv.Atoi(inner); err == nil {
		return jpToken{kind: jpIndex, index: idx}
	}
	return jpToken{kind: jpKey, key: inner}
}

func trimQuotes(s string) string {
	if len(s) >= 2 {
		if (s[0] == '\'' && s[len(s)-1] == '\'') || (s[0] == '"' && s[len(s)-1] == '"') {
			return s[1 : len(s)-1]
		}
	}
	return s
}

func applyJSONPathToken(vals []any, tok jpToken) []any {
	var next []any
	for _, cur := range vals {
		switch tok.kind {
		case jpKey:
			if m, ok := cur.(map[string]any); ok {
				if v, exists := m[tok.key]; exists && v != nil {
					next = append(next, v)
				}
			}
		case jpIndex:
			if arr, ok := cur.([]any); ok {
				idx := tok.index
				if idx < 0 {
					idx = len(arr) + idx
				}
				if idx >= 0 && idx < len(arr) && arr[idx] != nil {
					next = append(next, arr[idx])
				}
			}
		case jpWildcard:
			switch c := cur.(type) {
			case []any:
				for _, el := range c {
					if el != nil {
						next = append(next, el)
					}
				}
			case map[string]any:
				keys := make([]string, 0, len(c))
				for k := range c {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				for _, k := range keys {
					if c[k] != nil {
						next = append(next, c[k])
					}
				}
			}
		case jpFilter:
			if arr, ok := cur.([]any); ok {
				for _, el := range arr {
					m, ok := el.(map[string]any)
					if !ok {
						continue
					}
					got := EvaluateJSONPath(m, "."+tok.key)
					if got == tok.val {
						next = append(next, el)
					}
				}
			}
		}
	}
	return next
}

func formatJSONPathValue(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case int:
		return strconv.Itoa(x)
	case int32:
		return strconv.FormatInt(int64(x), 10)
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		if x == float64(int64(x)) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	default:
		return fmt.Sprintf("%v", x)
	}
}
