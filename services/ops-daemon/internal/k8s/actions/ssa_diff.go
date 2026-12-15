package actions

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8stypes "k8s.io/apimachinery/pkg/types"
	yamlutil "k8s.io/apimachinery/pkg/util/yaml"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/restmapper"
	sigsyaml "sigs.k8s.io/yaml"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const defaultFieldManager = "navis"

// AppliedResource summarizes a single resource committed by ApplyYAML.
type AppliedResource struct {
	Kind       string `json:"kind"`
	APIVersion string `json:"apiVersion"`
	Name       string `json:"name"`
	Namespace  string `json:"namespace,omitempty"`
	Action     string `json:"action,omitempty"` // created | updated | unchanged
}

// ApplyYamlResult mirrors K8sApplyYamlResultSchema from packages/ipc-contract.
type ApplyYamlResult struct {
	OK               bool              `json:"ok"`
	AppliedResources []AppliedResource `json:"appliedResources"`
	Warnings         []string          `json:"warnings"`
	Error            string            `json:"error,omitempty"`
}

// Applier performs Server-Side Apply Dry-Run diffs and live commits.
type Applier struct {
	clients types.ClusterClientProvider
}

// NewApplier creates an Applier backed by the given ClusterClientProvider.
func NewApplier(clients types.ClusterClientProvider) *Applier {
	return &Applier{clients: clients}
}

