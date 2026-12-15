import type { K8sCompactItem } from "@navis/ipc-contract";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Link2,
  RefreshCw,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { cn, formatFullTime, formatShortTime } from "../../lib/utils";
import {
  getDetailCacheKey,
  type K8sResourceRef,
  useK8sStore,
} from "../../store/useK8sStore";
import {
  Accordion,
  Button,
  IconButton,
  SegmentedControl,
  SplitHandle,
  Tooltip,
} from "../ui";
import {
  doesEventMatchResource,
  getKubectlGetCommand,
  resolveGvrForKind,
} from "./detail/detailHelpers";
import { NetworkDetailSection } from "./detail/NetworkDetailSection";
import { NodeDetailSection } from "./detail/NodeDetailSection";
import { PodDetailSection } from "./detail/PodDetailSection";
import { RelatedResourcesTab } from "./detail/RelatedResourcesTab";
import { StorageConfigDetailSection } from "./detail/StorageConfigDetailSection";
import { WorkloadDetailSection } from "./detail/WorkloadDetailSection";
import { YamlJsonTab } from "./detail/YamlJsonTab";
import { ResourceActionMenu } from "./ResourceActionMenu";
import { ResourceStatusBadge } from "./ResourceStatusBadge";

export interface ResourceDetailDrawerProps {
  tabId: string;
  className?: string;
}

type DrawerViewTab = "overview" | "related" | "yaml" | "events";

const WORKLOAD_KINDS = new Set([
  "deployment",
  "statefulset",
  "daemonset",
  "replicaset",
  "job",
  "cronjob",
]);

