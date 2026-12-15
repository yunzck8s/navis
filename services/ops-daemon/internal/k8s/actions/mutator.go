// Package actions implements Kubernetes resource lifecycle mutations (Scale,
// RolloutRestart, Cordon/Uncordon, Drain, Delete/ForceDelete, ForceFinalize)
// and Server-Side Apply Dry-Run diff & apply operations.
package actions

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8stypes "k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	defaultEvictRetryInterval = 1 * time.Second
	defaultDrainTimeout       = 5 * time.Minute
)

// ErrPDBBlocked indicates a Pod eviction was rejected (HTTP 429) by a PodDisruptionBudget.
var ErrPDBBlocked = errors.New("eviction blocked by PodDisruptionBudget")

// Mutator executes Kubernetes resource lifecycle actions against ClusterClientProvider.
type Mutator struct {
	clients            types.ClusterClientProvider
	evictRetryInterval time.Duration
	drainTimeout       time.Duration
}

// NewMutator creates a Mutator backed by the given ClusterClientProvider.
func NewMutator(clients types.ClusterClientProvider) *Mutator {
	return &Mutator{
		clients:            clients,
		evictRetryInterval: defaultEvictRetryInterval,
		drainTimeout:       defaultDrainTimeout,
	}
}

// Execute dispatches a unified ActionRequest to the corresponding lifecycle operation.
func (m *Mutator) Execute(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	switch req.Action {
	case "scale":
		return m.Scale(ctx, req)
	case "restart":
		return m.RolloutRestart(ctx, req)
	case "cordon":
		return m.Cordon(ctx, req)
	case "uncordon":
		return m.Uncordon(ctx, req)
	case "drain":
		return m.Drain(ctx, req)
	case "delete":
		return m.Delete(ctx, req)
	case "force_delete":
		return m.ForceDelete(ctx, req)
	case "force_finalize":
		return m.ForceFinalize(ctx, req)
	case "evict":
		return m.EvictPod(ctx, req)
	case "cronjob_trigger":
		return m.TriggerCronJob(ctx, req)
	case "cronjob_suspend":
		return m.setCronJobSuspended(ctx, req, true)
	case "cronjob_resume":
		return m.setCronJobSuspended(ctx, req, false)
	case "rollout_pause":
		return m.setDeploymentPaused(ctx, req, true)
	case "rollout_resume":
		return m.setDeploymentPaused(ctx, req, false)
	case "rollout_undo":
		return m.RolloutUndo(ctx, req)
	default:
		return types.ActionResult{}, fmt.Errorf("unsupported action %q", req.Action)
	}
}

// Scale updates a workload's replica count via its /scale subresource.
func (m *Mutator) Scale(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	if req.Replicas == nil {
		return types.ActionResult{}, errors.New("replicas is required for scale")
	}
	if *req.Replicas < 0 {
		return types.ActionResult{}, errors.New("replicas must be non-negative")
	}

	gvr, dynClient, _, release, err := m.prepareDynamic(ctx, req)
	if err != nil {
		return types.ActionResult{}, err
	}
	defer release()

	res := dynResource(dynClient, gvr, req.Namespace)
	scaleObj, err := res.Get(ctx, req.Name, metav1.GetOptions{}, "scale")
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get scale subresource for %s/%s: %w", gvr.String(), req.Name, err)
	}

	specMap, _ := scaleObj.Object["spec"].(map[string]any)
	if specMap == nil {
		specMap = make(map[string]any)
		scaleObj.Object["spec"] = specMap
	}
	specMap["replicas"] = int64(*req.Replicas)

	if _, err := res.Update(ctx, scaleObj, metav1.UpdateOptions{}, "scale"); err != nil {
		return types.ActionResult{}, fmt.Errorf("update scale subresource for %s/%s: %w", gvr.String(), req.Name, err)
	}

	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Scaled %s to %d replicas", req.Name, *req.Replicas),
	}, nil
}

// RolloutRestart patches spec.template.metadata.annotations["kubectl.kubernetes.io/restartedAt"]
// to trigger a rolling restart on Deployments, StatefulSets, or DaemonSets.
func (m *Mutator) RolloutRestart(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	gvr, dynClient, _, release, err := m.prepareDynamic(ctx, req)
	if err != nil {
		return types.ActionResult{}, err
	}
	defer release()

	patchPayload := map[string]any{
		"spec": map[string]any{
			"template": map[string]any{
				"metadata": map[string]any{
					"annotations": map[string]string{
						"kubectl.kubernetes.io/restartedAt": time.Now().UTC().Format(time.RFC3339),
					},
				},
			},
		},
	}
	data, err := json.Marshal(patchPayload)
	if err != nil {
		return types.ActionResult{}, err
	}

	res := dynResource(dynClient, gvr, req.Namespace)
	if _, err := res.Patch(ctx, req.Name, k8stypes.MergePatchType, data, metav1.PatchOptions{}); err != nil {
		return types.ActionResult{}, fmt.Errorf("rollout restart %s: %w", req.Name, err)
	}

	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Restarted %s", req.Name),
	}, nil
}