// SsaDiff executes a Server-Side Apply Dry-Run (fieldManager="navis" by default)
// against live cluster state and returns normalized before/after YAML plus a
// unified diff preview and any SSA conflict details.
func (a *Applier) SsaDiff(ctx context.Context, req types.SsaDiffRequest) (types.SsaDiffResult, error) {
	if a.clients == nil {
		return types.SsaDiffResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.YAML) == "" {
		return types.SsaDiffResult{}, errors.New("clusterId and yaml are required")
	}

	docs, err := parseYAMLDocuments(req.YAML)
	if err != nil {
		return types.SsaDiffResult{}, err
	}
	for _, obj := range docs {
		if containsRedactedSecretValue(obj) {
			return types.SsaDiffResult{}, fmt.Errorf("invalid Secret %q: refusing to apply redacted Secret placeholder; reveal secret values before editing", obj.GetName())
		}
	}

	release := a.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, dynClient, err := a.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.SsaDiffResult{}, fmt.Errorf("get cluster client: %w", err)
	}
	if dynClient == nil {
		return types.SsaDiffResult{}, errors.New("dynamic client unavailable")
	}

	mapper, _ := buildRESTMapper(clientset.Discovery())
	fieldManager := strings.TrimSpace(req.FieldManager)
	if fieldManager == "" {
		fieldManager = defaultFieldManager
	}

	var beforeDocs []string
	var afterDocs []string
	var diffBlocks []string
	conflicts := make([]string, 0)
	warnings := make([]string, 0)
	allNew := true

	var firstKind, firstName, firstNS string

	for i, obj := range docs {
		gvr, namespaced, mapErr := resolveGVR(mapper, obj.GroupVersionKind())
		if mapErr != nil {
			return types.SsaDiffResult{}, mapErr
		}

		ns := obj.GetNamespace()
		if namespaced && ns == "" {
			if strings.TrimSpace(req.Namespace) != "" {
				ns = strings.TrimSpace(req.Namespace)
			} else {
				ns = "default"
			}
			obj.SetNamespace(ns)
		}
		if !namespaced {
			ns = ""
		}

		name := obj.GetName()
		if name == "" {
			return types.SsaDiffResult{}, fmt.Errorf("document %d (%s): metadata.name is required", i+1, obj.GetKind())
		}

		if i == 0 {
			firstKind = obj.GetKind()
			firstName = name
			firstNS = ns
		}

		ri := dynResource(dynClient, gvr, ns)

		liveObj, getErr := ri.Get(ctx, name, metav1.GetOptions{})
		isNew := false
		if getErr != nil {
			if apierrors.IsNotFound(getErr) {
				isNew = true
			} else {
				return types.SsaDiffResult{}, fmt.Errorf("get live %s %s: %w", obj.GetKind(), name, getErr)
			}
		}
		if !isNew {
			allNew = false
		}

		payload, mErr := json.Marshal(obj.Object)
		if mErr != nil {
			return types.SsaDiffResult{}, mErr
		}

		force := req.Force
		dryObj, patchErr := ri.Patch(ctx, name, k8stypes.ApplyPatchType, payload, metav1.PatchOptions{
			FieldManager: fieldManager,
			DryRun:       []string{metav1.DryRunAll},
			Force:        &force,
		})

		if patchErr != nil {
			if apierrors.IsConflict(patchErr) {
				conflicts = append(conflicts, extractConflictMessages(patchErr)...)
				// Still render intended manifest as afterYAML so user sees the diff alongside conflicts.
				dryObj = obj.DeepCopy()
			} else {
				return types.SsaDiffResult{}, fmt.Errorf("ssa dry-run %s %s: %w", obj.GetKind(), name, patchErr)
			}
		}

		isSecret := gvr.String() == "v1/secrets" || isSecretUnstructured(obj)

		var beforeYAML string
		if liveObj != nil {
			liveCopy := liveObj.DeepCopy()
			if !req.IncludeManagedFields {
				stripManagedFields(liveCopy)
			}
			if isSecret {
				redactSecretUnstructured(liveCopy)
			}
			bBytes, yErr := sigsyaml.Marshal(liveCopy.Object)
			if yErr != nil {
				return types.SsaDiffResult{}, yErr
			}
			beforeYAML = strings.TrimRight(string(bBytes), "\n")
		}

		var afterYAML string
		if dryObj != nil {
			dryCopy := dryObj.DeepCopy()
			if !req.IncludeManagedFields {
				stripManagedFields(dryCopy)
			}
			if isSecret {
				redactSecretUnstructured(dryCopy)
			}
			aBytes, yErr := sigsyaml.Marshal(dryCopy.Object)
			if yErr != nil {
				return types.SsaDiffResult{}, yErr
			}
			afterYAML = strings.TrimRight(string(aBytes), "\n")
		}

		beforeDocs = append(beforeDocs, beforeYAML)
		afterDocs = append(afterDocs, afterYAML)

		label := fmt.Sprintf("%s/%s", obj.GetKind(), name)
		if ns != "" {
			label = fmt.Sprintf("%s/%s/%s", obj.GetKind(), ns, name)
		}
		if u := GenerateUnifiedDiff(beforeYAML, afterYAML, label); u != "" {
			diffBlocks = append(diffBlocks, u)
		}
	}

	return types.SsaDiffResult{
		BeforeYAML:    joinYAMLDocs(beforeDocs),
		AfterYAML:     joinYAMLDocs(afterDocs),
		UnifiedDiff:   strings.Join(diffBlocks, "\n"),
		Conflicts:     conflicts,
		Warnings:      warnings,
		IsNewResource: allNew,
		Kind:          firstKind,
		Name:          firstName,
		Namespace:     firstNS,
	}, nil
}

