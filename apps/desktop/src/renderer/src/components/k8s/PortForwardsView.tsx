import type {
  K8sCompactItem,
  K8sPortForward,
  K8sPortForwardStatus,
} from "@navis/ipc-contract";
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Network,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { parseK8sError } from "../../lib/k8sError";
import { getNavisApi } from "../../lib/navisClient";
import { cn, formatShortTime } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
} from "../ui";

export interface PortForwardsViewProps {
  clusterId: string;
  tabId?: string;
  namespaces?: string[];
  portForwards?: K8sPortForward[];
  onPortForwardsChange?: (forwards: K8sPortForward[]) => void;
}

interface ExtractedPort {
  port: number;
  name?: string;
}

function extractCandidatePorts(
  item: K8sCompactItem | undefined,
  targetType: "pod" | "service",
): ExtractedPort[] {
  if (!item) return [];

  const seen = new Set<number>();
  const ports: ExtractedPort[] = [];
  const pushPort = (num: unknown, name: unknown) => {
    if (
      typeof num === "number" &&
      Number.isInteger(num) &&
      num > 0 &&
      !seen.has(num)
    ) {
      seen.add(num);
      ports.push({
        port: num,
        name: typeof name === "string" && name ? name : undefined,
      });
    }
  };

  const summaryPorts = item.summary?.ports;
  if (Array.isArray(summaryPorts)) {
    for (const p of summaryPorts) {
      if (!p || typeof p !== "object") continue;
      const obj = p as {
        name?: unknown;
        port?: unknown;
        containerPort?: unknown;
      };
      const num =
        targetType === "pod"
          ? (obj.containerPort ?? obj.port)
          : (obj.port ?? obj.containerPort);
      pushPort(num, obj.name);
    }
  }
  if (ports.length > 0) return ports;

  if (!item.raw || typeof item.raw !== "object") return [];
  const spec = (item.raw as { spec?: unknown }).spec;
  if (!spec || typeof spec !== "object") return [];

  if (targetType === "pod") {
    const containers = (spec as { containers?: unknown }).containers;
    if (Array.isArray(containers)) {
      for (const c of containers) {
        if (!c || typeof c !== "object") continue;
        const cPorts = (c as { ports?: unknown }).ports;
        if (!Array.isArray(cPorts)) continue;
        for (const p of cPorts) {
          if (!p || typeof p !== "object") continue;
          pushPort(
            (p as { containerPort?: unknown }).containerPort,
            (p as { name?: unknown }).name,
          );
        }
      }
    }
  } else {
    const svcPorts = (spec as { ports?: unknown }).ports;
    if (Array.isArray(svcPorts)) {
      for (const p of svcPorts) {
        if (!p || typeof p !== "object") continue;
        pushPort((p as { port?: unknown }).port, (p as { name?: unknown }).name);
      }
    }
  }

  return ports;
}

const STATUS_STYLE: Record<
  K8sPortForwardStatus,
  { label: string; bg: string; fg: string }
> = {
  active: {
    label: "Active",
    bg: "var(--success-soft)",
    fg: "var(--success)",
  },
  starting: {
    label: "Starting",
    bg: "var(--accent-soft)",
    fg: "var(--accent)",
  },
  reconnecting: {
    label: "Reconnecting",
    bg: "var(--warning-soft)",
    fg: "var(--warning)",
  },
  stopped: {
    label: "Stopped",
    bg: "var(--bg-hover)",
    fg: "var(--text-muted)",
  },
  error: {
    label: "Error",
    bg: "var(--danger-soft)",
    fg: "var(--danger)",
  },
};