// Cordon marks a Node unschedulable (spec.unschedulable = true).
func (m *Mutator) Cordon(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	return m.setNodeSchedulable(ctx, req, true)
}

// Uncordon marks a Node schedulable (spec.unschedulable = false).
func (m *Mutator) Uncordon(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	return m.setNodeSchedulable(ctx, req, false)
}

func (m *Mutator) setNodeSchedulable(ctx context.Context, req types.ActionRequest, unschedulable bool) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId and name are required")
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	patchBytes, err := json.Marshal(map[string]any{
		"spec": map[string]any{
			"unschedulable": unschedulable,
		},
	})
	if err != nil {
		return types.ActionResult{}, err
	}

	if _, err := clientset.CoreV1().Nodes().Patch(ctx, req.Name, k8stypes.MergePatchType, patchBytes, metav1.PatchOptions{}); err != nil {
		verb := "cordon"
		if !unschedulable {
			verb = "uncordon"
		}
		return types.ActionResult{}, fmt.Errorf("%s node %s: %w", verb, req.Name, err)
	}

	msg := fmt.Sprintf("Node %s cordoned", req.Name)
	if !unschedulable {
		msg = fmt.Sprintf("Node %s uncordoned", req.Name)
	}
	return types.ActionResult{OK: true, Message: msg}, nil
}

// Drain cordons a Node and evicts its pods using policy/v1 Eviction while
// respecting PodDisruptionBudgets, grace period, and context cancellation.
func (m *Mutator) Drain(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId and name are required")
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	// Step 1: Pre-flight pod inspection BEFORE cordoning so rejected drains do not leave the node unschedulable.
	podList, err := clientset.CoreV1().Pods(metav1.NamespaceAll).List(ctx, metav1.ListOptions{
		FieldSelector: "spec.nodeName=" + req.Name,
	})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("list pods on node %s: %w", req.Name, err)
	}

	var evictable []corev1.Pod
	var warnings []string
	var blockers []string

	for _, pod := range podList.Items {
		if isMirrorPod(&pod) {
			warnings = append(warnings, fmt.Sprintf("skipped mirror pod %s/%s", pod.Namespace, pod.Name))
			continue
		}
		if pod.Status.Phase == corev1.PodSucceeded || pod.Status.Phase == corev1.PodFailed {
			continue
		}
		if isDaemonSetPod(&pod) {
			if req.IgnoreDaemonSets || req.Force {
				warnings = append(warnings, fmt.Sprintf("skipped DaemonSet pod %s/%s", pod.Namespace, pod.Name))
				continue
			}
			blockers = append(blockers, fmt.Sprintf("DaemonSet pod %s/%s (set ignoreDaemonSets=true to skip)", pod.Namespace, pod.Name))
			continue
		}
		if hasEmptyDirVolume(&pod) && !req.DeleteEmptyDirData && !req.Force {
			blockers = append(blockers, fmt.Sprintf("pod %s/%s uses emptyDir (set deleteEmptyDirData=true to evict)", pod.Namespace, pod.Name))
			continue
		}
		evictable = append(evictable, pod)
	}

	if len(blockers) > 0 {
		evictedZero := 0
		return types.ActionResult{
			OK:          false,
			EvictedPods: &evictedZero,
			Warnings:    warnings,
		}, fmt.Errorf("cannot drain node %s: %s", req.Name, strings.Join(blockers, "; "))
	}

	// Step 2: Cordon node now that pre-flight checks passed so scheduler places no new pods onto it.
	cordonPatch := []byte(`{"spec":{"unschedulable":true}}`)
	if _, err := clientset.CoreV1().Nodes().Patch(ctx, req.Name, k8stypes.MergePatchType, cordonPatch, metav1.PatchOptions{}); err != nil {
		evictedZero := 0
		return types.ActionResult{
			OK:          false,
			EvictedPods: &evictedZero,
			Warnings:    warnings,
		}, fmt.Errorf("cordon node %s before drain: %w", req.Name, err)
	}

	drainCtx := ctx
	var drainCancel context.CancelFunc
	if _, hasDeadline := ctx.Deadline(); !hasDeadline && m.drainTimeout > 0 {
		drainCtx, drainCancel = context.WithTimeout(ctx, m.drainTimeout)
		defer drainCancel()
	}

	evicted := 0
	for _, pod := range evictable {
		if err := m.evictPodWithPDBRetry(drainCtx, clientset, &pod, req.GracePeriodSeconds); err != nil {
			return types.ActionResult{
				OK:          false,
				EvictedPods: &evicted,
				Warnings:    warnings,
			}, fmt.Errorf("evict pod %s/%s: %w", pod.Namespace, pod.Name, err)
		}
		evicted++
	}

	return types.ActionResult{
		OK:          true,
		Message:     fmt.Sprintf("Drained node %s (%d pods evicted)", req.Name, evicted),
		EvictedPods: &evicted,
		Warnings:    warnings,
	}, nil
}

