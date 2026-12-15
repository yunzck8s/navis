package cluster

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

var operationalSubresources = map[string]bool{
	"pods/log":           true,
	"pods/exec":          true,
	"pods/portforward":   true,
	"deployments/scale":  true,
	"statefulsets/scale": true,
	"replicasets/scale":  true,
}

func isRetainedSubresource(group, name string) bool {
	if !operationalSubresources[name] {
		return false
	}
	if strings.HasPrefix(name, "pods/") {
		return group == ""
	}
	return group == "apps"
}

// InvalidateCapabilities clears the cached RBAC/discovery Capabilities for clusterID.
func (m *Manager) InvalidateCapabilities(clusterID string) {
	m.mu.RLock()
	st, ok := m.clusters[clusterID]
	m.mu.RUnlock()
	if !ok {
		return
	}
	st.capMu.Lock()
	st.capabilities = nil
	st.capMu.Unlock()
}

// GetCapabilities discovers API resources, CRDs, and user RBAC permissions
// (with wildcard short-circuit and optional SkipRulesReview), caching the result.
func (m *Manager) GetCapabilities(ctx context.Context, clusterID string) (types.Capabilities, error) {
	release := m.MarkClusterUsed(clusterID)
	defer release()

	_, cs, dyn, err := m.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return types.Capabilities{}, err
	}

	st := m.getState(clusterID)
	if st == nil {
		return types.Capabilities{}, fmt.Errorf("cluster %q not found", clusterID)
	}
	prefs, _ := m.GetClusterPrefs(clusterID)

	st.capMu.Lock()
	if st.capabilities != nil && st.capabilities.RulesReviewSkipped == prefs.SkipRulesReview {
		cached := *st.capabilities
		st.capMu.Unlock()
		return cached, nil
	}
	st.capMu.Unlock()

	caps, err := discoverCapabilities(ctx, clusterID, cs, dyn, prefs)
	if err != nil {
		return types.Capabilities{}, err
	}

	st.capMu.Lock()
	st.capabilities = &caps
	st.capMu.Unlock()
	return caps, nil
}