export function PortForwardsView({
  clusterId,
  tabId,
  namespaces = [],
  portForwards: externalForwards,
  onPortForwardsChange,
}: PortForwardsViewProps) {
  const nsDatalistId = useId();
  const storeStartPortForward = useK8sStore((s) => s.startPortForward);
  const storeStopPortForward = useK8sStore((s) => s.stopPortForward);
  const storeRefreshPortForwards = useK8sStore((s) => s.refreshPortForwards);
  const openResourceDetail = useK8sStore((s) => s.openResourceDetail);
  const openResourceTab = useK8sStore((s) => s.openResourceTab);
  const activeMainTabId = useK8sStore((s) => s.activeMainTabId);
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const clusterLabel = cluster?.alias || cluster?.name || clusterId;

  const [internalForwards, setInternalForwards] = useState<K8sPortForward[]>(
    [],
  );
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(new Set());
  const [reconnectingIds, setReconnectingIds] = useState<Set<string>>(new Set());
  const [protocolsById, setProtocolsById] = useState<
    Record<string, "http" | "https">
  >({});
  const [errorText, setErrorText] = useState<string | null>(null);
  const [confirmStopTarget, setConfirmStopTarget] = useState<{
    mode: "bulk" | "all";
    ids: string[];
  } | null>(null);

  // Create form state
  const [showCreate, setShowCreate] = useState(false);
  const [targetType, setTargetType] = useState<"pod" | "service">("pod");
  const [namespace, setNamespace] = useState(namespaces[0] ?? "default");
  const [targetName, setTargetName] = useState("");
  const [remotePort, setRemotePort] = useState("8080");
  const [localPort, setLocalPort] = useState("0");
  const [creating, setCreating] = useState(false);
  const [targetCandidates, setTargetCandidates] = useState<K8sCompactItem[]>(
    [],
  );
  const [targetsLoading, setTargetsLoading] = useState(false);

  const forwards = externalForwards ?? internalForwards;

  const setForwards = useCallback(
    (next: K8sPortForward[]) => {
      if (externalForwards === undefined) {
        setInternalForwards(next);
      }
      onPortForwardsChange?.(next);
    },
    [externalForwards, onPortForwardsChange],
  );

  const refresh = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listPortForwards) return;
    setLoading(true);
    setErrorText(null);
    try {
      await storeRefreshPortForwards(clusterId);
      const list = await k8sApi.listPortForwards({ clusterId });
      setForwards(list);
    } catch (err) {
      const parsed = parseK8sError(err);
      setErrorText(parsed.message);
    } finally {
      setLoading(false);
    }
  }, [clusterId, setForwards, storeRefreshPortForwards]);

  useEffect(() => {
    if (externalForwards === undefined) {
      void refresh();
    }
  }, [externalForwards, refresh]);

  useEffect(() => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.onClusterStateChanged || externalForwards !== undefined) {
      return;
    }
    return k8sApi.onClusterStateChanged((evt) => {
      if (evt.type === "portforward.updated") {
        setForwards(
          evt.portForwards.filter((pf) => pf.clusterId === clusterId),
        );
      }
    });
  }, [clusterId, externalForwards, setForwards]);

  // Fetch live Pods or Services in selected namespace for smart target & port picker
  useEffect(() => {
    if (!showCreate) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listResources) return;

    let cancelled = false;
    const gvr = targetType === "service" ? "v1/services" : "v1/pods";
    const trimmedNs = namespace.trim();

    setTargetsLoading(true);
    void k8sApi
      .listResources({
        clusterId,
        gvr,
        namespaces: trimmedNs ? [trimmedNs] : undefined,
      })
      .then((items) => {
        if (!cancelled) {
          setTargetCandidates(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTargetCandidates([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setTargetsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [showCreate, clusterId, targetType, namespace]);

  const selectedCandidate = useMemo(
    () => targetCandidates.find((c) => c.name === targetName.trim()),
    [targetCandidates, targetName],
  );

  const visibleCandidates = useMemo(() => {
    const q = targetName.trim().toLowerCase();
    if (!q || selectedCandidate) {
      return targetCandidates.slice(0, 12);
    }
    return targetCandidates
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 12);
  }, [targetCandidates, targetName, selectedCandidate]);

  const availablePorts = useMemo(
    () => extractCandidatePorts(selectedCandidate, targetType),
    [selectedCandidate, targetType],
  );

  const handleSelectCandidate = (item: K8sCompactItem) => {
    setTargetName(item.name);
    const ports = extractCandidatePorts(item, targetType);
    if (ports.length > 0) {
      setRemotePort(String(ports[0].port));
    }
  };

  const activeForwards = useMemo(
    () =>
      forwards.filter(
        (pf) =>
          pf.status === "active" ||
          pf.status === "starting" ||
          pf.status === "reconnecting",
      ),
    [forwards],
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const rPort = Number.parseInt(remotePort, 10);
    const lPort = Number.parseInt(localPort || "0", 10);
    if (
      !targetName.trim() ||
      !namespace.trim() ||
      !Number.isFinite(rPort) ||
      rPort < 1 ||
      rPort > 65535
    ) {
      setErrorText("请填写有效的 Namespace、目标名称与远端端口 (1-65535)");
      return;
    }
    setCreating(true);
    setErrorText(null);
    try {
      const created = await storeStartPortForward({
        clusterId,
        namespace: namespace.trim(),
        targetType,
        targetName: targetName.trim(),
        remotePort: rPort,
        localPort:
          Number.isFinite(lPort) && lPort >= 0 && lPort <= 65535 ? lPort : 0,
      });
      if (created) {
        setForwards([created, ...forwards.filter((f) => f.id !== created.id)]);
        setTargetName("");
        setShowCreate(false);
      } else {
        setErrorText("启动 Port-Forward 失败");
      }
    } catch (err) {
      const parsed = parseK8sError(err);
      setErrorText(parsed.message);
    } finally {
      setCreating(false);
    }
  };

  const handleStopOne = async (forwardId: string) => {
    setStoppingIds((prev) => new Set(prev).add(forwardId));
    try {
      const res = await storeStopPortForward(forwardId);
      if (!res.ok) {
        setErrorText(res.message || "停止 Port-Forward 失败");
        return;
      }
      setForwards(forwards.filter((f) => f.id !== forwardId));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(forwardId);
        return next;
      });
    } catch (err) {
      const parsed = parseK8sError(err);
      setErrorText(parsed.message);
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(forwardId);
        return next;
      });
    }
  };

  const handleBulkStopConfirm = async () => {
    if (!confirmStopTarget) return { ok: true };
    const ids = confirmStopTarget.ids;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.stopPortForward || ids.length === 0) {
      return { ok: false, error: "端口转发通道尚未就绪" };
    }

    const toastId = `navis:k8s:pf:bulk-stop:${clusterId}`;
    navisToast.loading(`正在停止 ${ids.length} 个端口转发…`, {
      id: toastId,
      description: clusterLabel,
    });

    setStoppingIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });

    try {
      const settled = await Promise.allSettled(
        ids.map((forwardId) => k8sApi.stopPortForward({ forwardId })),
      );
      const succeededIds = new Set<string>();
      const failedIds = new Set<string>();
      let firstErr = "";

      settled.forEach((result, idx) => {
        const id = ids[idx];
        if (result.status === "fulfilled") {
          succeededIds.add(id);
        } else {
          failedIds.add(id);
          if (!firstErr) {
            firstErr = parseK8sError(result.reason).message;
          }
        }
      });

      if (succeededIds.size > 0) {
        setForwards(forwards.filter((f) => !succeededIds.has(f.id)));
        void storeRefreshPortForwards(clusterId);
      }

      if (failedIds.size === 0) {
        setSelectedIds(new Set());
        navisToast.success(`已停止 ${succeededIds.size} 个端口转发`, {
          id: toastId,
          description: clusterLabel,
        });
        return { ok: true };
      }

      setSelectedIds(failedIds);
      const summary =
        succeededIds.size > 0
          ? `部分停止失败：成功 ${succeededIds.size} / 失败 ${failedIds.size}`
          : `停止端口转发失败（${failedIds.size} 项）`;
      if (succeededIds.size > 0) {
        navisToast.warning(summary, {
          id: toastId,
          description: firstErr || clusterLabel,
        });
      } else {
        navisToast.error(summary, {
          id: toastId,
          description: firstErr || clusterLabel,
        });
      }
      return {
        ok: false,
        error: firstErr ? `${summary}：${firstErr}` : summary,
      };
    } finally {
      setStoppingIds(new Set());
    }
  };

  const handleOpenLocalUrl = (
    pf: K8sPortForward,
    protocol: "http" | "https",
  ) => {
    const url = `${protocol}://${pf.localHost || "127.0.0.1"}:${pf.localPort}`;
    void getNavisApi().window.openPath({ path: url });
  };

  const handleCopyUrl = async (
    pf: K8sPortForward,
    protocol: "http" | "https",
  ) => {
    const url = `${protocol}://${pf.localHost || "127.0.0.1"}:${pf.localPort}`;
    try {
      await navigator.clipboard?.writeText(url);
      setCopiedId(pf.id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === pf.id ? null : cur));
      }, 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleReconnect = async (pf: K8sPortForward) => {
    setReconnectingIds((prev) => new Set(prev).add(pf.id));
    setErrorText(null);
    try {
      const created = await storeStartPortForward({
        clusterId: pf.clusterId,
        namespace: pf.namespace,
        targetType: pf.targetType,
        targetName: pf.targetName,
        remotePort: pf.remotePort,
        localPort: pf.localPort,
      });
      if (created) {
        setForwards([
          created,
          ...forwards.filter((f) => f.id !== pf.id && f.id !== created.id),
        ]);
      } else {
        setErrorText("重连 Port-Forward 失败");
      }
    } catch (err) {
      const parsed = parseK8sError(err);
      setErrorText(parsed.message);
    } finally {
      setReconnectingIds((prev) => {
        const next = new Set(prev);
        next.delete(pf.id);
        return next;
      });
    }
  };

  const handleOpenTargetDetail = (pf: K8sPortForward) => {
    const gvr = pf.targetType === "service" ? "v1/services" : "v1/pods";
    const kind = pf.targetType === "service" ? "Service" : "Pod";
    const label = pf.targetType === "service" ? "Services" : "Pods";
    const targetTabId =
      tabId ??
      activeMainTabId ??
      openResourceTab(pf.clusterId, gvr, label);
    void openResourceDetail(targetTabId, {
      clusterId: pf.clusterId,
      gvr,
      name: pf.targetName,
      namespace: pf.namespace,
      kind,
    });
  };

  const allSelected =
    forwards.length > 0 && forwards.every((f) => selectedIds.has(f.id));

  return (
    <div
      className="flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Header Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-2">
          <Network className="size-4" style={{ color: "var(--accent)" }} />
          <h2
            className="text-[13.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            Port Forwards
          </h2>
          <span
            className="rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {activeForwards.length} 活跃 / {forwards.length} 总计
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {selectedIds.size > 0 && (
            <Button
              size="sm"
              variant="danger-ghost"
              leftIcon={<Square className="size-3" />}
              onClick={() =>
                setConfirmStopTarget({ mode: "bulk", ids: [...selectedIds] })
              }
            >
              停止选中 ({selectedIds.size})
            </Button>
          )}

          {activeForwards.length > 0 && (
            <Button
              size="sm"
              variant="danger-ghost"
              leftIcon={<Trash2 className="size-3" />}
              onClick={() =>
                setConfirmStopTarget({
                  mode: "all",
                  ids: activeForwards.map((f) => f.id),
                })
              }
            >
              全部停止
            </Button>
          )}

          <Button
            size="sm"
            variant="primary"
            leftIcon={<Plus className="size-3.5" />}
            onClick={() => setShowCreate((v) => !v)}
          >
            新建转发
          </Button>

          <IconButton
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={() => void refresh()}
            aria-label="刷新端口转发"
            title="刷新"
            icon={<RefreshCw className={cn("size-3.5", loading && "animate-spin")} />}
          />
        </div>
      </div>

      {/* Create Form */}
      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="grid grid-cols-2 gap-2.5 border-b px-4 py-3 md:grid-cols-6"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div>
            <label
              className="mb-1 block text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              类型
            </label>
            <select
              value={targetType}
              onChange={(e) => {
                setTargetType(e.target.value as "pod" | "service");
                setTargetName("");
              }}
              className="w-full rounded-lg border px-2 py-1 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <option value="pod">Pod</option>
              <option value="service">Service</option>
            </select>
          </div>

          <div>
            <label
              className="mb-1 block text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              Namespace
            </label>
            <input
              type="text"
              list={namespaces.length > 0 ? nsDatalistId : undefined}
              value={namespace}
              onChange={(e) => setNamespace(e.target.value)}
              placeholder="default"
              aria-label="Namespace"
              className="w-full rounded-lg border px-2 py-1 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
            {namespaces.length > 0 && (
              <datalist id={nsDatalistId}>
                {namespaces.map((ns) => (
                  <option key={ns} value={ns} />
                ))}
              </datalist>
            )}
          </div>

          <div className="md:col-span-2">
            <label
              className="mb-1 block text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              目标名称
            </label>
            <input
              type="text"
              value={targetName}
              onChange={(e) => setTargetName(e.target.value)}
              placeholder={
                targetType === "service"
                  ? "输入或下方选择 Service 名称"
                  : "输入或下方选择 Pod 名称"
              }
              aria-label="目标名称"
              className="w-full rounded-lg border px-2 py-1 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div>
            <label
              className="mb-1 block text-[10.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              Local : Remote
            </label>
            <div className="flex items-center gap-1">
              <input
                type="number"
                min={0}
                max={65535}
                value={localPort}
                onChange={(e) => setLocalPort(e.target.value)}
                placeholder="0(自动)"
                aria-label="本地端口"
                className="w-1/2 rounded-lg border px-2 py-1 font-mono text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
              <span style={{ color: "var(--text-muted)" }}>:</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={remotePort}
                onChange={(e) => setRemotePort(e.target.value)}
                placeholder="8080"
                aria-label="远端端口"
                className="w-1/2 rounded-lg border px-2 py-1 font-mono text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>

          <div className="flex items-end gap-1.5">
            <button
              type="submit"
              disabled={creating}
              className="navis-accent-btn flex flex-1 items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
            >
              {creating ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Play className="size-3" />
              )}
              <span>启动</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="cds-ghost-btn rounded-lg border px-2.5 py-1.5 text-[12px]"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              取消
            </button>
          </div>

          {(targetsLoading || visibleCandidates.length > 0 || availablePorts.length > 0) && (
            <div className="col-span-2 flex flex-col gap-2 pt-1 md:col-span-6">
              {(targetsLoading || visibleCandidates.length > 0) && (
                <div
                  data-testid="pf-target-suggestions"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span
                    className="text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {targetType === "service" ? "可用 Service：" : "可用 Pod："}
                  </span>
                  {targetsLoading ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <Loader2 className="size-3 animate-spin" />
                      加载中…
                    </span>
                  ) : (
                    visibleCandidates.map((item) => {
                      const isPicked = item.name === targetName.trim();
                      const ports = extractCandidatePorts(item, targetType);
                      return (
                        <button
                          key={item.uid || item.name}
                          type="button"
                          data-testid={`pf-target-option-${item.name}`}
                          onClick={() => handleSelectCandidate(item)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors"
                          style={
                            isPicked
                              ? {
                                  backgroundColor: "var(--accent-soft)",
                                  borderColor: "var(--accent)",
                                  color: "var(--accent)",
                                }
                              : {
                                  backgroundColor: "var(--bg-canvas)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          <span className="font-mono">{item.name}</span>
                          {ports.length > 0 && (
                            <span
                              className="text-[10px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              ({ports.map((p) => p.port).join(",")})
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {availablePorts.length > 0 && (
                <div
                  data-testid="pf-port-chips"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span
                    className="text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    可用端口：
                  </span>
                  {availablePorts.map((p) => {
                    const isPicked = remotePort === String(p.port);
                    return (
                      <button
                        key={p.port}
                        type="button"
                        data-testid={`pf-port-chip-${p.port}`}
                        onClick={() => setRemotePort(String(p.port))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors"
                        style={
                          isPicked
                            ? {
                                backgroundColor: "var(--accent-soft)",
                                borderColor: "var(--accent)",
                                color: "var(--accent)",
                              }
                            : {
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-primary)",
                              }
                        }
                      >
                        <span>{p.port}</span>
                        {p.name && (
                          <span style={{ color: "var(--text-muted)" }}>
                            · {p.name}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {errorText && (
        <div
          className="border-b px-4 py-1.5 text-[11.5px]"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--border-subtle)",
            color: "var(--danger)",
          }}
        >
          {errorText}
        </div>
      )}

      {/* Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        {forwards.length === 0 ? (
          <EmptyState
            icon={<Network className="size-5" />}
            title="暂无活跃 Port-Forward"
            description="点击上方「新建转发」或从 Pod / Service 详情抽屉快捷发起本地端口映射。"
          />
        ) : (
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr
                className="sticky top-0 z-10 border-b text-[11px] font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th className="w-9 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedIds(new Set(forwards.map((f) => f.id)));
                      } else {
                        setSelectedIds(new Set());
                      }
                    }}
                    aria-label="全选 Port-Forward"
                  />
                </th>
                <th className="px-3 py-2">Target</th>
                <th className="px-3 py-2">Namespace</th>
                <th className="px-3 py-2">Local → Remote</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Created</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {forwards.map((pf) => {
                const st = STATUS_STYLE[pf.status] ?? STATUS_STYLE.stopped;
                const isStopping = stoppingIds.has(pf.id);
                const isReconnecting = reconnectingIds.has(pf.id);
                const protocol = protocolsById[pf.id] ?? "http";
                const localUrl = `${protocol}://${pf.localHost || "127.0.0.1"}:${pf.localPort}`;
                const canReconnect =
                  pf.status === "error" || pf.status === "stopped";
                return (
                  <tr
                    key={pf.id}
                    className="navis-row-hover border-b"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(pf.id)}
                        onChange={(e) => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(pf.id);
                            else next.delete(pf.id);
                            return next;
                          });
                        }}
                        aria-label={`选择 ${pf.targetName}`}
                      />
                    </td>
                    <td className="px-3 py-2 font-medium">
                      <span
                        className="mr-1.5 rounded px-1 py-0.5 font-mono text-[10px] uppercase"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {pf.targetType}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleOpenTargetDetail(pf)}
                        className="cursor-pointer text-left underline-offset-2 hover:underline select-text"
                        style={{ color: "var(--accent)" }}
                        title={`查看 ${pf.targetType}/${pf.targetName} 详情`}
                      >
                        {pf.targetName}
                      </button>
                    </td>
                    <td
                      className="px-3 py-2 font-mono text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {pf.namespace}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11.5px]">
                      <span style={{ color: "var(--accent)" }}>
                        {pf.localHost || "127.0.0.1"}:{pf.localPort}
                      </span>
                      <span
                        className="mx-1.5"
                        style={{ color: "var(--text-muted)" }}
                      >
                        →
                      </span>
                      <span style={{ color: "var(--text-primary)" }}>
                        {pf.remotePort}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                        style={{ backgroundColor: st.bg, color: st.fg }}
                        title={pf.error}
                      >
                        {st.label}
                      </span>
                      {pf.error && (
                        <div
                          className="mt-0.5 max-w-[220px] truncate text-[10.5px]"
                          style={{ color: "var(--danger)" }}
                          title={pf.error}
                        >
                          {pf.error}
                        </div>
                      )}
                    </td>
                    <td
                      className="px-3 py-2 text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatShortTime(pf.createdAt)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`pf-protocol-toggle-${pf.id}`}
                          onClick={() =>
                            setProtocolsById((prev) => ({
                              ...prev,
                              [pf.id]: protocol === "http" ? "https" : "http",
                            }))
                          }
                          className="cds-ghost-btn rounded-md border px-1.5 py-1 font-mono text-[10.5px] uppercase"
                          style={{ borderColor: "var(--border-subtle)" }}
                          title={`切换协议 (当前 ${protocol})`}
                          aria-label={`切换协议 ${pf.targetName}`}
                        >
                          {protocol}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenLocalUrl(pf, protocol)}
                          disabled={pf.status !== "active"}
                          className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-40"
                          style={{ borderColor: "var(--border-subtle)" }}
                          title={`打开 ${localUrl}`}
                        >
                          <ExternalLink className="size-3" />
                          <span>打开</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(pf, protocol)}
                          className="cds-ghost-btn flex size-6 items-center justify-center rounded-md"
                          title={`复制 ${localUrl}`}
                          aria-label={`复制地址 ${pf.targetName}`}
                        >
                          {copiedId === pf.id ? (
                            <Check
                              className="size-3"
                              style={{ color: "var(--success)" }}
                            />
                          ) : (
                            <Copy className="size-3" />
                          )}
                        </button>
                        {canReconnect ? (
                          <button
                            type="button"
                            disabled={isReconnecting}
                            onClick={() => void handleReconnect(pf)}
                            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                            style={{
                              borderColor: "var(--border-subtle)",
                              color: "var(--accent)",
                            }}
                            title="重新建立端口转发"
                          >
                            {isReconnecting ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <RotateCcw className="size-3" />
                            )}
                            <span>重连</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleStopOne(pf.id)}
                            disabled={isStopping}
                            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                            style={{
                              borderColor: "var(--border-subtle)",
                              color: "var(--danger)",
                            }}
                            title="停止端口转发"
                          >
                            {isStopping ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Square className="size-3" />
                            )}
                            <span>停止</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* L1: Bulk Stop / Stop All Confirmation Dialog */}
      <ConfirmDialog
        open={confirmStopTarget !== null}
        onClose={() => setConfirmStopTarget(null)}
        onConfirm={handleBulkStopConfirm}
        tone="warning"
        title={
          confirmStopTarget?.mode === "all"
            ? "确认停止全部活跃端口转发？"
            : `确认停止选中的 ${confirmStopTarget?.ids.length ?? 0} 个端口转发？`
        }
        target={{
          cluster: clusterLabel,
          name: `${confirmStopTarget?.ids.length ?? 0} 个端口映射`,
        }}
        impactNote="停止后正在使用这些本地映射端口的客户端连接将会中断。"
        confirmLabel="确认停止"
      />
    </div>
  );
}