func (m *Mutator) evictPodWithPDBRetry(
	ctx context.Context,
	clientset kubernetes.Interface,
	pod *corev1.Pod,
	gracePeriodSeconds *int64,
) error {
	var delOpts *metav1.DeleteOptions
	if gracePeriodSeconds != nil {
		gp := *gracePeriodSeconds
		delOpts = &metav1.DeleteOptions{GracePeriodSeconds: &gp}
	}
	eviction := &policyv1.Eviction{
		ObjectMeta: metav1.ObjectMeta{
			Name:      pod.Name,
			Namespace: pod.Namespace,
		},
		DeleteOptions: delOpts,
	}

	interval := m.evictRetryInterval
	if interval <= 0 {
		interval = defaultEvictRetryInterval
	}

	for {
		err := clientset.PolicyV1().Evictions(pod.Namespace).Evict(ctx, eviction)
		if err == nil || apierrors.IsNotFound(err) {
			return nil
		}
		if !apierrors.IsTooManyRequests(err) {
			return err
		}

		// 429 TooManyRequests indicates a PodDisruptionBudget is currently blocking eviction.
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

// Delete deletes a Kubernetes resource with optional gracePeriodSeconds.
func (m *Mutator) Delete(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	gvr, dynClient, _, release, err := m.prepareDynamic(ctx, req)
	if err != nil {
		return types.ActionResult{}, err
	}
	defer release()

	opts := metav1.DeleteOptions{}
	if req.GracePeriodSeconds != nil {
		gp := *req.GracePeriodSeconds
		opts.GracePeriodSeconds = &gp
	}
	res := dynResource(dynClient, gvr, req.Namespace)
	if err := res.Delete(ctx, req.Name, opts); err != nil {
		return types.ActionResult{}, fmt.Errorf("delete %s %s: %w", gvr.String(), req.Name, err)
	}
	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Deleted %s", req.Name),
	}, nil
}

// ForceDelete immediately deletes a resource with gracePeriodSeconds=0.
func (m *Mutator) ForceDelete(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	gvr, dynClient, _, release, err := m.prepareDynamic(ctx, req)
	if err != nil {
		return types.ActionResult{}, err
	}
	defer release()

	zero := int64(0)
	prop := metav1.DeletePropagationBackground
	opts := metav1.DeleteOptions{
		GracePeriodSeconds: &zero,
		PropagationPolicy:  &prop,
	}
	res := dynResource(dynClient, gvr, req.Namespace)
	if err := res.Delete(ctx, req.Name, opts); err != nil {
		return types.ActionResult{}, fmt.Errorf("force delete %s %s: %w", gvr.String(), req.Name, err)
	}
	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Force deleted %s", req.Name),
	}, nil
}

// ForceFinalize clears metadata.finalizers on a terminating/stuck resource.
func (m *Mutator) ForceFinalize(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	gvr, dynClient, _, release, err := m.prepareDynamic(ctx, req)
	if err != nil {
		return types.ActionResult{}, err
	}
	defer release()

	patchBytes := []byte(`{"metadata":{"finalizers":null}}`)
	res := dynResource(dynClient, gvr, req.Namespace)
	if _, err := res.Patch(ctx, req.Name, k8stypes.MergePatchType, patchBytes, metav1.PatchOptions{}); err != nil {
		return types.ActionResult{}, fmt.Errorf("force finalize %s %s: %w", gvr.String(), req.Name, err)
	}
	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Cleared finalizers on %s", req.Name),
	}, nil
}

func (m *Mutator) prepareDynamic(ctx context.Context, req types.ActionRequest) (types.GVR, dynamic.Interface, kubernetes.Interface, func(), error) {
	if m.clients == nil {
		return types.GVR{}, nil, nil, nil, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || req.GVR == "" || req.Name == "" {
		return types.GVR{}, nil, nil, nil, errors.New("clusterId, gvr, and name are required")
	}
	gvr, err := types.ParseGVR(req.GVR)
	if err != nil {
		return types.GVR{}, nil, nil, nil, err
	}
	release := m.clients.MarkClusterUsed(req.ClusterID)
	_, clientset, dynClient, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		release()
		return types.GVR{}, nil, nil, nil, fmt.Errorf("get cluster client: %w", err)
	}
	if dynClient == nil {
		release()
		return types.GVR{}, nil, nil, nil, errors.New("dynamic client unavailable")
	}
	return gvr, dynClient, clientset, release, nil
}