func discoverCapabilities(
	ctx context.Context,
	clusterID string,
	cs kubernetes.Interface,
	dyn dynamic.Interface,
	prefs store.K8sCluster,
) (types.Capabilities, error) {
	var serverVersion string
	if sv, err := cs.Discovery().ServerVersion(); err == nil && sv != nil {
		serverVersion = sv.GitVersion
	}

	_, resLists, discErr := cs.Discovery().ServerGroupsAndResources()
	if discErr != nil && !discovery.IsGroupDiscoveryFailedError(discErr) && len(resLists) == 0 {
		return types.Capabilities{}, fmt.Errorf("discover api resources: %w", discErr)
	}

	apiResources := make([]types.APIResourceInfo, 0)
	hasCRDResource := false
	for _, list := range resLists {
		if list == nil {
			continue
		}
		gv, parseErr := schema.ParseGroupVersion(list.GroupVersion)
		if parseErr != nil {
			continue
		}
		for _, r := range list.APIResources {
			// Skip noisy subresources while retaining key operational ones (logs, exec, portforward, scale).
			if strings.Contains(r.Name, "/") && !isRetainedSubresource(gv.Group, r.Name) {
				continue
			}
			if gv.Group == "apiextensions.k8s.io" && r.Name == "customresourcedefinitions" {
				hasCRDResource = true
			}
			apiResources = append(apiResources, types.APIResourceInfo{
				GVR: types.GVR{
					Group:      gv.Group,
					Version:    gv.Version,
					Resource:   r.Name,
					Kind:       r.Kind,
					Namespaced: r.Namespaced,
				},
				Verbs:      append([]string(nil), []string(r.Verbs)...),
				ShortNames: append([]string(nil), r.ShortNames...),
				Categories: append([]string(nil), r.Categories...),
			})
		}
	}

	sort.Slice(apiResources, func(i, j int) bool {
		return apiResources[i].GVR.String() < apiResources[j].GVR.String()
	})

	crds := make([]types.CrdDescriptor, 0)
	if hasCRDResource && dyn != nil {
		crdGVR := schema.GroupVersionResource{
			Group:    "apiextensions.k8s.io",
			Version:  "v1",
			Resource: "customresourcedefinitions",
		}
		if list, err := dyn.Resource(crdGVR).List(ctx, metav1.ListOptions{}); err == nil && list != nil {
			for i := range list.Items {
				if desc, ok := parseCRDDescriptor(&list.Items[i]); ok {
					crds = append(crds, desc)
				}
			}
		}
	}

	allowedActions := make(map[string][]string, len(apiResources))
	if prefs.SkipRulesReview {
		for i := range apiResources {
			verbs := append([]string(nil), apiResources[i].Verbs...)
			apiResources[i].AllowedVerbs = verbs
			allowedActions[apiResources[i].GVR.String()] = verbs
		}
	} else {
		applyRBACRules(ctx, cs, prefs, apiResources, allowedActions)
	}

	return types.Capabilities{
		ClusterID:          clusterID,
		ServerVersion:      serverVersion,
		APIResources:       apiResources,
		CRDs:               crds,
		AllowedActions:     allowedActions,
		RulesReviewSkipped: prefs.SkipRulesReview,
		DiscoveredAt:       time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func applyRBACRules(
	ctx context.Context,
	cs kubernetes.Interface,
	prefs store.K8sCluster,
	apiResources []types.APIResourceInfo,
	allowedActions map[string][]string,
) {
	// 1. Wildcard short-circuit via SelfSubjectAccessReview (*/*/*).
	ssar, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{
		Spec: authv1.SelfSubjectAccessReviewSpec{
			ResourceAttributes: &authv1.ResourceAttributes{
				Verb:     "*",
				Group:    "*",
				Resource: "*",
			},
		},
	}, metav1.CreateOptions{})
	if err == nil && ssar != nil && ssar.Status.Allowed {
		for i := range apiResources {
			verbs := append([]string(nil), apiResources[i].Verbs...)
			apiResources[i].AllowedVerbs = verbs
			allowedActions[apiResources[i].GVR.String()] = verbs
		}
		return
	}

	// 2. SelfSubjectRulesReview across default/accessible namespaces.
	targetNamespaces := collectReviewNamespaces(prefs)
	var allRules []authv1.ResourceRule
	ssrrSucceeded := false
	for _, ns := range targetNamespaces {
		ssrr, rErr := cs.AuthorizationV1().SelfSubjectRulesReviews().Create(ctx, &authv1.SelfSubjectRulesReview{
			Spec: authv1.SelfSubjectRulesReviewSpec{
				Namespace: ns,
			},
		}, metav1.CreateOptions{})
		if rErr != nil || ssrr == nil {
			continue
		}
		ssrrSucceeded = true
		allRules = append(allRules, ssrr.Status.ResourceRules...)
	}

	// Wildcard short-circuit if any returned rule grants */*/*.
	for _, rule := range allRules {
		if slices.Contains(rule.APIGroups, "*") &&
			slices.Contains(rule.Resources, "*") &&
			slices.Contains(rule.Verbs, "*") {
			for i := range apiResources {
				verbs := append([]string(nil), apiResources[i].Verbs...)
				apiResources[i].AllowedVerbs = verbs
				allowedActions[apiResources[i].GVR.String()] = verbs
			}
			return
		}
	}

	if !ssrrSucceeded {
		probeSubresourcesWithSSAR(ctx, cs, targetNamespaces, apiResources, allowedActions)
		return
	}

	// Compute per-resource allowed verbs from rules.
	for i := range apiResources {
		res := &apiResources[i]
		verbSet := make(map[string]bool)
		for _, rule := range allRules {
			if !matchWildcardSlice(rule.APIGroups, res.GVR.Group) {
				continue
			}
			if !matchWildcardSlice(rule.Resources, res.GVR.Resource) {
				continue
			}
			if slices.Contains(rule.Verbs, "*") {
				for _, v := range res.Verbs {
					verbSet[v] = true
				}
				continue
			}
			for _, v := range rule.Verbs {
				if len(res.Verbs) == 0 || slices.Contains(res.Verbs, v) {
					verbSet[v] = true
				}
			}
		}
		allowed := make([]string, 0, len(verbSet))
		for v := range verbSet {
			allowed = append(allowed, v)
		}
		sort.Strings(allowed)
		res.AllowedVerbs = allowed
		allowedActions[res.GVR.String()] = allowed
	}
}

func collectReviewNamespaces(prefs store.K8sCluster) []string {
	seen := make(map[string]bool)
	var out []string
	add := func(ns string) {
		ns = strings.TrimSpace(ns)
		if ns != "" && !seen[ns] {
			seen[ns] = true
			out = append(out, ns)
		}
	}
	add(prefs.DefaultNamespace)
	for _, ns := range prefs.AccessibleNamespaces {
		add(ns)
	}
	add("default")
	return out
}

func probeSubresourcesWithSSAR(
	ctx context.Context,
	cs kubernetes.Interface,
	namespaces []string,
	apiResources []types.APIResourceInfo,
	allowedActions map[string][]string,
) {
	probeNS := "default"
	if len(namespaces) > 0 {
		probeNS = namespaces[0]
	}
	for i := range apiResources {
		res := &apiResources[i]
		if !isRetainedSubresource(res.GVR.Group, res.GVR.Resource) {
			continue
		}
		parent, sub, _ := strings.Cut(res.GVR.Resource, "/")
		verbs := res.Verbs
		if len(verbs) == 0 {
			switch sub {
			case "log":
				verbs = []string{"get"}
			case "exec", "portforward":
				verbs = []string{"create"}
			case "scale":
				verbs = []string{"get", "patch", "update"}
			}
		}
		var allowed []string
		for _, v := range verbs {
			resp, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{
				Spec: authv1.SelfSubjectAccessReviewSpec{
					ResourceAttributes: &authv1.ResourceAttributes{
						Namespace:   probeNS,
						Verb:        v,
						Group:       res.GVR.Group,
						Resource:    parent,
						Subresource: sub,
					},
				},
			}, metav1.CreateOptions{})
			if err == nil && resp != nil && resp.Status.Allowed {
				allowed = append(allowed, v)
			}
		}
		sort.Strings(allowed)
		res.AllowedVerbs = allowed
		allowedActions[res.GVR.String()] = allowed
	}
}