// ApplyYAML commits one or more YAML manifests using Server-Side Apply.
func (a *Applier) ApplyYAML(ctx context.Context, req types.ApplyYamlRequest) (ApplyYamlResult, error) {
	if a.clients == nil {
		return ApplyYamlResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.YAML) == "" {
		return ApplyYamlResult{}, errors.New("clusterId and yaml are required")
	}

	docs, err := parseYAMLDocuments(req.YAML)
	if err != nil {
		return ApplyYamlResult{OK: false, Error: err.Error(), AppliedResources: []AppliedResource{}, Warnings: []string{}}, err
	}
	for _, obj := range docs {
		if containsRedactedSecretValue(obj) {
			msg := fmt.Sprintf("invalid Secret %q: refusing to apply redacted Secret placeholder; reveal secret values before editing", obj.GetName())
			return ApplyYamlResult{OK: false, Error: msg, AppliedResources: []AppliedResource{}, Warnings: []string{}}, errors.New(msg)
		}
	}

	release := a.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, dynClient, err := a.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return ApplyYamlResult{}, fmt.Errorf("get cluster client: %w", err)
	}
	if dynClient == nil {
		return ApplyYamlResult{}, errors.New("dynamic client unavailable")
	}

	mapper, _ := buildRESTMapper(clientset.Discovery())
	fieldManager := strings.TrimSpace(req.FieldManager)
	if fieldManager == "" {
		fieldManager = defaultFieldManager
	}

	applied := make([]AppliedResource, 0, len(docs))
	warnings := make([]string, 0)

	for i, obj := range docs {
		gvr, namespaced, mapErr := resolveGVR(mapper, obj.GroupVersionKind())
		if mapErr != nil {
			return ApplyYamlResult{OK: false, AppliedResources: applied, Warnings: warnings, Error: mapErr.Error()}, mapErr
		}

		ns := obj.GetNamespace()
		if namespaced && ns == "" {
			if strings.TrimSpace(req.Namespace) != "" {
				ns = strings.TrimSpace(req.Namespace)
			} else {
				ns = "default"
			}
			obj.SetNamespace(ns)
		}
		if !namespaced {
			ns = ""
		}

		name := obj.GetName()
		if name == "" {
			msg := fmt.Sprintf("document %d (%s): metadata.name is required", i+1, obj.GetKind())
			return ApplyYamlResult{OK: false, AppliedResources: applied, Warnings: warnings, Error: msg}, errors.New(msg)
		}

		ri := dynResource(dynClient, gvr, ns)

		var prevRV string
		liveObj, getErr := ri.Get(ctx, name, metav1.GetOptions{})
		existed := getErr == nil
		if existed && liveObj != nil {
			prevRV = liveObj.GetResourceVersion()
		}

		payload, mErr := json.Marshal(obj.Object)
		if mErr != nil {
			return ApplyYamlResult{OK: false, AppliedResources: applied, Warnings: warnings, Error: mErr.Error()}, mErr
		}

		force := req.Force
		resObj, patchErr := ri.Patch(ctx, name, k8stypes.ApplyPatchType, payload, metav1.PatchOptions{
			FieldManager: fieldManager,
			Force:        &force,
		})
		if patchErr != nil {
			return ApplyYamlResult{
				OK:               false,
				AppliedResources: applied,
				Warnings:         warnings,
				Error:            patchErr.Error(),
			}, fmt.Errorf("apply %s %s: %w", obj.GetKind(), name, patchErr)
		}

		action := "updated"
		if !existed {
			action = "created"
		} else if resObj != nil && prevRV != "" && resObj.GetResourceVersion() == prevRV {
			action = "unchanged"
		}

		applied = append(applied, AppliedResource{
			Kind:       obj.GetKind(),
			APIVersion: obj.GetAPIVersion(),
			Name:       name,
			Namespace:  ns,
			Action:     action,
		})
	}

	return ApplyYamlResult{
		OK:               true,
		AppliedResources: applied,
		Warnings:         warnings,
	}, nil
}

func parseYAMLDocuments(raw string) ([]*unstructured.Unstructured, error) {
	decoder := yamlutil.NewYAMLOrJSONDecoder(strings.NewReader(raw), 4096)
	var docs []*unstructured.Unstructured
	for {
		var m map[string]any
		err := decoder.Decode(&m)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("decode yaml: %w", err)
		}
		if len(m) == 0 {
			continue
		}
		u := &unstructured.Unstructured{Object: m}
		if u.GetKind() == "" || u.GetAPIVersion() == "" {
			return nil, fmt.Errorf("manifest document %d missing apiVersion or kind", len(docs)+1)
		}
		docs = append(docs, u)
	}
	if len(docs) == 0 {
		return nil, errors.New("no valid Kubernetes manifest documents found")
	}
	return docs, nil
}

func buildRESTMapper(disc discovery.DiscoveryInterface) (meta.RESTMapper, error) {
	if disc == nil {
		return nil, errors.New("discovery client is nil")
	}
	gr, err := restmapper.GetAPIGroupResources(disc)
	if err != nil || len(gr) == 0 {
		return nil, err
	}
	return restmapper.NewDiscoveryRESTMapper(gr), nil
}