func dynResource(dyn dynamic.Interface, gvr types.GVR, namespace string) dynamic.ResourceInterface {
	ri := dyn.Resource(gvr.GroupVersionResource())
	if strings.TrimSpace(namespace) != "" {
		return ri.Namespace(strings.TrimSpace(namespace))
	}
	return ri
}

func isMirrorPod(pod *corev1.Pod) bool {
	if pod.Annotations == nil {
		return false
	}
	_, ok := pod.Annotations[corev1.MirrorPodAnnotationKey]
	return ok
}

func isDaemonSetPod(pod *corev1.Pod) bool {
	for _, ref := range pod.OwnerReferences {
		if ref.Controller != nil && *ref.Controller && ref.Kind == "DaemonSet" {
			return true
		}
	}
	return false
}

func hasEmptyDirVolume(pod *corev1.Pod) bool {
	for _, v := range pod.Spec.Volumes {
		if v.EmptyDir != nil {
			return true
		}
	}
	return false
}

// EvictPod creates a policy/v1 Eviction for a Pod respecting PodDisruptionBudgets.
func (m *Mutator) EvictPod(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.Namespace) == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId, namespace, and name are required for evict")
	}
	if req.GVR != "" {
		gvr, err := types.ParseGVR(req.GVR)
		if err != nil {
			return types.ActionResult{}, err
		}
		if gvr.String() != "v1/pods" {
			return types.ActionResult{}, fmt.Errorf("evict is only supported for v1/pods, got %q", gvr.String())
		}
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	var delOpts *metav1.DeleteOptions
	if req.GracePeriodSeconds != nil {
		gp := *req.GracePeriodSeconds
		delOpts = &metav1.DeleteOptions{GracePeriodSeconds: &gp}
	}
	eviction := &policyv1.Eviction{
		ObjectMeta: metav1.ObjectMeta{
			Name:      req.Name,
			Namespace: req.Namespace,
		},
		DeleteOptions: delOpts,
	}
	if err := clientset.PolicyV1().Evictions(req.Namespace).Evict(ctx, eviction); err != nil {
		if apierrors.IsTooManyRequests(err) {
			return types.ActionResult{}, fmt.Errorf("%w: pod %s/%s (429 TooManyRequests): %w", ErrPDBBlocked, req.Namespace, req.Name, err)
		}
		return types.ActionResult{}, fmt.Errorf("evict pod %s/%s: %w", req.Namespace, req.Name, err)
	}

	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Evicted pod %s/%s", req.Namespace, req.Name),
	}, nil
}

// TriggerCronJob fetches a batch/v1 CronJob and creates a one-off manual Job from its jobTemplate.
func (m *Mutator) TriggerCronJob(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.Namespace) == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId, namespace, and name are required for cronjob_trigger")
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	cj, err := clientset.BatchV1().CronJobs(req.Namespace).Get(ctx, req.Name, metav1.GetOptions{})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cronjob %s/%s: %w", req.Namespace, req.Name, err)
	}

	var rnd [4]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return types.ActionResult{}, fmt.Errorf("generate manual job suffix: %w", err)
	}
	suffix := "-manual-" + hex.EncodeToString(rnd[:])
	maxPrefix := 63 - len(suffix)
	prefix := cj.Name
	if len(prefix) > maxPrefix {
		prefix = prefix[:maxPrefix]
	}
	prefix = strings.TrimRight(prefix, "-.")
	if prefix == "" {
		prefix = "cronjob"
	}
	jobName := prefix + suffix

	annotations := make(map[string]string, len(cj.Spec.JobTemplate.Annotations)+1)
	for k, v := range cj.Spec.JobTemplate.Annotations {
		annotations[k] = v
	}
	annotations["cronjob.kubernetes.io/instantiate"] = "manual"

	var labels map[string]string
	if len(cj.Spec.JobTemplate.Labels) > 0 {
		labels = make(map[string]string, len(cj.Spec.JobTemplate.Labels))
		for k, v := range cj.Spec.JobTemplate.Labels {
			labels[k] = v
		}
	}

	isCtrl := true
	blockDel := true
	job := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{
			Name:        jobName,
			Namespace:   req.Namespace,
			Labels:      labels,
			Annotations: annotations,
			OwnerReferences: []metav1.OwnerReference{{
				APIVersion:         "batch/v1",
				Kind:               "CronJob",
				Name:               cj.Name,
				UID:                cj.UID,
				Controller:         &isCtrl,
				BlockOwnerDeletion: &blockDel,
			}},
		},
		Spec: *cj.Spec.JobTemplate.Spec.DeepCopy(),
	}

	created, err := clientset.BatchV1().Jobs(req.Namespace).Create(ctx, job, metav1.CreateOptions{})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("create manual job for cronjob %s/%s: %w", req.Namespace, req.Name, err)
	}

	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Triggered Job %s from CronJob %s", created.Name, cj.Name),
	}, nil
}