func matchWildcardSlice(patterns []string, target string) bool {
	for _, p := range patterns {
		if p == "*" || p == target {
			return true
		}
		if strings.HasSuffix(p, "/*") && strings.HasPrefix(target, strings.TrimSuffix(p, "*")) {
			return true
		}
		if strings.HasPrefix(p, "*/") && strings.HasSuffix(target, strings.TrimPrefix(p, "*")) {
			return true
		}
	}
	return false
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
			cols = extractPrinterColumns(vMap["additionalPrinterColumns"])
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

func extractPrinterColumns(raw any) []types.PrinterColumn {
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
		if p, ok := m["priority"].(int64); ok {
			v := int32(p)
			prio = &v
		} else if pf, ok := m["priority"].(float64); ok {
			v := int32(pf)
			prio = &v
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

// ListNamespaces returns sorted accessible namespace names for clusterID, falling
// back to configured AccessibleNamespaces/DefaultNamespace if listing is forbidden.
func (m *Manager) ListNamespaces(ctx context.Context, clusterID string) ([]string, error) {
	release := m.MarkClusterUsed(clusterID)
	defer release()

	_, cs, _, err := m.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return nil, err
	}

	prefs, _ := m.GetClusterPrefs(clusterID)
	nsList, err := cs.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		if apierrors.IsForbidden(err) {
			if len(prefs.AccessibleNamespaces) > 0 {
				out := append([]string(nil), prefs.AccessibleNamespaces...)
				sort.Strings(out)
				return out, nil
			}
			if prefs.DefaultNamespace != "" {
				return []string{prefs.DefaultNamespace}, nil
			}
		}
		return nil, err
	}

	out := make([]string, 0, len(nsList.Items))
	for _, item := range nsList.Items {
		out = append(out, item.Name)
	}
	sort.Strings(out)
	return out, nil
}

// GetClusterOverview aggregates node ready ratio, Kubernetes version, kubelet
// version skew, pod/namespace counts, static resource capacity/requests/limits,
// and recent Warning events.
func (m *Manager) GetClusterOverview(ctx context.Context, clusterID string) (types.ClusterOverview, error) {
	release := m.MarkClusterUsed(clusterID)
	defer release()

	_, cs, _, err := m.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return types.ClusterOverview{}, err
	}

	overview := types.ClusterOverview{
		ClusterID:       clusterID,
		NodeRoles:       make(map[string]int),
		KubeletVersions: make([]string, 0),
		MetricsSource:   "none",
		RecentWarnings:  make([]types.CompactItem, 0),
		UpdatedAt:       time.Now().UTC().Format(time.RFC3339),
	}

	if sv, err := cs.Discovery().ServerVersion(); err == nil && sv != nil {
		overview.K8sVersion = sv.GitVersion
	}

	nodes, err := cs.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err == nil && nodes != nil {
		overview.NodesTotal = len(nodes.Items)
		kubeletSet := make(map[string]bool)
		var cpuCap, cpuAlloc, memCap, memAlloc float64
		for i := range nodes.Items {
			n := &nodes.Items[i]
			if isNodeReady(n) {
				overview.NodesReady++
			}
			roles := extractNodeRoles(n.Labels)
			for _, r := range roles {
				overview.NodeRoles[r]++
			}
			if kv := n.Status.NodeInfo.KubeletVersion; kv != "" {
				kubeletSet[kv] = true
			}
			if overview.Distribution == "" {
				overview.Distribution = detectDistribution(overview.K8sVersion, n)
			}
			cpuCap += quantityCores(n.Status.Capacity[corev1.ResourceCPU])
			cpuAlloc += quantityCores(n.Status.Allocatable[corev1.ResourceCPU])
			memCap += quantityBytes(n.Status.Capacity[corev1.ResourceMemory])
			memAlloc += quantityBytes(n.Status.Allocatable[corev1.ResourceMemory])
		}
		for kv := range kubeletSet {
			overview.KubeletVersions = append(overview.KubeletVersions, kv)
		}
		sort.Strings(overview.KubeletVersions)
		overview.VersionSkewDetected = len(overview.KubeletVersions) > 1
		if overview.NodesTotal > 0 {
			overview.CPUCapacityCores = &cpuCap
			overview.CPUAllocatableCores = &cpuAlloc
			overview.MemoryCapacityBytes = &memCap
			overview.MemoryAllocatableBytes = &memAlloc
		}
	}
	if overview.Distribution == "" {
		overview.Distribution = detectDistribution(overview.K8sVersion, nil)
	}

	if namespaces, err := m.ListNamespaces(ctx, clusterID); err == nil {
		overview.NamespaceCount = len(namespaces)
	}

	pods, err := cs.CoreV1().Pods("").List(ctx, metav1.ListOptions{})
	if err == nil && pods != nil {
		overview.PodCount = len(pods.Items)
		var cpuReq, cpuLim, memReq, memLim float64
		for i := range pods.Items {
			p := &pods.Items[i]
			switch p.Status.Phase {
			case corev1.PodRunning:
				overview.PodsRunning++
			case corev1.PodPending:
				overview.PodsPending++
			case corev1.PodFailed:
				overview.PodsFailed++
			}
			if p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed {
				continue
			}
			for _, c := range p.Spec.Containers {
				cpuReq += quantityCores(c.Resources.Requests[corev1.ResourceCPU])
				cpuLim += quantityCores(c.Resources.Limits[corev1.ResourceCPU])
				memReq += quantityBytes(c.Resources.Requests[corev1.ResourceMemory])
				memLim += quantityBytes(c.Resources.Limits[corev1.ResourceMemory])
			}
		}
		overview.CPURequestsCores = &cpuReq
		overview.CPULimitsCores = &cpuLim
		overview.MemoryRequestsBytes = &memReq
		overview.MemoryLimitsBytes = &memLim
	}

	events, err := cs.CoreV1().Events("").List(ctx, metav1.ListOptions{FieldSelector: "type=Warning"})
	if err == nil && events != nil {
		var warnings []corev1.Event
		for i := range events.Items {
			if events.Items[i].Type == corev1.EventTypeWarning || events.Items[i].Type == "" {
				warnings = append(warnings, events.Items[i])
			}
		}
		sort.Slice(warnings, func(i, j int) bool {
			return eventTime(&warnings[i]).After(eventTime(&warnings[j]))
		})
		if len(warnings) > 50 {
			warnings = warnings[:50]
		}
		for i := range warnings {
			overview.RecentWarnings = append(overview.RecentWarnings, compactWarningEvent(&warnings[i]))
		}
	}

	// Keep cached summary NodeCount/K8sVersion/Distribution fresh.
	m.updateClusterRuntimeInfo(clusterID, overview.K8sVersion, overview.Distribution, overview.NodesTotal)

	return overview, nil
}