func resolveGVR(mapper meta.RESTMapper, gvk schema.GroupVersionKind) (types.GVR, bool, error) {
	if mapper != nil {
		mapping, err := mapper.RESTMapping(gvk.GroupKind(), gvk.Version)
		if err == nil && mapping != nil {
			namespaced := mapping.Scope.Name() == meta.RESTScopeNameNamespace
			return types.GVR{
				Group:      mapping.Resource.Group,
				Version:    mapping.Resource.Version,
				Resource:   mapping.Resource.Resource,
				Kind:       gvk.Kind,
				Namespaced: namespaced,
			}, namespaced, nil
		}
	}

	// Fallback table for well-known built-in resources when discovery is unavailable (e.g. unit tests).
	if gvr, ns, ok := fallbackBuiltinGVR(gvk); ok {
		return gvr, ns, nil
	}

	plural, _ := meta.UnsafeGuessKindToResource(gvk)
	namespaced := !isClusterScopedKind(gvk.Kind)
	return types.GVR{
		Group:      gvk.Group,
		Version:    gvk.Version,
		Resource:   plural.Resource,
		Kind:       gvk.Kind,
		Namespaced: namespaced,
	}, namespaced, nil
}

func fallbackBuiltinGVR(gvk schema.GroupVersionKind) (types.GVR, bool, bool) {
	type entry struct {
		resource   string
		namespaced bool
	}
	table := map[schema.GroupVersionKind]entry{
		{Group: "", Version: "v1", Kind: "Pod"}:                                          {resource: "pods", namespaced: true},
		{Group: "", Version: "v1", Kind: "Service"}:                                      {resource: "services", namespaced: true},
		{Group: "", Version: "v1", Kind: "ConfigMap"}:                                    {resource: "configmaps", namespaced: true},
		{Group: "", Version: "v1", Kind: "Secret"}:                                       {resource: "secrets", namespaced: true},
		{Group: "", Version: "v1", Kind: "ServiceAccount"}:                               {resource: "serviceaccounts", namespaced: true},
		{Group: "", Version: "v1", Kind: "PersistentVolumeClaim"}:                        {resource: "persistentvolumeclaims", namespaced: true},
		{Group: "", Version: "v1", Kind: "PersistentVolume"}:                             {resource: "persistentvolumes", namespaced: false},
		{Group: "", Version: "v1", Kind: "Namespace"}:                                    {resource: "namespaces", namespaced: false},
		{Group: "", Version: "v1", Kind: "Node"}:                                         {resource: "nodes", namespaced: false},
		{Group: "apps", Version: "v1", Kind: "Deployment"}:                               {resource: "deployments", namespaced: true},
		{Group: "apps", Version: "v1", Kind: "StatefulSet"}:                              {resource: "statefulsets", namespaced: true},
		{Group: "apps", Version: "v1", Kind: "DaemonSet"}:                                {resource: "daemonsets", namespaced: true},
		{Group: "apps", Version: "v1", Kind: "ReplicaSet"}:                               {resource: "replicasets", namespaced: true},
		{Group: "batch", Version: "v1", Kind: "Job"}:                                     {resource: "jobs", namespaced: true},
		{Group: "batch", Version: "v1", Kind: "CronJob"}:                                 {resource: "cronjobs", namespaced: true},
		{Group: "networking.k8s.io", Version: "v1", Kind: "Ingress"}:                     {resource: "ingresses", namespaced: true},
		{Group: "rbac.authorization.k8s.io", Version: "v1", Kind: "Role"}:                {resource: "roles", namespaced: true},
		{Group: "rbac.authorization.k8s.io", Version: "v1", Kind: "RoleBinding"}:         {resource: "rolebindings", namespaced: true},
		{Group: "rbac.authorization.k8s.io", Version: "v1", Kind: "ClusterRole"}:         {resource: "clusterroles", namespaced: false},
		{Group: "rbac.authorization.k8s.io", Version: "v1", Kind: "ClusterRoleBinding"}:  {resource: "clusterrolebindings", namespaced: false},
		{Group: "storage.k8s.io", Version: "v1", Kind: "StorageClass"}:                   {resource: "storageclasses", namespaced: false},
		{Group: "apiextensions.k8s.io", Version: "v1", Kind: "CustomResourceDefinition"}: {resource: "customresourcedefinitions", namespaced: false},
	}
	e, ok := table[gvk]
	if !ok {
		return types.GVR{}, false, false
	}
	return types.GVR{
		Group:      gvk.Group,
		Version:    gvk.Version,
		Resource:   e.resource,
		Kind:       gvk.Kind,
		Namespaced: e.namespaced,
	}, e.namespaced, true
}