func (m *Mutator) setCronJobSuspended(ctx context.Context, req types.ActionRequest, suspend bool) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.Namespace) == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId, namespace, and name are required")
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	patchBytes, err := json.Marshal(map[string]any{
		"spec": map[string]any{
			"suspend": suspend,
		},
	})
	if err != nil {
		return types.ActionResult{}, err
	}

	if _, err := clientset.BatchV1().CronJobs(req.Namespace).Patch(ctx, req.Name, k8stypes.MergePatchType, patchBytes, metav1.PatchOptions{}); err != nil {
		verb := "suspend"
		if !suspend {
			verb = "resume"
		}
		return types.ActionResult{}, fmt.Errorf("%s cronjob %s/%s: %w", verb, req.Namespace, req.Name, err)
	}

	msg := fmt.Sprintf("Suspended CronJob %s", req.Name)
	if !suspend {
		msg = fmt.Sprintf("Resumed CronJob %s", req.Name)
	}
	return types.ActionResult{OK: true, Message: msg}, nil
}

func (m *Mutator) setDeploymentPaused(ctx context.Context, req types.ActionRequest, paused bool) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || strings.TrimSpace(req.Namespace) == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId, namespace, and name are required")
	}
	if req.GVR != "" {
		gvr, err := types.ParseGVR(req.GVR)
		if err != nil {
			return types.ActionResult{}, err
		}
		if gvr.String() != "apps/v1/deployments" {
			return types.ActionResult{}, fmt.Errorf("rollout pause/resume is only supported for apps/v1/deployments, got %q", gvr.String())
		}
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	patchBytes, err := json.Marshal(map[string]any{
		"spec": map[string]any{
			"paused": paused,
		},
	})
	if err != nil {
		return types.ActionResult{}, err
	}

	if _, err := clientset.AppsV1().Deployments(req.Namespace).Patch(ctx, req.Name, k8stypes.MergePatchType, patchBytes, metav1.PatchOptions{}); err != nil {
		verb := "pause"
		if !paused {
			verb = "resume"
		}
		return types.ActionResult{}, fmt.Errorf("%s rollout for deployment %s/%s: %w", verb, req.Namespace, req.Name, err)
	}

	msg := fmt.Sprintf("Paused rollout for Deployment %s", req.Name)
	if !paused {
		msg = fmt.Sprintf("Resumed rollout for Deployment %s", req.Name)
	}
	return types.ActionResult{OK: true, Message: msg}, nil
}

// RolloutUndo rolls back a Deployment, StatefulSet, or DaemonSet to req.Revision (or the previous revision if <= 0).
func (m *Mutator) RolloutUndo(ctx context.Context, req types.ActionRequest) (types.ActionResult, error) {
	if m.clients == nil {
		return types.ActionResult{}, errors.New("cluster client provider is nil")
	}
	if req.ClusterID == "" || req.GVR == "" || strings.TrimSpace(req.Namespace) == "" || req.Name == "" {
		return types.ActionResult{}, errors.New("clusterId, gvr, namespace, and name are required for rollout_undo")
	}
	gvr, err := types.ParseGVR(req.GVR)
	if err != nil {
		return types.ActionResult{}, err
	}

	release := m.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get cluster client: %w", err)
	}

	switch gvr.String() {
	case "apps/v1/deployments":
		return m.undoDeployment(ctx, clientset, req.Namespace, req.Name, req.Revision)
	case "apps/v1/statefulsets":
		return m.undoControllerRevisionWorkload(ctx, clientset, "StatefulSet", req.Namespace, req.Name, req.Revision)
	case "apps/v1/daemonsets":
		return m.undoControllerRevisionWorkload(ctx, clientset, "DaemonSet", req.Namespace, req.Name, req.Revision)
	default:
		return types.ActionResult{}, fmt.Errorf("rollout_undo is not supported for %s", gvr.String())
	}
}