export function ResourceDetailDrawer({
  tabId,
  className,
}: ResourceDetailDrawerProps) {
  const isOpen = useK8sStore((s) => Boolean(s.detailDrawerOpenByTab[tabId]));
  const stack = useK8sStore((s) => s.detailDrawersByTab[tabId]);
  const detailItemsCache = useK8sStore((s) => s.detailItemsCache);

  const closeResourceDetail = useK8sStore((s) => s.closeResourceDetail);
  const openResourceDetail = useK8sStore((s) => s.openResourceDetail);
  const navigateDetailBack = useK8sStore((s) => s.navigateDetailBack);
  const navigateDetailForward = useK8sStore((s) => s.navigateDetailForward);
  const refreshResourceDetail = useK8sStore((s) => s.refreshResourceDetail);
  const sendToCoworkDiagnosis = useK8sStore((s) => s.sendToCoworkDiagnosis);
  const clusters = useK8sStore((s) => s.clusters);

  const [drawerWidth, setDrawerWidth] = useState(660);
  const [activeSectionTab, setActiveSectionTab] =
    useState<DrawerViewTab>("overview");
  const [refreshing, setRefreshing] = useState(false);
  const [eventsRefreshSeq, setEventsRefreshSeq] = useState(0);
  const [resourceEvents, setResourceEvents] = useState<K8sCompactItem[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [warningOnlyEvents, setWarningOnlyEvents] = useState(false);
  const [diagnosingEvents, setDiagnosingEvents] = useState(false);
  const [copiedField, setCopiedField] = useState<
    "name" | "kubectl" | "uid" | null
  >(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopy = async (
    field: "name" | "kubectl" | "uid",
    text: string,
  ) => {
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedField(field);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedField((cur) => (cur === field ? null : cur));
      }, 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const activeRef: K8sResourceRef | null =
    stack && stack.index >= 0 ? (stack.items[stack.index] ?? null) : null;

  const item: K8sCompactItem | null = activeRef
    ? (detailItemsCache[getDetailCacheKey(activeRef)] ?? null)
    : null;

  useEffect(() => {
    setActiveSectionTab("overview");
    setWarningOnlyEvents(false);
  }, [activeRef?.clusterId, activeRef?.gvr, activeRef?.name, activeRef?.namespace]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeResourceDetail(tabId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, tabId, closeResourceDetail]);

  const rawObj = useMemo(
    () => (item?.raw ?? {}) as Record<string, unknown>,
    [item],
  );
  const metadata = (rawObj.metadata ?? {}) as Record<string, unknown>;
  const statusObj = (rawObj.status ?? {}) as Record<string, unknown>;

  const resolvedKindForEvents = item?.kind ?? activeRef?.kind ?? "";
  const resolvedUidForEvents = item?.uid ?? activeRef?.uid ?? "";

  useEffect(() => {
    if (!isOpen || !activeRef) {
      setResourceEvents([]);
      return;
    }
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listResources) return;

    let cancelled = false;
    setEventsLoading(true);
    void k8sApi
      .listResources({
        clusterId: activeRef.clusterId,
        gvr: "v1/events",
        namespaces: activeRef.namespace ? [activeRef.namespace] : undefined,
        fieldSelector: `involvedObject.name=${activeRef.name}`,
      })
      .then((allEvents) => {
        if (cancelled) return;
        const matched = (allEvents ?? []).filter((ev) =>
          doesEventMatchResource(
            ev,
            activeRef,
            resolvedKindForEvents,
            resolvedUidForEvents,
          ),
        );
        matched.sort((a, b) => {
          const ta =
            Date.parse(
              String(
                a.summary?.lastTimestamp ??
                  a.summary?.lastSeen ??
                  a.creationTimestamp ??
                  "",
              ),
            ) || 0;
          const tb =
            Date.parse(
              String(
                b.summary?.lastTimestamp ??
                  b.summary?.lastSeen ??
                  b.creationTimestamp ??
                  "",
              ),
            ) || 0;
          return tb - ta;
        });
        setResourceEvents(matched);
      })
      .catch(() => {
        if (!cancelled) setResourceEvents([]);
      })
      .finally(() => {
        if (!cancelled) setEventsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    activeRef?.clusterId,
    activeRef?.gvr,
    activeRef?.name,
    activeRef?.namespace,
    resolvedKindForEvents,
    resolvedUidForEvents,
    eventsRefreshSeq,
  ]);

  const warningEvents = useMemo(
    () =>
      resourceEvents.filter(
        (ev) => ev.status?.toLowerCase() === "warning",
      ),
    [resourceEvents],
  );
  const warningEventsCount = warningEvents.length;

  const visibleEvents = useMemo(
    () => (warningOnlyEvents ? warningEvents : resourceEvents),
    [resourceEvents, warningEvents, warningOnlyEvents],
  );

  if (!isOpen || !activeRef) return null;

  const canGoBack = Boolean(stack && stack.index > 0);
  const canGoForward = Boolean(stack && stack.index < stack.items.length - 1);
  const cluster = clusters.find((c) => c.id === activeRef.clusterId);

  const handleRefresh = async () => {
    setRefreshing(true);
    setEventsRefreshSeq((n) => n + 1);
    await refreshResourceDetail(activeRef);
    setRefreshing(false);
  };

  const drillInto = (ref: K8sResourceRef) => {
    void openResourceDetail(tabId, ref);
  };

  const ownerRefs = Array.isArray(metadata.ownerReferences)
    ? (metadata.ownerReferences as Array<{ kind?: string; name?: string }>)
    : [];
  const conditions = Array.isArray(statusObj.conditions)
    ? (statusObj.conditions as Array<Record<string, unknown>>)
    : [];

  const displayItem: K8sCompactItem = item ?? {
    uid: activeRef.uid ?? "",
    name: activeRef.name,
    namespace: activeRef.namespace,
    kind: activeRef.kind ?? "Resource",
    apiVersion: "",
    gvr: activeRef.gvr,
    creationTimestamp: "",
    labels: {},
    annotations: {},
    status: "Loading",
    summary: {},
    warnings: [],
  };

  const annotationsMap: Record<string, string> =
    Object.keys(displayItem.annotations ?? {}).length > 0
      ? displayItem.annotations
      : ((metadata.annotations as Record<string, string> | undefined) ?? {});
  const annotationEntries = Object.entries(annotationsMap);

  const kindLower = displayItem.kind.toLowerCase();
  const isWorkloadResource = WORKLOAD_KINDS.has(kindLower);
  const isPodResource =
    kindLower === "pod" || activeRef.gvr === "v1/pods";
  const isNetworkResource =
    kindLower === "service" ||
    kindLower === "ingress" ||
    activeRef.gvr === "v1/services" ||
    activeRef.gvr === "networking.k8s.io/v1/ingresses";
  const isNodeResource =
    kindLower === "node" || activeRef.gvr === "v1/nodes";

  const kubectlCmd = getKubectlGetCommand(displayItem);

  const handleDiagnoseEvents = async () => {
    setDiagnosingEvents(true);
    try {
      const eventLines = (warningEvents.length > 0
        ? warningEvents
        : resourceEvents
      )
        .slice(0, 12)
        .map((ev) => {
          const reason =
            typeof ev.summary?.reason === "string" ? ev.summary.reason : "";
          const msg =
            typeof ev.summary?.message === "string"
              ? ev.summary.message
              : ev.name;
          return `[${ev.status || "Normal"}] ${reason ? `${reason}: ` : ""}${msg}`;
        });
      await sendToCoworkDiagnosis({
        clusterId: activeRef.clusterId,
        clusterName: cluster?.alias || cluster?.name,
        gvr: displayItem.gvr,
        kind: displayItem.kind,
        name: displayItem.name,
        namespace: displayItem.namespace,
        warningSummary:
          eventLines.length > 0
            ? eventLines.join("\n")
            : displayItem.warnings.join("\n"),
      });
    } finally {
      setDiagnosingEvents(false);
    }
  };

  return (
    <aside
      data-testid="k8s-detail-drawer"
      className={cn(
        "cds-side-panel-in relative flex h-full shrink-0 flex-col border-l",
        className,
      )}
      style={{
        width: `${drawerWidth}px`,
        maxWidth: "min(65%, calc(100% - 280px))",
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-default)",
      }}
    >
      {/* Left resize sash */}
      <SplitHandle
        orientation="vertical"
        ariaLabel="拖拽调整抽屉宽度"
        onResizeDelta={(delta) =>
          setDrawerWidth((w) => {
            const maxAllowed =
              typeof window !== "undefined"
                ? Math.floor(window.innerWidth * 0.65)
                : 900;
            return Math.max(380, Math.min(maxAllowed, w - delta));
          })
        }
        onReset={() => setDrawerWidth(660)}
        className="absolute top-0 bottom-0 left-0 z-20"
      />

      {/* Drawer Top Bar */}
      <div
        className="flex items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Tooltip content="后退">
            <IconButton
              size="sm"
              variant="ghost"
              disabled={!canGoBack}
              onClick={() => navigateDetailBack(tabId)}
              aria-label="后退"
              icon={<ArrowLeft className="size-4" />}
            />
          </Tooltip>
          <Tooltip content="前进">
            <IconButton
              size="sm"
              variant="ghost"
              disabled={!canGoForward}
              onClick={() => navigateDetailForward(tabId)}
              aria-label="前进"
              icon={<ArrowRight className="size-4" />}
            />
          </Tooltip>

          <div className="ml-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold"
                style={{
                  backgroundColor: "var(--bg-code)",
                  color: "var(--text-secondary)",
                }}
              >
                {displayItem.kind}
              </span>
              <span
                className="truncate text-[13.5px] font-semibold select-text"
                style={{ color: "var(--text-primary)" }}
              >
                {displayItem.name}
              </span>
              <Tooltip content={copiedField === "name" ? "已复制" : "复制名称"}>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label="复制资源名称"
                  onClick={() => void handleCopy("name", displayItem.name)}
                  icon={
                    copiedField === "name" ? (
                      <Check
                        className="size-3"
                        style={{ color: "var(--success)" }}
                      />
                    ) : (
                      <Copy className="size-3" />
                    )
                  }
                />
              </Tooltip>
              <Tooltip
                content={
                  copiedField === "kubectl"
                    ? "已复制命令"
                    : `复制 ${kubectlCmd}`
                }
              >
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label="复制 kubectl 命令"
                  onClick={() => void handleCopy("kubectl", kubectlCmd)}
                  icon={
                    copiedField === "kubectl" ? (
                      <Check
                        className="size-3"
                        style={{ color: "var(--success)" }}
                      />
                    ) : (
                      <Terminal className="size-3" />
                    )
                  }
                />
              </Tooltip>
            </div>
            {displayItem.namespace && (
              <div
                className="text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                Namespace: {displayItem.namespace}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Tooltip content="刷新详情">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="刷新详情"
              onClick={() => void handleRefresh()}
              icon={
                <RefreshCw
                  className={cn("size-3.5", refreshing && "animate-spin")}
                />
              }
            />
          </Tooltip>
          <Tooltip content="关闭详情抽屉" shortcut="Esc">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="关闭详情抽屉"
              onClick={() => closeResourceDetail(tabId)}
              icon={<X className="size-4" />}
            />
          </Tooltip>
        </div>
      </div>

      {/* RBAC-Gated Action Toolbar */}
      <div
        className="border-b px-4 py-2"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <ResourceActionMenu
          clusterId={activeRef.clusterId}
          item={displayItem}
          variant="toolbar"
          onActionComplete={() => void handleRefresh()}
          onDeleted={() => closeResourceDetail(tabId)}
        />
      </div>

      {/* Section Tabs (4 tabs) */}
      <div
        className="flex items-center justify-between gap-2 border-b px-4 py-1.5"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <SegmentedControl
          value={activeSectionTab}
          onChange={setActiveSectionTab}
          options={[
            { value: "overview", label: "概览" },
            { value: "related", label: "关联资源" },
            { value: "yaml", label: "YAML" },
            {
              value: "events",
              label: "事件",
              badge:
                warningEventsCount > 0 ? (
                  <span
                    className="font-semibold"
                    style={{ color: "var(--warning)" }}
                    data-testid="events-warning-badge"
                  >
                    {warningEventsCount}
                  </span>
                ) : undefined,
            },
          ]}
          ariaLabel="详情视图切换"
        />
      </div>

      {/* Drawer Body */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {activeSectionTab === "related" ? (
          <RelatedResourcesTab
            clusterId={activeRef.clusterId}
            item={displayItem}
            onDrillInto={drillInto}
          />
        ) : activeSectionTab === "yaml" ? (
          <YamlJsonTab
            clusterId={activeRef.clusterId}
            item={displayItem}
            rawObj={rawObj}
          />
        ) : activeSectionTab === "events" ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant={warningOnlyEvents ? "primary" : "secondary"}
                  leftIcon={<AlertTriangle className="size-3" />}
                  onClick={() => setWarningOnlyEvents((v) => !v)}
                >
                  仅 Warning ({warningEventsCount})
                </Button>
                <span
                  className="text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  共 {resourceEvents.length} 条事件
                </span>
              </div>
              <Button
                size="xs"
                variant="ai"
                loading={diagnosingEvents}
                leftIcon={<Sparkles className="size-3" />}
                onClick={() => void handleDiagnoseEvents()}
              >
                AI 诊断
              </Button>
            </div>

            {eventsLoading ? (
              <div
                className="text-[12px]"
                style={{ color: "var(--text-muted)" }}
              >
                正在加载关联事件…
              </div>
            ) : visibleEvents.length === 0 ? (
              <div
                className="rounded-xl border p-4 text-center text-[12px]"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                {warningOnlyEvents ? "暂无 Warning 级别事件" : "暂无关联事件"}
              </div>
            ) : (
              <div className="space-y-1.5">
                {visibleEvents.map((ev) => {
                  const reason =
                    typeof ev.summary?.reason === "string"
                      ? ev.summary.reason
                      : "";
                  const message =
                    typeof ev.summary?.message === "string"
                      ? ev.summary.message
                      : ev.name;
                  const count =
                    typeof ev.summary?.count === "number"
                      ? ev.summary.count
                      : 1;
                  const ts =
                    typeof ev.summary?.lastTimestamp === "string"
                      ? ev.summary.lastTimestamp
                      : typeof ev.summary?.lastSeen === "string"
                        ? ev.summary.lastSeen
                        : ev.creationTimestamp;
                  const source =
                    typeof ev.summary?.source === "string"
                      ? ev.summary.source
                      : "";
                  return (
                    <div
                      key={ev.uid || ev.name}
                      className="rounded-lg border p-2.5 text-[11.5px]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <ResourceStatusBadge
                            status={ev.status || "Normal"}
                            compact
                          />
                          {reason && (
                            <span
                              className="font-semibold"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {reason}
                            </span>
                          )}
                          {count > 1 && (
                            <span
                              className="rounded px-1 font-mono text-[10.5px]"
                              style={{
                                backgroundColor: "var(--bg-hover)",
                                color: "var(--text-muted)",
                              }}
                            >
                              ×{count}
                            </span>
                          )}
                        </div>
                        <span
                          className="text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {ts ? formatShortTime(ts) : ""}
                        </span>
                      </div>
                      <div
                        className="mt-1 select-text"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {message}
                      </div>
                      {source && (
                        <div
                          className="mt-0.5 font-mono text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          source: {source}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Metadata & Status */}
            <Accordion title="Metadata & Status" defaultOpen>
              <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-2 pt-1 text-[12px]">
                <dt style={{ color: "var(--text-muted)" }}>Status</dt>
                <dd>
                  <ResourceStatusBadge
                    status={displayItem.status}
                    warnings={displayItem.warnings}
                    onDiagnose={() =>
                      void sendToCoworkDiagnosis({
                        clusterId: activeRef.clusterId,
                        clusterName: cluster?.alias || cluster?.name,
                        gvr: displayItem.gvr,
                        kind: displayItem.kind,
                        name: displayItem.name,
                        namespace: displayItem.namespace,
                        warningSummary: displayItem.warnings.join("\n"),
                      })
                    }
                  />
                </dd>

                <dt style={{ color: "var(--text-muted)" }}>API Version</dt>
                <dd className="font-mono select-text">
                  {displayItem.apiVersion || "—"}
                </dd>

                <dt style={{ color: "var(--text-muted)" }}>Created</dt>
                <dd className="select-text">
                  {displayItem.creationTimestamp
                    ? formatFullTime(displayItem.creationTimestamp)
                    : "—"}
                </dd>

                <dt style={{ color: "var(--text-muted)" }}>UID</dt>
                <dd className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-mono text-[11.5px] select-text">
                    {displayItem.uid || "—"}
                  </span>
                  {displayItem.uid && (
                    <Tooltip
                      content={copiedField === "uid" ? "已复制" : "复制 UID"}
                    >
                      <IconButton
                        size="xs"
                        variant="ghost"
                        aria-label="复制 UID"
                        onClick={() => void handleCopy("uid", displayItem.uid)}
                        icon={
                          copiedField === "uid" ? (
                            <Check
                              className="size-3"
                              style={{ color: "var(--success)" }}
                            />
                          ) : (
                            <Copy className="size-3" />
                          )
                        }
                      />
                    </Tooltip>
                  )}
                </dd>

                {ownerRefs.length > 0 && (
                  <>
                    <dt style={{ color: "var(--text-muted)" }}>Controlled By</dt>
                    <dd className="flex flex-wrap gap-1.5">
                      {ownerRefs.map((owner, idx) => (
                        <button
                          key={`${owner.kind}-${owner.name}-${idx}`}
                          type="button"
                          onClick={() => {
                            if (!owner.kind || !owner.name) return;
                            drillInto({
                              clusterId: activeRef.clusterId,
                              gvr: resolveGvrForKind(owner.kind),
                              name: owner.name,
                              namespace: displayItem.namespace,
                              kind: owner.kind,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11.5px] hover:underline"
                          style={{
                            backgroundColor: "var(--bg-code)",
                            color: "var(--accent)",
                          }}
                        >
                          <Link2 className="size-3" />
                          <span>
                            {owner.kind}/{owner.name}
                          </span>
                        </button>
                      ))}
                    </dd>
                  </>
                )}
              </dl>

              {/* Labels */}
              {Object.keys(displayItem.labels).length > 0 && (
                <div className="mt-3">
                  <div
                    className="mb-1.5 text-[11px] font-semibold uppercase"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Labels
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(displayItem.labels).map(([k, v]) => (
                      <span
                        key={k}
                        className="rounded-md px-2 py-0.5 font-mono text-[11px] select-text"
                        style={{
                          backgroundColor: "var(--bg-code)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {k}={v}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </Accordion>

            {/* Kind-Specific Structured Detail View */}
            {isWorkloadResource ? (
              <WorkloadDetailSection
                clusterId={activeRef.clusterId}
                item={displayItem}
                onDrillInto={drillInto}
                onActionComplete={() => void handleRefresh()}
              />
            ) : isPodResource ? (
              <PodDetailSection
                clusterId={activeRef.clusterId}
                item={displayItem}
                onDrillInto={drillInto}
              />
            ) : isNetworkResource ? (
              <NetworkDetailSection
                clusterId={activeRef.clusterId}
                item={displayItem}
                onDrillInto={drillInto}
              />
            ) : isNodeResource ? (
              <NodeDetailSection
                clusterId={activeRef.clusterId}
                item={displayItem}
              />
            ) : (
              <StorageConfigDetailSection
                tabId={tabId}
                clusterId={activeRef.clusterId}
                item={displayItem}
                onDrillInto={drillInto}
              />
            )}

            {/* Conditions */}
            {conditions.length > 0 && (
              <Accordion
                title="Conditions"
                badge={conditions.length}
                defaultOpen
              >
                <div className="space-y-1.5 pt-1">
                  {conditions.map((cond, idx) => {
                    const condStatus = String(cond.status ?? "Unknown");
                    return (
                      <div
                        key={`${String(cond.type ?? idx)}`}
                        className="rounded-lg border p-2.5 text-[12px]"
                        style={{
                          backgroundColor: "var(--bg-code)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {String(cond.type ?? "")}
                          </span>
                          <ResourceStatusBadge status={condStatus} compact />
                        </div>
                        {Boolean(cond.reason || cond.message) && (
                          <div
                            className="mt-1 text-[11.5px] select-text"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {cond.reason ? `${String(cond.reason)}: ` : ""}
                            {String(cond.message ?? "")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Accordion>
            )}

            {/* Annotations */}
            {annotationEntries.length > 0 && (
              <Accordion title="Annotations" badge={annotationEntries.length}>
                <div className="space-y-1.5 pt-1">
                  {annotationEntries.map(([k, v]) => (
                    <div
                      key={k}
                      className="rounded-lg border px-2.5 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="font-mono font-semibold break-all select-text"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {k}
                      </div>
                      <pre
                        className="mt-0.5 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap break-all select-text"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {String(v)}
                      </pre>
                    </div>
                  ))}
                </div>
              </Accordion>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