func isClusterScopedKind(kind string) bool {
	switch kind {
	case "Node", "Namespace", "PersistentVolume", "ClusterRole", "ClusterRoleBinding", "StorageClass", "CustomResourceDefinition":
		return true
	default:
		return false
	}
}

func stripManagedFields(obj *unstructured.Unstructured) {
	if obj == nil {
		return
	}
	metaMap, ok := obj.Object["metadata"].(map[string]any)
	if !ok {
		return
	}
	delete(metaMap, "managedFields")
}

func isSecretUnstructured(u *unstructured.Unstructured) bool {
	if u == nil {
		return false
	}
	return strings.EqualFold(u.GetKind(), "Secret") && (u.GetAPIVersion() == "" || u.GetAPIVersion() == "v1")
}

func isRedactedPlaceholder(val string) bool {
	t := strings.TrimSpace(val)
	return t == "<REDACTED>" || t == "[REDACTED]"
}

func containsRedactedSecretValue(u *unstructured.Unstructured) bool {
	if !isSecretUnstructured(u) {
		return false
	}
	if dataMap, ok := u.Object["data"].(map[string]any); ok {
		for _, v := range dataMap {
			s, ok := v.(string)
			if !ok {
				continue
			}
			if isRedactedPlaceholder(s) {
				return true
			}
			if decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(s)); err == nil {
				if isRedactedPlaceholder(string(decoded)) {
					return true
				}
			}
		}
	}
	if strMap, ok := u.Object["stringData"].(map[string]any); ok {
		for _, v := range strMap {
			s, ok := v.(string)
			if !ok {
				continue
			}
			if isRedactedPlaceholder(s) {
				return true
			}
		}
	}
	return false
}

func redactSecretUnstructured(u *unstructured.Unstructured) {
	if u == nil {
		return
	}
	if dataMap, ok := u.Object["data"].(map[string]any); ok {
		for k := range dataMap {
			dataMap[k] = "<REDACTED>"
		}
	}
	if strMap, ok := u.Object["stringData"].(map[string]any); ok {
		for k := range strMap {
			strMap[k] = "<REDACTED>"
		}
	}
	if metaMap, ok := u.Object["metadata"].(map[string]any); ok {
		if annMap, ok := metaMap["annotations"].(map[string]any); ok {
			for k := range annMap {
				low := strings.ToLower(k)
				if k == "kubectl.kubernetes.io/last-applied-configuration" ||
					strings.Contains(low, "last-applied") ||
					strings.Contains(low, "token-secret") {
					delete(annMap, k)
				}
			}
		}
	}
}