func (m *Mutator) undoDeployment(
	ctx context.Context,
	clientset kubernetes.Interface,
	namespace, name string,
	targetRevision int64,
) (types.ActionResult, error) {
	dep, err := clientset.AppsV1().Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("get deployment %s/%s: %w", namespace, name, err)
	}
	rsList, err := clientset.AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("list replicasets in %s: %w", namespace, err)
	}

	type revRS struct {
		rev int64
		rs  appsv1.ReplicaSet
	}
	var owned []revRS
	for _, rs := range rsList.Items {
		if !isOwnedBy(rs.OwnerReferences, "Deployment", dep.Name, dep.UID) {
			continue
		}
		rev, ok := parseRevisionAnnotation(rs.Annotations, "deployment.kubernetes.io/revision")
		if !ok || rev <= 0 {
			continue
		}
		owned = append(owned, revRS{rev: rev, rs: rs})
	}
	if len(owned) == 0 {
		return types.ActionResult{}, fmt.Errorf("no rollout revisions found for deployment %s/%s", namespace, name)
	}
	sort.Slice(owned, func(i, j int) bool { return owned[i].rev < owned[j].rev })

	currentRev, hasCurrent := parseRevisionAnnotation(dep.Annotations, "deployment.kubernetes.io/revision")
	if !hasCurrent {
		currentRev = owned[len(owned)-1].rev
	}

	var chosen *revRS
	if targetRevision > 0 {
		for i := range owned {
			if owned[i].rev == targetRevision {
				chosen = &owned[i]
				break
			}
		}
		if chosen == nil {
			return types.ActionResult{}, fmt.Errorf("revision %d not found for deployment %s/%s", targetRevision, namespace, name)
		}
	} else {
		for i := len(owned) - 1; i >= 0; i-- {
			if owned[i].rev < currentRev {
				chosen = &owned[i]
				break
			}
		}
		if chosen == nil && len(owned) >= 2 {
			chosen = &owned[len(owned)-2]
		}
		if chosen == nil {
			return types.ActionResult{}, fmt.Errorf("no previous revision available to rollback for deployment %s/%s", namespace, name)
		}
	}

	tpl := chosen.rs.Spec.Template.DeepCopy()
	if tpl.Labels != nil {
		delete(tpl.Labels, "pod-template-hash")
	}
	patchOps := []map[string]any{{
		"op":    "replace",
		"path":  "/spec/template",
		"value": tpl,
	}}
	patchBytes, err := json.Marshal(patchOps)
	if err != nil {
		return types.ActionResult{}, err
	}
	if _, err := clientset.AppsV1().Deployments(namespace).Patch(ctx, name, k8stypes.JSONPatchType, patchBytes, metav1.PatchOptions{}); err != nil {
		return types.ActionResult{}, fmt.Errorf("rollback deployment %s/%s to revision %d: %w", namespace, name, chosen.rev, err)
	}
	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Rolled back Deployment %s to revision %d", name, chosen.rev),
	}, nil
}

func (m *Mutator) undoControllerRevisionWorkload(
	ctx context.Context,
	clientset kubernetes.Interface,
	kind, namespace, name string,
	targetRevision int64,
) (types.ActionResult, error) {
	var ownerUID k8stypes.UID
	var currentRevName string
	switch kind {
	case "StatefulSet":
		sts, err := clientset.AppsV1().StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return types.ActionResult{}, fmt.Errorf("get statefulset %s/%s: %w", namespace, name, err)
		}
		ownerUID = sts.UID
		currentRevName = sts.Status.UpdateRevision
		if currentRevName == "" {
			currentRevName = sts.Status.CurrentRevision
		}
	case "DaemonSet":
		ds, err := clientset.AppsV1().DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return types.ActionResult{}, fmt.Errorf("get daemonset %s/%s: %w", namespace, name, err)
		}
		ownerUID = ds.UID
	default:
		return types.ActionResult{}, fmt.Errorf("unsupported workload kind %q", kind)
	}

	crList, err := clientset.AppsV1().ControllerRevisions(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("list controllerrevisions in %s: %w", namespace, err)
	}

	var owned []appsv1.ControllerRevision
	for _, cr := range crList.Items {
		if isOwnedBy(cr.OwnerReferences, kind, name, ownerUID) {
			owned = append(owned, cr)
		}
	}
	if len(owned) == 0 {
		return types.ActionResult{}, fmt.Errorf("no rollout revisions found for %s %s/%s", kind, namespace, name)
	}
	sort.Slice(owned, func(i, j int) bool { return owned[i].Revision < owned[j].Revision })

	currentRev := owned[len(owned)-1].Revision
	if currentRevName != "" {
		for _, cr := range owned {
			if cr.Name == currentRevName {
				currentRev = cr.Revision
				break
			}
		}
	}

	var chosen *appsv1.ControllerRevision
	if targetRevision > 0 {
		for i := range owned {
			if owned[i].Revision == targetRevision {
				chosen = &owned[i]
				break
			}
		}
		if chosen == nil {
			return types.ActionResult{}, fmt.Errorf("revision %d not found for %s %s/%s", targetRevision, kind, namespace, name)
		}
	} else {
		for i := len(owned) - 1; i >= 0; i-- {
			if owned[i].Revision < currentRev {
				chosen = &owned[i]
				break
			}
		}
		if chosen == nil && len(owned) >= 2 {
			chosen = &owned[len(owned)-2]
		}
		if chosen == nil {
			return types.ActionResult{}, fmt.Errorf("no previous revision available to rollback for %s %s/%s", kind, namespace, name)
		}
	}

	tplMap, err := extractTemplateFromControllerRevision(chosen)
	if err != nil {
		return types.ActionResult{}, fmt.Errorf("extract template from revision %d: %w", chosen.Revision, err)
	}
	patchOps := []map[string]any{{
		"op":    "replace",
		"path":  "/spec/template",
		"value": tplMap,
	}}
	patchBytes, err := json.Marshal(patchOps)
	if err != nil {
		return types.ActionResult{}, err
	}

	if kind == "StatefulSet" {
		if _, err := clientset.AppsV1().StatefulSets(namespace).Patch(ctx, name, k8stypes.JSONPatchType, patchBytes, metav1.PatchOptions{}); err != nil {
			return types.ActionResult{}, fmt.Errorf("rollback statefulset %s/%s to revision %d: %w", namespace, name, chosen.Revision, err)
		}
	} else {
		if _, err := clientset.AppsV1().DaemonSets(namespace).Patch(ctx, name, k8stypes.JSONPatchType, patchBytes, metav1.PatchOptions{}); err != nil {
			return types.ActionResult{}, fmt.Errorf("rollback daemonset %s/%s to revision %d: %w", namespace, name, chosen.Revision, err)
		}
	}

	return types.ActionResult{
		OK:      true,
		Message: fmt.Sprintf("Rolled back %s %s to revision %d", kind, name, chosen.Revision),
	}, nil
}