func isNodeReady(n *corev1.Node) bool {
	for _, cond := range n.Status.Conditions {
		if cond.Type == corev1.NodeReady {
			return cond.Status == corev1.ConditionTrue
		}
	}
	return false
}

func extractNodeRoles(labels map[string]string) []string {
	var roles []string
	for k := range labels {
		if strings.HasPrefix(k, "node-role.kubernetes.io/") {
			role := strings.TrimPrefix(k, "node-role.kubernetes.io/")
			if role != "" {
				roles = append(roles, role)
			}
		}
	}
	if r, ok := labels["kubernetes.io/role"]; ok && r != "" && !slices.Contains(roles, r) {
		roles = append(roles, r)
	}
	if len(roles) == 0 {
		roles = append(roles, "worker")
	}
	sort.Strings(roles)
	return roles
}

func detectDistribution(gitVersion string, node *corev1.Node) string {
	lv := strings.ToLower(gitVersion)
	switch {
	case strings.Contains(lv, "-eks"):
		return "eks"
	case strings.Contains(lv, "-gke"):
		return "gke"
	case strings.Contains(lv, "+k3s"):
		return "k3s"
	case strings.Contains(lv, "+rke"):
		return "rke"
	}
	if node != nil {
		pid := strings.ToLower(node.Spec.ProviderID)
		switch {
		case strings.HasPrefix(pid, "kind://"):
			return "kind"
		case strings.HasPrefix(pid, "aws://"):
			return "eks"
		case strings.HasPrefix(pid, "gce://"):
			return "gke"
		case strings.HasPrefix(pid, "azure://"):
			return "aks"
		}
		if _, ok := node.Labels["minikube.k8s.io/version"]; ok {
			return "minikube"
		}
		if _, ok := node.Labels["node.openshift.io/os_id"]; ok {
			return "openshift"
		}
	}
	if gitVersion != "" {
		return "kubernetes"
	}
	return ""
}

