import type {
  K8sActionKind,
  K8sCapabilities,
  K8sCompactItem,
} from "@navis/ipc-contract";
import {
  AlertTriangle,
  Cable,
  FileCode2,
  LogOut,
  Minus,
  MoreHorizontal,
  PauseCircle,
  Play,
  PlayCircle,
  Plus,
  RotateCw,
  Scaling,
  ScrollText,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isProdCluster } from "../../lib/k8sTheme";
import { cn } from "../../lib/utils";
import {
  makeResourceMutationKey,
  useK8sStore,
} from "../../store/useK8sStore";
import {
  Button,
  ConfirmDialog,
  type ConfirmDialogCheckbox,
  DropdownMenu,
  type DropdownMenuItem,
  FormDialog,
  IconButton,
} from "../ui";

function matchSubresourceBaseGvr(gvr: string): string | null {
  const parts = gvr.split("/");
  // Core subresource: e.g. "v1/pods/log", "v1/pods/exec", "v1/pods/portforward", "v1/pods/scale"
  if (parts.length === 3 && parts[0] === "v1") {
    return `${parts[0]}/${parts[1]}`;
  }
  // Named group subresource: e.g. "apps/v1/deployments/scale"
  if (parts.length === 4) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`;
  }
  return null;
}

export function isRbacVerbAllowed(
  capabilities: K8sCapabilities | undefined,
  gvr: string,
  verb: string,
): boolean {
  if (!capabilities || capabilities.rulesReviewSkipped) return true;

  const allowedActions = capabilities.allowedActions ?? {};
  if (Object.prototype.hasOwnProperty.call(allowedActions, gvr)) {
    const verbsForGvr = allowedActions[gvr];
    return (
      Array.isArray(verbsForGvr) &&
      (verbsForGvr.includes("*") || verbsForGvr.includes(verb))
    );
  }

  const apiRes = (capabilities.apiResources ?? []).find((r) => {
    const full = r.gvr.group
      ? `${r.gvr.group}/${r.gvr.version}/${r.gvr.resource}`
      : `${r.gvr.version}/${r.gvr.resource}`;
    return full === gvr || r.gvr.resource === gvr;
  });
  if (apiRes && apiRes.allowedVerbs !== undefined) {
    return (
      apiRes.allowedVerbs.includes("*") || apiRes.allowedVerbs.includes(verb)
    );
  }

  const baseGvr = matchSubresourceBaseGvr(gvr);
  if (baseGvr) {
    return isRbacVerbAllowed(capabilities, baseGvr, verb);
  }

  return false;
}

function getPodContainers(item: K8sCompactItem): string[] {
  const raw = item.raw as
    | {
        spec?: {
          containers?: Array<{ name?: string }>;
          initContainers?: Array<{ name?: string }>;
        };
      }
    | undefined;
  const fromSpec = [
    ...(raw?.spec?.containers ?? []).map((c) => c.name).filter(Boolean),
    ...(raw?.spec?.initContainers ?? []).map((c) => c.name).filter(Boolean),
  ] as string[];
  if (fromSpec.length > 0) return fromSpec;
  const summaryContainers = item.summary?.containers;
  if (Array.isArray(summaryContainers)) {
    return summaryContainers
      .map((c) => (typeof c === "string" ? c : (c as { name?: string })?.name))
      .filter((n): n is string => Boolean(n));
  }
  return [];
}

function getResourcePorts(item: K8sCompactItem): number[] {
  const raw = item.raw as
    | {
        spec?: {
          containers?: Array<{ ports?: Array<{ containerPort?: number }> }>;
          ports?: Array<{ port?: number; targetPort?: number | string }>;
        };
      }
    | undefined;
  const ports: number[] = [];
  for (const c of raw?.spec?.containers ?? []) {
    for (const p of c.ports ?? []) {
      if (typeof p.containerPort === "number") ports.push(p.containerPort);
    }
  }
  for (const p of raw?.spec?.ports ?? []) {
    if (typeof p.port === "number") ports.push(p.port);
  }
  return Array.from(new Set(ports));
}

function getCurrentReplicas(item: K8sCompactItem): number {
  const raw = item.raw as { spec?: { replicas?: number } } | undefined;
  if (typeof raw?.spec?.replicas === "number") return raw.spec.replicas;
  if (typeof item.summary?.replicas === "number") return item.summary.replicas;
  if (typeof item.summary?.desired === "number") return item.summary.desired;
  return 1;
}

function isNodeUnschedulable(item: K8sCompactItem): boolean {
  const raw = item.raw as { spec?: { unschedulable?: boolean } } | undefined;
  if (typeof raw?.spec?.unschedulable === "boolean") {
    return raw.spec.unschedulable;
  }
  return (
    item.status.toLowerCase().includes("schedulingdisabled") ||
    item.status.toLowerCase().includes("cordoned")
  );
}

function isCronJobSuspended(item: K8sCompactItem): boolean {
  const raw = item.raw as { spec?: { suspend?: boolean } } | undefined;
  if (typeof raw?.spec?.suspend === "boolean") return raw.spec.suspend;
  if (typeof item.summary?.suspend === "boolean") return item.summary.suspend;
  return item.status.toLowerCase() === "suspended";
}

function isDeploymentPaused(item: K8sCompactItem): boolean {
  const raw = item.raw as { spec?: { paused?: boolean } } | undefined;
  if (typeof raw?.spec?.paused === "boolean") return raw.spec.paused;
  if (typeof item.summary?.paused === "boolean") return item.summary.paused;
  return item.status.toLowerCase().includes("paused");
}

function hasFinalizersOrDeletion(item: K8sCompactItem): {
  deleting: boolean;
  hasFinalizers: boolean;
} {
  const raw = item.raw as
    | { metadata?: { deletionTimestamp?: string; finalizers?: string[] } }
    | undefined;
  const deleting = Boolean(
    raw?.metadata?.deletionTimestamp ||
      item.status.toLowerCase() === "terminating",
  );
  const hasFinalizers = Boolean(
    (raw?.metadata?.finalizers && raw.metadata.finalizers.length > 0) ||
      item.summary?.hasFinalizers,
  );
  return { deleting, hasFinalizers };
}

function ToolbarDivider() {
  return (
    <span
      aria-hidden="true"
      className="mx-0.5 h-4 w-px shrink-0"
      style={{ backgroundColor: "var(--border-hairline)" }}
    />
  );
}

export interface ResourceActionMenuProps {
  clusterId: string;
  item: K8sCompactItem;
  variant?: "toolbar" | "menu";
  onActionComplete?: () => void;
  onDeleted?: () => void;
  className?: string;
}

export function ResourceActionMenu({
  clusterId,
  item,
  variant = "menu",
  onActionComplete,
  onDeleted,
  className,
}: ResourceActionMenuProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const openDockTab = useK8sStore((s) => s.openDockTab);
  const startPortForward = useK8sStore((s) => s.startPortForward);
  const executeResourceAction = useK8sStore((s) => s.executeResourceAction);
  const sendToCoworkDiagnosis = useK8sStore((s) => s.sendToCoworkDiagnosis);
  const markResourceMutated = useK8sStore((s) => s.markResourceMutated);
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const clusterLabel = cluster?.alias || cluster?.name || clusterId;

  const [menuOpen, setMenuOpen] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [busy, setBusy] = useState(false);

  // L1 Confirmation dialogs
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
  const [cordonConfirmOpen, setCordonConfirmOpen] = useState(false);
  const [evictConfirmOpen, setEvictConfirmOpen] = useState(false);
  const [cronTriggerConfirmOpen, setCronTriggerConfirmOpen] = useState(false);
  const [cronSuspendConfirmOpen, setCronSuspendConfirmOpen] = useState(false);
  const [rolloutPauseConfirmOpen, setRolloutPauseConfirmOpen] = useState(false);

  // L2 Form dialogs
  const [scaleOpen, setScaleOpen] = useState(false);
  const [scaleReplicas, setScaleReplicas] = useState(() =>
    getCurrentReplicas(item),
  );

  const [pfOpen, setPfOpen] = useState(false);
  const [pfRemotePort, setPfRemotePort] = useState(() => {
    const ports = getResourcePorts(item);
    return String(ports[0] ?? 8080);
  });
  const [pfLocalPort, setPfLocalPort] = useState("0");
  const [pfError, setPfError] = useState<string | null>(null);

  const [drainOpen, setDrainOpen] = useState(false);
  const [drainIgnoreDaemonSets, setDrainIgnoreDaemonSets] = useState(true);
  const [drainDeleteEmptyDir, setDrainDeleteEmptyDir] = useState(false);
  const [drainForce, setDrainForce] = useState(false);

  // L3 Destructive Confirm
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [forceDeleteChecked, setForceDeleteChecked] = useState(false);
  const [forceFinalizeChecked, setForceFinalizeChecked] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Sync Port-Forward defaults whenever target resource changes
  useEffect(() => {
    const ports = getResourcePorts(item);
    setPfRemotePort(String(ports[0] ?? 8080));
    setPfLocalPort("0");
    setPfError(null);
  }, [item.uid, item.name]);

  const gvrLower = item.gvr.toLowerCase();
  const kindLower = item.kind.toLowerCase();
  const isPod = kindLower === "pod" || gvrLower === "v1/pods";
  const isNode = kindLower === "node" || gvrLower === "v1/nodes";
  const isService = kindLower === "service" || gvrLower === "v1/services";
  const isDeployment =
    kindLower === "deployment" || gvrLower === "apps/v1/deployments";
  const isCronJob =
    kindLower === "cronjob" || gvrLower === "batch/v1/cronjobs";
  const isScalable =
    kindLower === "deployment" ||
    kindLower === "statefulset" ||
    kindLower === "replicaset" ||
    gvrLower === "apps/v1/deployments" ||
    gvrLower === "apps/v1/statefulsets";
  const isRestartable =
    kindLower === "deployment" ||
    kindLower === "statefulset" ||
    kindLower === "daemonset";

  const canPatch = isRbacVerbAllowed(capabilities, item.gvr, "patch");
  const canUpdate = isRbacVerbAllowed(capabilities, item.gvr, "update");
  const canDelete = isRbacVerbAllowed(capabilities, item.gvr, "delete");
  const canExec =
    isPod && isRbacVerbAllowed(capabilities, "v1/pods/exec", "create");
  const canLogs =
    isPod && isRbacVerbAllowed(capabilities, "v1/pods/log", "get");
  const canPortForward =
    (isPod || isService) &&
    isRbacVerbAllowed(capabilities, "v1/pods/portforward", "create");
  const canEvict =
    isPod &&
    (isRbacVerbAllowed(capabilities, "v1/pods/eviction", "create") ||
      isRbacVerbAllowed(capabilities, "v1/pods", "delete"));
  const canTriggerCronJob =
    isCronJob && isRbacVerbAllowed(capabilities, "batch/v1/jobs", "create");
  const canScale =
    isScalable &&
    (isRbacVerbAllowed(capabilities, `${item.gvr}/scale`, "patch") ||
      isRbacVerbAllowed(capabilities, `${item.gvr}/scale`, "update"));

  const currentReplicas = useMemo(() => getCurrentReplicas(item), [item]);
  const scaleMax = Math.max(100, currentReplicas * 2);
  const scaleDelta = scaleReplicas - currentReplicas;
  const cordoned = isNodeUnschedulable(item);
  const cronSuspended = isCronJobSuspended(item);
  const deploymentPaused = isDeploymentPaused(item);
  const { deleting, hasFinalizers } = hasFinalizersOrDeletion(item);

  const mutationKey = makeResourceMutationKey(
    clusterId,
    item.gvr,
    item.namespace,
    item.name,
  );

  const deleteMode: "delete" | "force_delete" | "force_finalize" =
    forceFinalizeChecked
      ? "force_finalize"
      : forceDeleteChecked
        ? "force_delete"
        : "delete";

  const requiresDeletePhrase =
    kindLower === "namespace" ||
    kindLower === "statefulset" ||
    kindLower === "persistentvolumeclaim" ||
    kindLower === "node" ||
    deleteMode === "force_finalize" ||
    isProdCluster(cluster);

  const handleOpenLogs = () => {
    setMenuOpen(false);
    const containers = getPodContainers(item);
    openDockTab({
      type: "pod-logs",
      clusterId,
      title: `Logs: ${item.name}`,
      namespace: item.namespace ?? "default",
      pod: item.name,
      containers,
    });
  };

  const handleOpenShell = () => {
    setMenuOpen(false);
    if (isPod) {
      const containers = getPodContainers(item);
      openDockTab({
        type: "pod-exec",
        clusterId,
        title: `Exec: ${item.name}`,
        namespace: item.namespace ?? "default",
        pod: item.name,
        container: containers[0],
      });
    } else if (isNode) {
      openDockTab({
        type: "node-shell",
        clusterId,
        title: `Node Shell: ${item.name}`,
        nodeName: item.name,
      });
    }
  };

  const handleEditYaml = () => {
    setMenuOpen(false);
    openDockTab({
      type: "yaml-editor",
      clusterId,
      title: `YAML: ${item.kind}/${item.name}`,
      gvr: item.gvr,
      namespace: item.namespace,
      resourceName: item.name,
    });
  };

  const handleDiagnose = async () => {
    setMenuOpen(false);
    setDiagnosing(true);
    try {
      await sendToCoworkDiagnosis({
        clusterId,
        clusterName: cluster?.alias || cluster?.name,
        gvr: item.gvr,
        kind: item.kind,
        name: item.name,
        namespace: item.namespace,
        warningSummary:
          item.warnings.length > 0 ? item.warnings.join("\n") : undefined,
      });
    } finally {
      setDiagnosing(false);
    }
  };

  const runSimpleAction = async (
    action: K8sActionKind,
    fallbackError: string,
    opts?: { includeNamespace?: boolean; markMutated?: boolean },
  ) => {
    setBusy(true);
    try {
      const res = await executeResourceAction(
        {
          clusterId,
          action,
          gvr: item.gvr,
          name: item.name,
          ...(opts?.includeNamespace !== false
            ? { namespace: item.namespace }
            : {}),
        },
        { uid: item.uid, kind: item.kind },
      );
      if (!res.ok) {
        return {
          ok: false,
          error: res.message || res.parsedError?.message || fallbackError,
        };
      }
      if (opts?.markMutated !== false) {
        markResourceMutated(item.uid, mutationKey);
      }
      onActionComplete?.();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      setBusy(false);
    }
  };

  const handleRestartConfirm = () => runSimpleAction("restart", "滚动重启失败");

  const handleCordonConfirm = () =>
    runSimpleAction(
      cordoned ? "uncordon" : "cordon",
      `${cordoned ? "Uncordon" : "Cordon"} 失败`,
      { includeNamespace: false },
    );

  const handleEvictConfirm = () =>
    runSimpleAction("evict", "驱逐 Pod 失败", { markMutated: false });

  const handleCronTriggerConfirm = () =>
    runSimpleAction("cronjob_trigger", "手动触发 CronJob 失败", {
      markMutated: false,
    });

  const handleCronSuspendConfirm = () =>
    runSimpleAction(
      cronSuspended ? "cronjob_resume" : "cronjob_suspend",
      `${cronSuspended ? "恢复" : "暂停"} CronJob 失败`,
    );

  const handleRolloutPauseConfirm = () =>
    runSimpleAction(
      deploymentPaused ? "rollout_resume" : "rollout_pause",
      `${deploymentPaused ? "恢复发布" : "暂停发布"}失败`,
    );

  const handleScaleSubmit = async () => {
    setBusy(true);
    try {
      const res = await executeResourceAction(
        {
          clusterId,
          action: "scale",
          gvr: item.gvr,
          name: item.name,
          namespace: item.namespace,
          replicas: scaleReplicas,
        },
        { uid: item.uid, kind: item.kind },
      );
      if (!res.ok) {
        return {
          ok: false,
          error: res.message || res.parsedError?.message || "扩缩容失败",
        };
      }
      markResourceMutated(item.uid, mutationKey);
      onActionComplete?.();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      setBusy(false);
    }
  };

  const handlePortForwardSubmit = async () => {
    const remotePort = Number.parseInt(pfRemotePort, 10);
    const localPortText = pfLocalPort.trim() === "" ? "0" : pfLocalPort.trim();
    const localPort = Number.parseInt(localPortText, 10);
    if (!Number.isFinite(remotePort) || remotePort < 1 || remotePort > 65535) {
      const msg = "请输入有效的远程端口 (1-65535)";
      setPfError(msg);
      return { ok: false, error: msg };
    }
    if (!Number.isFinite(localPort) || localPort < 0 || localPort > 65535) {
      const msg = "请输入有效的本地端口 (0-65535，0 表示自动分配)";
      setPfError(msg);
      return { ok: false, error: msg };
    }
    setPfError(null);
    setBusy(true);
    try {
      const pf = await startPortForward({
        clusterId,
        namespace: item.namespace ?? "default",
        targetType: isService ? "service" : "pod",
        targetName: item.name,
        remotePort,
        localPort,
      });
      if (!pf) {
        return {
          ok: false,
          error: "端口转发启动失败，请检查目标 Pod/Service 状态或本地端口占用",
        };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      setBusy(false);
    }
  };

  const handleDrainSubmit = async () => {
    setBusy(true);
    try {
      const res = await executeResourceAction(
        {
          clusterId,
          action: "drain",
          gvr: item.gvr,
          name: item.name,
          ignoreDaemonSets: drainIgnoreDaemonSets,
          deleteEmptyDirData: drainDeleteEmptyDir,
          force: drainForce,
        },
        { uid: item.uid, kind: item.kind },
      );
      if (!res.ok) {
        return {
          ok: false,
          error: res.message || res.parsedError?.message || "排空节点失败",
        };
      }
      markResourceMutated(item.uid, mutationKey);
      onActionComplete?.();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setBusy(true);
    try {
      const res = await executeResourceAction(
        {
          clusterId,
          action: deleteMode,
          gvr: item.gvr,
          name: item.name,
          namespace: item.namespace,
          ...(deleteMode === "force_delete"
            ? { gracePeriodSeconds: 0, force: true }
            : {}),
        },
        { uid: item.uid, kind: item.kind },
      );
      if (!res.ok) {
        return {
          ok: false,
          error: res.message || res.parsedError?.message || "删除资源失败",
        };
      }
      onActionComplete?.();
      onDeleted?.();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      setBusy(false);
    }
  };

  const openDeleteDialog = () => {
    setMenuOpen(false);
    setForceDeleteChecked(false);
    setForceFinalizeChecked(false);
    setDeleteConfirmOpen(true);
  };

  const deleteCheckboxes: ConfirmDialogCheckbox[] = [
    {
      id: "force-delete",
      label: "Force Delete (gracePeriodSeconds = 0)",
      description: "跳过优雅终止等待期立即删除对象。",
      checked: forceDeleteChecked,
      onChange: (checked) => {
        setForceDeleteChecked(checked);
        if (checked) setForceFinalizeChecked(false);
      },
    },
    ...(deleting || hasFinalizers
      ? [
          {
            id: "force-finalize",
            label: "Force Finalize (强制清除 Finalizers)",
            description:
              "移除 metadata.finalizers 以解除 Terminating 卡死状态，可能导致外部资源孤儿化。",
            checked: forceFinalizeChecked,
            onChange: (checked: boolean) => {
              setForceFinalizeChecked(checked);
              if (checked) setForceDeleteChecked(false);
            },
          },
        ]
      : []),
  ];

  const modals = (
    <>
      {/* L1: Restart Confirmation */}
      <ConfirmDialog
        open={restartConfirmOpen}
        onClose={() => setRestartConfirmOpen(false)}
        onConfirm={handleRestartConfirm}
        tone="warning"
        title="确认滚动重启"
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote="将更新 Pod 模板注解并触发滚动重建，期间可能出现短暂服务波动。"
        confirmLabel="确认重启"
      />

      {/* L1: Cordon / Uncordon Confirmation */}
      <ConfirmDialog
        open={cordonConfirmOpen}
        onClose={() => setCordonConfirmOpen(false)}
        onConfirm={handleCordonConfirm}
        tone={cordoned ? "info" : "warning"}
        title={cordoned ? "确认恢复调度 (Uncordon)" : "确认停止调度 (Cordon)"}
        target={{
          cluster: clusterLabel,
          kind: item.kind,
          name: item.name,
        }}
        impactNote={
          cordoned
            ? "节点将重新标记为可调度，新的 Pod 可以被调度到该节点。"
            : "节点将标记为 SchedulingDisabled，不会调度新 Pod 到此节点，现有 Pod 不受影响。"
        }
        confirmLabel={cordoned ? "确认恢复调度" : "确认停止调度"}
      />

      {/* L1: Pod Evict Confirmation */}
      <ConfirmDialog
        open={evictConfirmOpen}
        onClose={() => setEvictConfirmOpen(false)}
        onConfirm={handleEvictConfirm}
        tone="warning"
        title="确认驱逐 Pod (Evict)"
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote="将通过 Kubernetes Eviction API 优雅驱逐该 Pod；该操作会遵循 PodDisruptionBudget (PDB) 约束，若违反 PDB 限制将被集群拒绝。"
        confirmLabel="确认驱逐"
      />

      {/* L1: CronJob Trigger Confirmation */}
      <ConfirmDialog
        open={cronTriggerConfirmOpen}
        onClose={() => setCronTriggerConfirmOpen(false)}
        onConfirm={handleCronTriggerConfirm}
        tone="info"
        title="确认手动触发 CronJob"
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote="将基于该 CronJob 的 jobTemplate 立即创建一个一次性手动 Job 并开始调度执行。"
        confirmLabel="确认触发"
      />

      {/* L1: CronJob Suspend / Resume Confirmation */}
      <ConfirmDialog
        open={cronSuspendConfirmOpen}
        onClose={() => setCronSuspendConfirmOpen(false)}
        onConfirm={handleCronSuspendConfirm}
        tone={cronSuspended ? "info" : "warning"}
        title={cronSuspended ? "确认恢复 CronJob 调度" : "确认暂停 CronJob 调度"}
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote={
          cronSuspended
            ? "将把 spec.suspend 设为 false，CronJob 将按既定 schedule 恢复创建后续 Job。"
            : "将把 spec.suspend 设为 true，不会调度新的 Job，当前已在运行的 Job 不受影响。"
        }
        confirmLabel={cronSuspended ? "确认恢复" : "确认暂停"}
      />

      {/* L1: Deployment Rollout Pause / Resume Confirmation */}
      <ConfirmDialog
        open={rolloutPauseConfirmOpen}
        onClose={() => setRolloutPauseConfirmOpen(false)}
        onConfirm={handleRolloutPauseConfirm}
        tone={deploymentPaused ? "info" : "warning"}
        title={
          deploymentPaused ? "确认恢复 Deployment 发布" : "确认暂停 Deployment 发布"
        }
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote={
          deploymentPaused
            ? "将取消 spec.paused 标记，允许 Deployment 控制器继续推进待执行的滚动更新。"
            : "将设置 spec.paused=true 冻结当前发布进度，新变更在恢复前不会触发 ReplicaSet 滚动。"
        }
        confirmLabel={deploymentPaused ? "确认恢复发布" : "确认暂停发布"}
      />

      {/* L2: Scale Form Dialog */}
      <FormDialog
        open={scaleOpen}
        onClose={() => setScaleOpen(false)}
        onSubmit={handleScaleSubmit}
        title={`扩缩容 ${item.kind}/${item.name}`}
        subtitle={
          item.namespace
            ? `${clusterLabel} · ${item.namespace}`
            : clusterLabel
        }
        icon={<Scaling className="size-4" style={{ color: "var(--accent)" }} />}
        submitLabel="确认扩缩容"
      >
        <div className="space-y-4">
          <div
            className="flex items-center justify-between rounded-xl px-3.5 py-2.5 text-[12.5px]"
            style={{
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-2 font-mono">
              <span style={{ color: "var(--text-secondary)" }}>
                当前 {currentReplicas}
              </span>
              <span style={{ color: "var(--text-muted)" }}>→</span>
              <span
                className="font-semibold"
                style={{ color: "var(--accent)" }}
              >
                目标 {scaleReplicas}
              </span>
            </div>
            <span
              className="rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium"
              style={{
                backgroundColor:
                  scaleDelta === 0
                    ? "var(--bg-hover)"
                    : scaleDelta > 0
                      ? "var(--success-soft)"
                      : "var(--warning-soft)",
                color:
                  scaleDelta === 0
                    ? "var(--text-muted)"
                    : scaleDelta > 0
                      ? "var(--success)"
                      : "var(--warning)",
              }}
            >
              {scaleDelta > 0 ? `+${scaleDelta}` : String(scaleDelta)}
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={scaleMax}
            value={Math.min(scaleReplicas, scaleMax)}
            onChange={(e) => setScaleReplicas(Number(e.target.value))}
            aria-label="目标副本数滑块"
            className="w-full accent-[var(--accent)]"
          />

          <div className="flex items-center gap-2">
            <IconButton
              aria-label="减少副本数"
              variant="secondary"
              size="sm"
              disabled={scaleReplicas <= 0}
              onClick={() => setScaleReplicas((v) => Math.max(0, v - 1))}
              icon={<Minus className="size-3.5" />}
            />
            <input
              type="number"
              min={0}
              max={10000}
              value={scaleReplicas}
              aria-label="目标副本数"
              onChange={(e) =>
                setScaleReplicas(
                  Math.max(0, Math.min(10000, Number(e.target.value) || 0)),
                )
              }
              className="w-24 rounded-lg border px-2.5 py-1 text-center font-mono text-[13px] outline-none"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
            <IconButton
              aria-label="增加副本数"
              variant="secondary"
              size="sm"
              onClick={() => setScaleReplicas((v) => Math.min(10000, v + 1))}
              icon={<Plus className="size-3.5" />}
            />
            <span
              className="ml-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              范围 0..{scaleMax}
            </span>
          </div>

          {scaleReplicas === 0 && (
            <div
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[12px]"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
                border:
                  "1px solid color-mix(in srgb, var(--warning) 28%, transparent)",
              }}
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                目标副本数为 0，将停止所有运行实例并导致该工作负载服务中断。
              </span>
            </div>
          )}

          {scaleReplicas > 90 && (
            <div
              className="flex items-start gap-2 rounded-xl px-3 py-2 text-[12px]"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
                border:
                  "1px solid color-mix(in srgb, var(--warning) 28%, transparent)",
              }}
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                副本数超过 90，可能对集群调度与 API Server 造成较大压力，请确认操作意图。
              </span>
            </div>
          )}
        </div>
      </FormDialog>

      {/* L2: Port-Forward Form Dialog */}
      <FormDialog
        open={pfOpen}
        onClose={() => {
          setPfOpen(false);
          setPfError(null);
        }}
        onSubmit={handlePortForwardSubmit}
        title={`端口转发 (${item.name})`}
        subtitle={
          item.namespace
            ? `${clusterLabel} · ${item.namespace}`
            : clusterLabel
        }
        icon={<Cable className="size-4" style={{ color: "var(--accent)" }} />}
        maxWidthClass="max-w-[400px]"
        submitLabel="启动转发"
        error={pfError}
      >
        <div className="space-y-3 text-[12.5px]">
          <div>
            <label
              htmlFor={`pf-remote-${item.uid}`}
              className="mb-1 block font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              远程端口 (容器/Service)
            </label>
            <input
              id={`pf-remote-${item.uid}`}
              type="number"
              min={1}
              max={65535}
              value={pfRemotePort}
              onChange={(e) => {
                setPfRemotePort(e.target.value);
                if (pfError) setPfError(null);
              }}
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[13px] outline-none"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div>
            <label
              htmlFor={`pf-local-${item.uid}`}
              className="mb-1 block font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              本地端口 (0 表示自动分配)
            </label>
            <input
              id={`pf-local-${item.uid}`}
              type="number"
              min={0}
              max={65535}
              value={pfLocalPort}
              onChange={(e) => {
                setPfLocalPort(e.target.value);
                if (pfError) setPfError(null);
              }}
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[13px] outline-none"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        </div>
      </FormDialog>

      {/* L2: Drain Form Dialog */}
      <FormDialog
        open={drainOpen}
        onClose={() => setDrainOpen(false)}
        onSubmit={handleDrainSubmit}
        title={`排空节点 (Drain) · ${item.name}`}
        subtitle={clusterLabel}
        icon={
          <ShieldAlert className="size-4" style={{ color: "var(--danger)" }} />
        }
        submitLabel="确认排空节点"
        submitVariant="danger"
      >
        <p
          className="text-[12.5px] leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          该操作会先对节点执行 Cordon，随后使用 Eviction API 逐一驱逐可迁移 Pod。
        </p>
        <div className="space-y-2 text-[12.5px]">
          <label
            className="flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2"
            style={{
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <input
              type="checkbox"
              checked={drainIgnoreDaemonSets}
              onChange={(e) => setDrainIgnoreDaemonSets(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>忽略 DaemonSet 管理的 Pods</span>
          </label>
          <label
            className="flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2"
            style={{
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <input
              type="checkbox"
              checked={drainDeleteEmptyDir}
              onChange={(e) => setDrainDeleteEmptyDir(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>删除使用 emptyDir 数据的 Pods</span>
          </label>
          <label
            className="flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2"
            style={{
              backgroundColor: "var(--bg-canvas)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <input
              type="checkbox"
              checked={drainForce}
              onChange={(e) => setDrainForce(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>强制驱逐无控制器管理的孤立 Pods</span>
          </label>
        </div>
      </FormDialog>

      {/* L3: Delete Destructive Confirmation */}
      <ConfirmDialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        onConfirm={handleDeleteConfirm}
        tone="danger"
        title="删除资源确认"
        target={{
          cluster: clusterLabel,
          namespace: item.namespace,
          kind: item.kind,
          name: item.name,
        }}
        impactNote={
          deleting
            ? "该资源已处于 Terminating 状态，可尝试 Force Delete 或 Force Finalize。"
            : hasFinalizers
              ? "该资源挂载了 Finalizers，若常规删除卡住可执行 Force Finalize。"
              : "删除后资源及其关联工作负载将无法恢复。"
        }
        checkboxes={deleteCheckboxes}
        confirmPhrase={requiresDeletePhrase ? item.name : undefined}
        confirmLabel={
          deleteMode === "force_finalize"
            ? "确认 Force Finalize"
            : deleteMode === "force_delete"
              ? "确认 Force Delete"
              : "确认删除"
        }
      />
    </>
  );

  if (variant === "toolbar") {
    const hasObserveGroup = isPod || isNode || isService || true; // Edit YAML is always in Observe
    const hasMutateGroup =
      isPod || isScalable || isRestartable || isCronJob || isNode;

    return (
      <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
        {/* Tier 0: Cowork AI Diagnosis */}
        <Button
          variant="ai"
          size="sm"
          loading={diagnosing}
          leftIcon={<Sparkles className="size-3.5" />}
          onClick={() => void handleDiagnose()}
          title="发送至 Cowork AI 诊断"
        >
          AI 诊断
        </Button>

        {hasObserveGroup && <ToolbarDivider />}

        {/* Tier 2 (Observe) */}
        {isPod && (
          <Button
            variant="secondary"
            size="sm"
            disabled={!canLogs || busy}
            onClick={handleOpenLogs}
            leftIcon={<ScrollText className="size-3.5" />}
            title={canLogs ? "查看 Pod 日志" : "缺少 pods/log RBAC 权限"}
          >
            Logs
          </Button>
        )}

        {(isPod || isNode) && (
          <Button
            variant="secondary"
            size="sm"
            disabled={(isPod ? !canExec : !canPatch) || busy}
            onClick={handleOpenShell}
            leftIcon={<Terminal className="size-3.5" />}
            title={isNode ? "打开 Node Shell" : "进入容器 Shell"}
          >
            {isNode ? "Node Shell" : "Shell"}
          </Button>
        )}

        {(isPod || isService) && (
          <Button
            variant="secondary"
            size="sm"
            disabled={!canPortForward || busy}
            onClick={() => {
              setPfError(null);
              setPfOpen(true);
            }}
            leftIcon={<Cable className="size-3.5" />}
            title="端口转发"
          >
            Port-Forward
          </Button>
        )}

        <Button
          variant="secondary"
          size="sm"
          disabled={(!canPatch && !canUpdate) || busy}
          onClick={handleEditYaml}
          leftIcon={<FileCode2 className="size-3.5" />}
          title="编辑 YAML"
        >
          Edit YAML
        </Button>

        {/* Tier 2 (Mutate) */}
        {hasMutateGroup && (
          <>
            <ToolbarDivider />

            {isScalable && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canScale || busy}
                onClick={() => {
                  setScaleReplicas(currentReplicas);
                  setScaleOpen(true);
                }}
                leftIcon={<Scaling className="size-3.5" />}
                title="调整副本数"
              >
                Scale
              </Button>
            )}

            {isRestartable && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canPatch || busy}
                onClick={() => setRestartConfirmOpen(true)}
                leftIcon={<RotateCw className="size-3.5" />}
                title="滚动重启"
              >
                Restart
              </Button>
            )}

            {isDeployment && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canPatch || busy}
                onClick={() => setRolloutPauseConfirmOpen(true)}
                leftIcon={
                  deploymentPaused ? (
                    <PlayCircle className="size-3.5" />
                  ) : (
                    <PauseCircle className="size-3.5" />
                  )
                }
                title={deploymentPaused ? "恢复发布" : "暂停发布"}
              >
                {deploymentPaused ? "恢复发布" : "暂停发布"}
              </Button>
            )}

            {isCronJob && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canTriggerCronJob || busy}
                  onClick={() => setCronTriggerConfirmOpen(true)}
                  leftIcon={<Play className="size-3.5" />}
                  title="立即触发一次性 Job"
                >
                  立即触发
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canPatch || busy}
                  onClick={() => setCronSuspendConfirmOpen(true)}
                  leftIcon={
                    cronSuspended ? (
                      <PlayCircle className="size-3.5" />
                    ) : (
                      <PauseCircle className="size-3.5" />
                    )
                  }
                  title={cronSuspended ? "恢复调度" : "暂停调度"}
                >
                  {cronSuspended ? "恢复" : "暂停"}
                </Button>
              </>
            )}

            {isPod && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!canEvict || busy}
                onClick={() => setEvictConfirmOpen(true)}
                leftIcon={<LogOut className="size-3.5" />}
                title={
                  canEvict
                    ? "通过 Eviction API 优雅驱逐 Pod"
                    : "缺少 pods/eviction RBAC 权限"
                }
              >
                驱逐 (Evict)
              </Button>
            )}

            {isNode && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canPatch || busy}
                  onClick={() => setCordonConfirmOpen(true)}
                  leftIcon={
                    cordoned ? (
                      <PlayCircle className="size-3.5" />
                    ) : (
                      <PauseCircle className="size-3.5" />
                    )
                  }
                >
                  {cordoned ? "Uncordon" : "Cordon"}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canPatch || busy}
                  onClick={() => setDrainOpen(true)}
                  leftIcon={<ShieldAlert className="size-3.5" />}
                >
                  Drain
                </Button>
              </>
            )}
          </>
        )}

        <ToolbarDivider />

        {/* Tier 3 (Destructive) */}
        <Button
          variant="danger-ghost"
          size="sm"
          disabled={!canDelete || busy}
          onClick={openDeleteDialog}
          leftIcon={<Trash2 className="size-3.5" />}
          title={canDelete ? "删除资源" : "缺少 delete RBAC 权限"}
        >
          Delete
        </Button>

        {modals}
      </div>
    );
  }

  const menuItems: DropdownMenuItem[] = [
    {
      id: "diagnose",
      label: "AI 诊断",
      icon: <Sparkles className="size-3.5" style={{ color: "var(--ws-cowork)" }} />,
      disabled: busy || diagnosing,
      onSelect: () => void handleDiagnose(),
    },
    ...(isPod
      ? [
          {
            id: "logs",
            label: "View Logs",
            icon: <ScrollText className="size-3.5" />,
            disabled: busy || !canLogs,
            disabledReason: !canLogs ? "缺少 pods/log RBAC 权限" : undefined,
            onSelect: handleOpenLogs,
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isPod || isNode
      ? [
          {
            id: "shell",
            label: isNode ? "Node Shell" : "Shell / Exec",
            icon: <Terminal className="size-3.5" />,
            disabled: busy || (isPod ? !canExec : !canPatch),
            onSelect: handleOpenShell,
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isPod || isService
      ? [
          {
            id: "port-forward",
            label: "Port-Forward",
            icon: <Cable className="size-3.5" />,
            disabled: busy || !canPortForward,
            onSelect: () => {
              setPfError(null);
              setPfOpen(true);
            },
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isScalable
      ? [
          {
            id: "scale",
            label: "Scale",
            icon: <Scaling className="size-3.5" />,
            disabled: busy || !canScale,
            onSelect: () => {
              setScaleReplicas(currentReplicas);
              setScaleOpen(true);
            },
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isRestartable
      ? [
          {
            id: "restart",
            label: "Rollout Restart",
            icon: <RotateCw className="size-3.5" />,
            disabled: busy || !canPatch,
            onSelect: () => setRestartConfirmOpen(true),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isDeployment
      ? [
          {
            id: "rollout-pause",
            label: deploymentPaused ? "恢复发布" : "暂停发布",
            icon: deploymentPaused ? (
              <PlayCircle className="size-3.5" />
            ) : (
              <PauseCircle className="size-3.5" />
            ),
            disabled: busy || !canPatch,
            onSelect: () => setRolloutPauseConfirmOpen(true),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isCronJob
      ? [
          {
            id: "cronjob-trigger",
            label: "立即触发",
            icon: <Play className="size-3.5" />,
            disabled: busy || !canTriggerCronJob,
            disabledReason: !canTriggerCronJob
              ? "缺少 batch/v1/jobs create RBAC 权限"
              : undefined,
            onSelect: () => setCronTriggerConfirmOpen(true),
          } satisfies DropdownMenuItem,
          {
            id: "cronjob-suspend",
            label: cronSuspended ? "恢复" : "暂停",
            icon: cronSuspended ? (
              <PlayCircle className="size-3.5" />
            ) : (
              <PauseCircle className="size-3.5" />
            ),
            disabled: busy || !canPatch,
            onSelect: () => setCronSuspendConfirmOpen(true),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isPod
      ? [
          {
            id: "evict",
            label: "驱逐 (Evict)",
            icon: <LogOut className="size-3.5" />,
            disabled: busy || !canEvict,
            disabledReason: !canEvict
              ? "缺少 pods/eviction RBAC 权限"
              : undefined,
            onSelect: () => setEvictConfirmOpen(true),
          } satisfies DropdownMenuItem,
        ]
      : []),
    ...(isNode
      ? [
          {
            id: "cordon",
            label: cordoned ? "Uncordon" : "Cordon",
            icon: cordoned ? (
              <PlayCircle className="size-3.5" />
            ) : (
              <PauseCircle className="size-3.5" />
            ),
            disabled: busy || !canPatch,
            onSelect: () => setCordonConfirmOpen(true),
          } satisfies DropdownMenuItem,
          {
            id: "drain",
            label: "Drain",
            icon: <ShieldAlert className="size-3.5" />,
            disabled: busy || !canPatch,
            onSelect: () => setDrainOpen(true),
          } satisfies DropdownMenuItem,
        ]
      : []),
    {
      id: "edit-yaml",
      label: "Edit YAML",
      icon: <FileCode2 className="size-3.5" />,
      disabled: busy || (!canPatch && !canUpdate),
      onSelect: handleEditYaml,
    },
    {
      id: "delete",
      label: "Delete",
      icon: <Trash2 className="size-3.5" />,
      danger: true,
      separator: true,
      disabled: busy || !canDelete,
      disabledReason: !canDelete ? "缺少 delete RBAC 权限" : undefined,
      onSelect: openDeleteDialog,
    },
  ];

  return (
    <div
      className={cn("relative inline-block", className)}
      onClick={(e) => e.stopPropagation()}
    >
      <IconButton
        ref={triggerRef}
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => setMenuOpen((v) => !v)}
        icon={<MoreHorizontal className="size-4" />}
        aria-label={`更多操作 ${item.name}`}
      />

      <DropdownMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchorRef={triggerRef}
        align="end"
        items={menuItems}
        ariaLabel={`操作 ${item.name}`}
      />

      {modals}
    </div>
  );
}