// GetRolloutHistory returns the rollout revision history for a Deployment, StatefulSet, or DaemonSet.
func (m *Mutator) GetRolloutHistory(
	ctx context.Context,
	clusterID string,
	gvr types.GVR,
	namespace string,
	name string,
) ([]types.RolloutRevision, error) {
	if m.clients == nil {
		return nil, errors.New("cluster client provider is nil")
	}
	if clusterID == "" || strings.TrimSpace(namespace) == "" || name == "" {
		return nil, errors.New("clusterId, namespace, and name are required")
	}

	release := m.clients.MarkClusterUsed(clusterID)
	defer release()

	_, clientset, _, err := m.clients.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return nil, fmt.Errorf("get cluster client: %w", err)
	}

	switch gvr.String() {
	case "apps/v1/deployments":
		dep, err := clientset.AppsV1().Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, fmt.Errorf("get deployment %s/%s: %w", namespace, name, err)
		}
		rsList, err := clientset.AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, fmt.Errorf("list replicasets in %s: %w", namespace, err)
		}

		currentRev, hasCurrent := parseRevisionAnnotation(dep.Annotations, "deployment.kubernetes.io/revision")
		type revEntry struct {
			item types.RolloutRevision
		}
		var entries []revEntry
		var maxRev int64
		for _, rs := range rsList.Items {
			if !isOwnedBy(rs.OwnerReferences, "Deployment", dep.Name, dep.UID) {
				continue
			}
			rev, ok := parseRevisionAnnotation(rs.Annotations, "deployment.kubernetes.io/revision")
			if !ok || rev <= 0 {
				continue
			}
			if rev > maxRev {
				maxRev = rev
			}
			images := make([]string, 0, len(rs.Spec.Template.Spec.Containers))
			for _, c := range rs.Spec.Template.Spec.Containers {
				if c.Image != "" {
					images = append(images, c.Image)
				}
			}
			var desired int32
			if rs.Spec.Replicas != nil {
				desired = *rs.Spec.Replicas
			} else {
				desired = rs.Status.Replicas
			}
			entries = append(entries, revEntry{
				item: types.RolloutRevision{
					Revision:      rev,
					CreatedAt:     rs.CreationTimestamp.Time.UTC().Format(time.RFC3339),
					ChangeCause:   rs.Annotations["kubernetes.io/change-cause"],
					Images:        images,
					Replicas:      desired,
					ReadyReplicas: rs.Status.ReadyReplicas,
				},
			})
		}
		if !hasCurrent {
			currentRev = maxRev
		}
		out := make([]types.RolloutRevision, 0, len(entries))
		for i := range entries {
			entries[i].item.Current = entries[i].item.Revision == currentRev
			out = append(out, entries[i].item)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].Revision > out[j].Revision })
		return out, nil

	case "apps/v1/statefulsets", "apps/v1/daemonsets":
		kind := "StatefulSet"
		var ownerUID k8stypes.UID
		var currentRevName string
		var statusReplicas, statusReady int32

		if gvr.String() == "apps/v1/statefulsets" {
			sts, err := clientset.AppsV1().StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return nil, fmt.Errorf("get statefulset %s/%s: %w", namespace, name, err)
			}
			ownerUID = sts.UID
			currentRevName = sts.Status.UpdateRevision
			if currentRevName == "" {
				currentRevName = sts.Status.CurrentRevision
			}
			statusReplicas = sts.Status.Replicas
			statusReady = sts.Status.ReadyReplicas
		} else {
			kind = "DaemonSet"
			ds, err := clientset.AppsV1().DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return nil, fmt.Errorf("get daemonset %s/%s: %w", namespace, name, err)
			}
			ownerUID = ds.UID
			statusReplicas = ds.Status.DesiredNumberScheduled
			statusReady = ds.Status.NumberReady
		}

		crList, err := clientset.AppsV1().ControllerRevisions(namespace).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, fmt.Errorf("list controllerrevisions in %s: %w", namespace, err)
		}
		var owned []appsv1.ControllerRevision
		var maxRev int64
		for _, cr := range crList.Items {
			if !isOwnedBy(cr.OwnerReferences, kind, name, ownerUID) {
				continue
			}
			owned = append(owned, cr)
			if cr.Revision > maxRev {
				maxRev = cr.Revision
			}
		}

		currentRev := maxRev
		if currentRevName != "" {
			for _, cr := range owned {
				if cr.Name == currentRevName {
					currentRev = cr.Revision
					break
				}
			}
		}

		out := make([]types.RolloutRevision, 0, len(owned))
		for i := range owned {
			cr := &owned[i]
			images := extractImagesFromControllerRevision(cr)
			isCur := cr.Revision == currentRev
			rev := types.RolloutRevision{
				Revision:    cr.Revision,
				CreatedAt:   cr.CreationTimestamp.Time.UTC().Format(time.RFC3339),
				ChangeCause: cr.Annotations["kubernetes.io/change-cause"],
				Images:      images,
				Current:     isCur,
			}
			if isCur {
				rev.Replicas = statusReplicas
				rev.ReadyReplicas = statusReady
			}
			out = append(out, rev)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].Revision > out[j].Revision })
		return out, nil

	default:
		return nil, fmt.Errorf("rollout history is not supported for %s", gvr.String())
	}
}