func quantityCores(q resource.Quantity) float64 {
	return float64(q.MilliValue()) / 1000.0
}

func quantityBytes(q resource.Quantity) float64 {
	return float64(q.Value())
}

func eventTime(ev *corev1.Event) time.Time {
	if !ev.LastTimestamp.IsZero() {
		return ev.LastTimestamp.Time
	}
	if !ev.EventTime.IsZero() {
		return ev.EventTime.Time
	}
	return ev.CreationTimestamp.Time
}

func compactWarningEvent(ev *corev1.Event) types.CompactItem {
	ts := eventTime(ev)
	lastTS := ts.UTC().Format(time.RFC3339)
	evType := ev.Type
	if evType == "" {
		evType = corev1.EventTypeWarning
	}
	labels := ev.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	annotations := ev.Annotations
	if annotations == nil {
		annotations = map[string]string{}
	}
	invKind := ev.InvolvedObject.Kind
	invName := ev.InvolvedObject.Name
	return types.CompactItem{
		UID:               string(ev.UID),
		Name:              ev.Name,
		Namespace:         ev.Namespace,
		Kind:              "Event",
		APIVersion:        "v1",
		GVR:               "v1/events",
		ResourceVersion:   ev.ResourceVersion,
		CreationTimestamp: lastTS,
		Labels:            labels,
		Annotations:       annotations,
		Status:            evType,
		Summary: map[string]any{
			"type":           evType,
			"reason":         ev.Reason,
			"message":        ev.Message,
			"count":          ev.Count,
			"involvedObject": strings.Trim(invKind+"/"+invName, "/"),
			"involvedKind":   invKind,
			"involvedName":   invName,
			"objectName":     invName,
			"source":         ev.Source.Component,
			"lastTimestamp":  lastTS,
			"lastSeen":       lastTS,
		},
		Warnings: []string{ev.Message},
	}
}