func extractConflictMessages(err error) []string {
	var statusErr *apierrors.StatusError
	if errors.As(err, &statusErr) && statusErr.Status().Details != nil && len(statusErr.Status().Details.Causes) > 0 {
		out := make([]string, 0, len(statusErr.Status().Details.Causes))
		for _, c := range statusErr.Status().Details.Causes {
			if c.Field != "" {
				out = append(out, fmt.Sprintf("%s: %s", c.Field, c.Message))
			} else if c.Message != "" {
				out = append(out, c.Message)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return []string{err.Error()}
}

func joinYAMLDocs(docs []string) string {
	var nonEmpty []string
	for _, d := range docs {
		if strings.TrimSpace(d) != "" {
			nonEmpty = append(nonEmpty, d)
		}
	}
	return strings.Join(nonEmpty, "\n---\n")
}

// GenerateUnifiedDiff computes a standard unified diff between before and after text.
func GenerateUnifiedDiff(before, after, label string) string {
	if before == after {
		return ""
	}
	aLines := splitDiffLines(before)
	bLines := splitDiffLines(after)

	ops := diffLineOps(aLines, bLines)
	if len(ops) == 0 {
		return ""
	}

	const contextLines = 3
	type hunk struct {
		aStart, aCount int
		bStart, bCount int
		lines          []string
	}

	var hunks []hunk
	n := len(ops)
	i := 0
	for i < n {
		if ops[i].kind == '=' {
			i++
			continue
		}
		start := i - contextLines
		if start < 0 {
			start = 0
		}
		end := i
		for end < n {
			if ops[end].kind != '=' {
				end++
				continue
			}
			// Look ahead to merge nearby changes within 2*contextLines.
			nextChange := end
			for nextChange < n && ops[nextChange].kind == '=' && nextChange-end <= contextLines*2 {
				nextChange++
			}
			if nextChange < n && ops[nextChange].kind != '=' {
				end = nextChange
				continue
			}
			break
		}
		hunkEnd := end + contextLines
		if hunkEnd > n {
			hunkEnd = n
		}

		aStart := ops[start].aLine
		bStart := ops[start].bLine
		var aCount, bCount int
		var hLines []string
		for k := start; k < hunkEnd; k++ {
			switch ops[k].kind {
			case '=':
				aCount++
				bCount++
				hLines = append(hLines, " "+ops[k].text)
			case '-':
				aCount++
				hLines = append(hLines, "-"+ops[k].text)
			case '+':
				bCount++
				hLines = append(hLines, "+"+ops[k].text)
			}
		}
		hunks = append(hunks, hunk{
			aStart: aStart,
			aCount: aCount,
			bStart: bStart,
			bCount: bCount,
			lines:  hLines,
		})
		i = hunkEnd
	}

	if len(hunks) == 0 {
		return ""
	}

	var buf bytes.Buffer
	fmt.Fprintf(&buf, "--- a/%s\n+++ b/%s\n", label, label)
	for _, h := range hunks {
		aStart := h.aStart
		if h.aCount == 0 && aStart > 0 {
			aStart--
		}
		bStart := h.bStart
		if h.bCount == 0 && bStart > 0 {
			bStart--
		}
		fmt.Fprintf(&buf, "@@ -%d,%d +%d,%d @@\n", aStart, h.aCount, bStart, h.bCount)
		for _, line := range h.lines {
			buf.WriteString(line)
			buf.WriteByte('\n')
		}
	}
	return strings.TrimRight(buf.String(), "\n")
}

type diffOp struct {
	kind  byte // '=', '-', '+'
	text  string
	aLine int // 1-based line index in a (or next line)
	bLine int // 1-based line index in b (or next line)
}

func splitDiffLines(s string) []string {
	if s == "" {
		return nil
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.TrimRight(s, "\n")
	if s == "" {
		return nil
	}
	return strings.Split(s, "\n")
}

func diffLineOps(a, b []string) []diffOp {
	m, n := len(a), len(b)
	// LCS DP table
	dp := make([][]int, m+1)
	for i := range dp {
		dp[i] = make([]int, n+1)
	}
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			if a[i] == b[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else if dp[i+1][j] >= dp[i][j+1] {
				dp[i][j] = dp[i+1][j]
			} else {
				dp[i][j] = dp[i][j+1]
			}
		}
	}

	ops := make([]diffOp, 0, m+n)
	i, j := 0, 0
	for i < m && j < n {
		if a[i] == b[j] {
			ops = append(ops, diffOp{kind: '=', text: a[i], aLine: i + 1, bLine: j + 1})
			i++
			j++
		} else if dp[i+1][j] >= dp[i][j+1] {
			ops = append(ops, diffOp{kind: '-', text: a[i], aLine: i + 1, bLine: j + 1})
			i++
		} else {
			ops = append(ops, diffOp{kind: '+', text: b[j], aLine: i + 1, bLine: j + 1})
			j++
		}
	}
	for i < m {
		ops = append(ops, diffOp{kind: '-', text: a[i], aLine: i + 1, bLine: j + 1})
		i++
	}
	for j < n {
		ops = append(ops, diffOp{kind: '+', text: b[j], aLine: i + 1, bLine: j + 1})
		j++
	}
	return ops
}