func isOwnedBy(refs []metav1.OwnerReference, kind, name string, uid k8stypes.UID) bool {
	for _, ref := range refs {
		if ref.Kind == kind && ref.Name == name {
			if uid == "" || ref.UID == "" || ref.UID == uid {
				return true
			}
		}
	}
	return false
}

func parseRevisionAnnotation(annotations map[string]string, key string) (int64, bool) {
	if annotations == nil {
		return 0, false
	}
	raw, ok := annotations[key]
	if !ok || strings.TrimSpace(raw) == "" {
		return 0, false
	}
	v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil {
		return 0, false
	}
	return v, true
}

func decodeControllerRevisionData(cr *appsv1.ControllerRevision) (map[string]any, error) {
	if cr == nil {
		return nil, errors.New("controllerrevision is nil")
	}
	raw := cr.Data.Raw
	if len(raw) == 0 && cr.Data.Object != nil {
		b, err := json.Marshal(cr.Data.Object)
		if err != nil {
			return nil, err
		}
		raw = b
	}
	if len(raw) == 0 {
		return nil, errors.New("controllerrevision data is empty")
	}
	var dataMap map[string]any
	if err := json.Unmarshal(raw, &dataMap); err != nil {
		return nil, err
	}
	return dataMap, nil
}

func extractTemplateFromControllerRevision(cr *appsv1.ControllerRevision) (map[string]any, error) {
	dataMap, err := decodeControllerRevisionData(cr)
	if err != nil {
		return nil, err
	}
	specMap, _ := dataMap["spec"].(map[string]any)
	if specMap == nil {
		return nil, errors.New("controllerrevision missing spec")
	}
	tplMap, _ := specMap["template"].(map[string]any)
	if tplMap == nil {
		return nil, errors.New("controllerrevision missing spec.template")
	}
	delete(tplMap, "$patch")
	return tplMap, nil
}

func extractImagesFromControllerRevision(cr *appsv1.ControllerRevision) []string {
	images := []string{}
	tplMap, err := extractTemplateFromControllerRevision(cr)
	if err != nil {
		return images
	}
	tplSpec, _ := tplMap["spec"].(map[string]any)
	if tplSpec == nil {
		return images
	}
	containers, _ := tplSpec["containers"].([]any)
	for _, raw := range containers {
		if m, ok := raw.(map[string]any); ok {
			if img, _ := m["image"].(string); img != "" {
				images = append(images, img)
			}
		}
	}
	return images
}
