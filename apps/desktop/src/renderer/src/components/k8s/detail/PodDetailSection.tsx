import type { K8sCompactItem } from "@navis/ipc-contract";
import {
  Cable,
  Link2,
  ScrollText,
  Shield,
  Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { type K8sResourceRef, useK8sStore } from "../../../store/useK8sStore";
import { Accordion, Button } from "../../ui";
import { isRbacVerbAllowed } from "../ResourceActionMenu";
import { ResourceMetricsChart } from "../ResourceMetricsChart";
import { ResourceStatusBadge } from "../ResourceStatusBadge";
import {
  asBoolean,
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  extractEnvInfo,
  extractPodSpecData,
  formatProbeSummary,
} from "./detailHelpers";

export interface PodDetailSectionProps {
  clusterId: string;
  item: K8sCompactItem;
  onDrillInto: (ref: K8sResourceRef) => void;
}

interface ContainerRuntimeSummary {
  ready: boolean;
  restartCount: number;
  stateLabel: string;
  stateDetail?: string;
  lastTerminatedReason?: string;
  lastTerminatedExitCode?: number;
}

function parseContainerRuntimeStatus(
  st: Record<string, unknown> | undefined,
): ContainerRuntimeSummary | null {
  if (!st) return null;
  const ready = asBoolean(st.ready) ?? false;
  const restartCount = asNumber(st.restartCount) ?? 0;

  const stateObj = asRecord(st.state);
  let stateLabel = "Unknown";
  let stateDetail: string | undefined;

  if (stateObj?.running) {
    stateLabel = "Running";
    const running = asRecord(stateObj.running);
    if (running?.startedAt) {
      stateDetail = `started ${String(running.startedAt)}`;
    }
  } else if (stateObj?.waiting) {
    const w = asRecord(stateObj.waiting);
    stateLabel = asString(w?.reason) || "Waiting";
    stateDetail = asString(w?.message);
  } else if (stateObj?.terminated) {
    const t = asRecord(stateObj.terminated);
    const reason = asString(t?.reason) || "Terminated";
    const exitCode = asNumber(t?.exitCode);
    stateLabel =
      exitCode !== undefined ? `${reason} (exit ${exitCode})` : reason;
    stateDetail = asString(t?.message);
  }

  const lastStateObj = asRecord(st.lastState);
  const lastTerm = asRecord(lastStateObj?.terminated);
  const lastTerminatedReason = asString(lastTerm?.reason);
  const lastTerminatedExitCode = asNumber(lastTerm?.exitCode);

  return {
    ready,
    restartCount,
    stateLabel,
    stateDetail,
    lastTerminatedReason,
    lastTerminatedExitCode,
  };
}

export function PodDetailSection({
  clusterId,
  item,
  onDrillInto,
}: PodDetailSectionProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const openDockTab = useK8sStore((s) => s.openDockTab);
  const startPortForward = useK8sStore((s) => s.startPortForward);

  const [forwardingPort, setForwardingPort] = useState<number | null>(null);

  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec);
  const statusObj = asRecord(rawObj.status) ?? {};
  const podData = useMemo(() => extractPodSpecData(spec), [spec]);

  const canLogs = isRbacVerbAllowed(capabilities, "v1/pods/log", "get");
  const canExec = isRbacVerbAllowed(capabilities, "v1/pods/exec", "create");
  const canPortForward = isRbacVerbAllowed(
    capabilities,
    "v1/pods/portforward",
    "create",
  );

  const statusByContainer = useMemo(() => {
    const map = new Map<string, Record<string, unknown>>();
    for (const st of [
      ...asRecordArray(statusObj.containerStatuses),
      ...asRecordArray(statusObj.initContainerStatuses),
      ...asRecordArray(statusObj.ephemeralContainerStatuses),
    ]) {
      const name = asString(st.name);
      if (name) map.set(name, st);
    }
    return map;
  }, [
    statusObj.containerStatuses,
    statusObj.initContainerStatuses,
    statusObj.ephemeralContainerStatuses,
  ]);

  const allContainers = [
    ...podData.initContainers.map((c) => ({ c, role: "init" as const })),
    ...podData.containers.map((c) => ({ c, role: "main" as const })),
    ...podData.ephemeralContainers.map((c) => ({
      c,
      role: "ephemeral" as const,
    })),
  ];

  // Collect all container ports for Port-Forward table
  const allContainerPorts = useMemo(() => {
    const list: Array<{
      containerName: string;
      name?: string;
      containerPort: number;
      protocol: string;
    }> = [];
    for (const { c } of allContainers) {
      const cName = asString(c.name) ?? "";
      for (const p of asRecordArray(c.ports)) {
        const portNum = asNumber(p.containerPort);
        if (portNum !== undefined) {
          list.push({
            containerName: cName,
            name: asString(p.name),
            containerPort: portNum,
            protocol: asString(p.protocol) ?? "TCP",
          });
        }
      }
    }
    return list;
  }, [allContainers]);

  const podIP =
    asString(statusObj.podIP) ?? asString(item.summary?.podIP);
  const hostIP =
    asString(statusObj.hostIP) ?? asString(item.summary?.hostIP);
  const qosClass =
    asString(statusObj.qosClass) ?? asString(item.summary?.qosClass);
  const nodeName = podData.nodeName ?? asString(item.summary?.nodeName);
  const serviceAccountName = podData.serviceAccountName;

  const handleQuickPortForward = async (port: number) => {
    setForwardingPort(port);
    try {
      await startPortForward({
        clusterId,
        namespace: item.namespace ?? "default",
        targetType: "pod",
        targetName: item.name,
        remotePort: port,
        localPort: 0,
      });
    } finally {
      setForwardingPort(null);
    }
  };

  return (
    <div className="space-y-3">
      {/* Pod Runtime Metadata */}
      <Accordion title="Pod 运行信息与调度" defaultOpen>
        <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-2 pt-1 text-[12px]">
          <dt style={{ color: "var(--text-muted)" }}>Pod IP</dt>
          <dd className="font-mono select-text">{podIP || "—"}</dd>

          <dt style={{ color: "var(--text-muted)" }}>Host IP</dt>
          <dd className="font-mono select-text">{hostIP || "—"}</dd>

          <dt style={{ color: "var(--text-muted)" }}>QoS Class</dt>
          <dd className="font-mono">{qosClass || "—"}</dd>

          <dt style={{ color: "var(--text-muted)" }}>Restart Policy</dt>
          <dd className="font-mono">{podData.restartPolicy || "—"}</dd>

          {podData.priorityClassName && (
            <>
              <dt style={{ color: "var(--text-muted)" }}>Priority Class</dt>
              <dd className="font-mono">{podData.priorityClassName}</dd>
            </>
          )}

          {nodeName && (
            <>
              <dt style={{ color: "var(--text-muted)" }}>Node</dt>
              <dd>
                <button
                  type="button"
                  onClick={() =>
                    onDrillInto({
                      clusterId,
                      gvr: "v1/nodes",
                      name: nodeName,
                      kind: "Node",
                    })
                  }
                  className="inline-flex items-center gap-1 font-mono hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  <Link2 className="size-3" />
                  <span>{nodeName}</span>
                </button>
              </dd>
            </>
          )}

          {serviceAccountName && (
            <>
              <dt style={{ color: "var(--text-muted)" }}>ServiceAccount</dt>
              <dd>
                <button
                  type="button"
                  onClick={() =>
                    onDrillInto({
                      clusterId,
                      gvr: "v1/serviceaccounts",
                      name: serviceAccountName,
                      namespace: item.namespace,
                      kind: "ServiceAccount",
                    })
                  }
                  className="inline-flex items-center gap-1 font-mono hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  <Link2 className="size-3" />
                  <span>{serviceAccountName}</span>
                </button>
              </dd>
            </>
          )}
        </dl>
      </Accordion>

      {/* Metrics */}
      <Accordion title="资源监控 (Metrics)" defaultOpen>
        <div className="pt-1">
          <ResourceMetricsChart
            clusterId={clusterId}
            scope="pod"
            namespace={item.namespace}
            targetName={item.name}
            compact
          />
        </div>
      </Accordion>

      {/* Container Ports & 1-click Port-Forward */}
      {allContainerPorts.length > 0 && (
        <Accordion
          title="容器端口 (Ports)"
          badge={allContainerPorts.length}
          defaultOpen
        >
          <div className="overflow-x-auto pt-1">
            <table className="w-full border-collapse text-left text-[11.5px]">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  <th className="py-1.5 pr-2 font-medium">容器</th>
                  <th className="py-1.5 pr-2 font-medium">端口名称</th>
                  <th className="py-1.5 pr-2 font-medium">端口 / 协议</th>
                  <th className="py-1.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {allContainerPorts.map((p, idx) => (
                  <tr
                    key={`${p.containerName}-${p.containerPort}-${idx}`}
                    className="border-b last:border-b-0"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <td className="py-1.5 pr-2 font-mono">{p.containerName}</td>
                    <td
                      className="py-1.5 pr-2 font-mono"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {p.name || "—"}
                    </td>
                    <td className="py-1.5 pr-2 font-mono tabular-nums">
                      {p.containerPort}/{p.protocol}
                    </td>
                    <td className="py-1.5 text-right">
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={!canPortForward || forwardingPort === p.containerPort}
                        loading={forwardingPort === p.containerPort}
                        leftIcon={<Cable className="size-3" />}
                        onClick={() => void handleQuickPortForward(p.containerPort)}
                      >
                        Port-Forward
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Accordion>
      )}

      {/* Containers & Runtime Status */}
      {allContainers.length > 0 && (
        <Accordion
          title="容器状态与规格 (Containers)"
          badge={allContainers.length}
          defaultOpen
        >
          <div className="space-y-2.5 pt-1">
            {allContainers.map(({ c, role }, idx) => {
              const cName = asString(c.name) ?? `container-${idx}`;
              const cImage = asString(c.image) ?? "";
              const runtime = parseContainerRuntimeStatus(
                statusByContainer.get(cName),
              );
              const resources = asRecord(c.resources);
              const req = asRecord(resources?.requests);
              const lim = asRecord(resources?.limits);
              const envList = asRecordArray(c.env);
              const volumeMounts = asRecordArray(c.volumeMounts);
              const command = Array.isArray(c.command)
                ? c.command.map((x) => String(x))
                : [];
              const args = Array.isArray(c.args)
                ? c.args.map((x) => String(x))
                : [];

              const probes: Array<{
                label: string;
                data: Record<string, unknown>;
              }> = [];
              const liveness = asRecord(c.livenessProbe);
              if (liveness) probes.push({ label: "Liveness", data: liveness });
              const readiness = asRecord(c.readinessProbe);
              if (readiness)
                probes.push({ label: "Readiness", data: readiness });
              const startup = asRecord(c.startupProbe);
              if (startup) probes.push({ label: "Startup", data: startup });

              return (
                <div
                  key={`${role}-${cName}`}
                  className="rounded-lg border p-3 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {cName}
                      </span>
                      {role !== "main" && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--text-muted)",
                          }}
                        >
                          {role}
                        </span>
                      )}
                      {runtime && (
                        <>
                          <ResourceStatusBadge
                            status={runtime.stateLabel}
                            compact
                          />
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: runtime.ready
                                ? "var(--success-soft)"
                                : "var(--warning-soft)",
                              color: runtime.ready
                                ? "var(--success)"
                                : "var(--warning)",
                            }}
                          >
                            {runtime.ready ? "Ready" : "NotReady"}
                          </span>
                          <span
                            className="font-mono text-[10.5px] tabular-nums"
                            style={{
                              color:
                                runtime.restartCount > 0
                                  ? "var(--warning)"
                                  : "var(--text-muted)",
                            }}
                          >
                            Restarts: {runtime.restartCount}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!canLogs}
                        onClick={() =>
                          openDockTab({
                            type: "pod-logs",
                            clusterId,
                            title: `Logs: ${item.name}`,
                            namespace: item.namespace ?? "default",
                            pod: item.name,
                            containers: [cName],
                          })
                        }
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] disabled:opacity-45"
                      >
                        <ScrollText className="size-3" />
                        <span>Logs</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canExec}
                        onClick={() =>
                          openDockTab({
                            type: "pod-exec",
                            clusterId,
                            title: `Exec: ${item.name}/${cName}`,
                            namespace: item.namespace ?? "default",
                            pod: item.name,
                            container: cName,
                          })
                        }
                        className="cds-ghost-btn inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] disabled:opacity-45"
                      >
                        <Terminal className="size-3" />
                        <span>Shell</span>
                      </button>
                    </div>
                  </div>

                  {/* LastState Terminated Warning (e.g. OOMKilled) */}
                  {runtime?.lastTerminatedReason && (
                    <div
                      className="mt-1.5 rounded px-2 py-1 text-[11px]"
                      style={{
                        backgroundColor: "var(--danger-soft)",
                        color: "var(--danger)",
                      }}
                    >
                      上次退出原因: {runtime.lastTerminatedReason}
                      {runtime.lastTerminatedExitCode !== undefined
                        ? ` (exit ${runtime.lastTerminatedExitCode})`
                        : ""}
                    </div>
                  )}

                  {runtime?.stateDetail &&
                    runtime.stateLabel !== "Running" && (
                      <div
                        className="mt-1 text-[11px] select-text"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {runtime.stateDetail}
                      </div>
                    )}

                  <div
                    className="mt-1.5 font-mono text-[11.5px] break-all select-text"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {cImage}
                  </div>

                  {/* Resources */}
                  {(req || lim) && (
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                      <div
                        className="rounded px-2 py-1"
                        style={{ backgroundColor: "var(--bg-elevated)" }}
                      >
                        <div
                          className="text-[10px] uppercase"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Requests
                        </div>
                        <div className="font-mono">
                          CPU: {String(req?.cpu ?? "—")} · Mem:{" "}
                          {String(req?.memory ?? "—")}
                        </div>
                      </div>
                      <div
                        className="rounded px-2 py-1"
                        style={{ backgroundColor: "var(--bg-elevated)" }}
                      >
                        <div
                          className="text-[10px] uppercase"
                          style={{ color: "var(--text-muted)" }}
                        >
                          Limits
                        </div>
                        <div className="font-mono">
                          CPU: {String(lim?.cpu ?? "—")} · Mem:{" "}
                          {String(lim?.memory ?? "—")}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Command / Args */}
                  {(command.length > 0 || args.length > 0) && (
                    <div
                      className="mt-2 rounded px-2 py-1 font-mono text-[11px] break-all select-text"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {command.length > 0 && (
                        <div>command: {command.join(" ")}</div>
                      )}
                      {args.length > 0 && <div>args: {args.join(" ")}</div>}
                    </div>
                  )}

                  {/* Probes */}
                  {probes.length > 0 && (
                    <div className="mt-2 space-y-1">
                      <div
                        className="text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Probes
                      </div>
                      {probes.map((p) => (
                        <div
                          key={p.label}
                          className="flex items-start gap-2 text-[11px]"
                        >
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 font-medium"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--accent)",
                            }}
                          >
                            {p.label}
                          </span>
                          <span
                            className="font-mono break-all select-text"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {formatProbeSummary(p.data)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Env */}
                  {envList.length > 0 && (
                    <div className="mt-2">
                      <div
                        className="mb-1 text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Env ({envList.length})
                      </div>
                      <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                        {envList.map((env, eIdx) => {
                          const envName = String(env.name ?? `ENV_${eIdx}`);
                          const info = extractEnvInfo(env);
                          return (
                            <div
                              key={`${envName}-${eIdx}`}
                              className="flex items-baseline justify-between gap-2 rounded px-1.5 py-0.5 font-mono text-[11px]"
                              style={{
                                backgroundColor: "var(--bg-elevated)",
                              }}
                            >
                              <span
                                className="shrink-0 font-semibold select-text"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {envName}
                              </span>
                              {info.refKind && info.refName ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onDrillInto({
                                      clusterId,
                                      gvr:
                                        info.refKind === "Secret"
                                          ? "v1/secrets"
                                          : "v1/configmaps",
                                      name: info.refName!,
                                      namespace: item.namespace,
                                      kind: info.refKind,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 truncate hover:underline"
                                  style={{ color: "var(--accent)" }}
                                  title={info.text}
                                >
                                  <Link2 className="size-3 shrink-0" />
                                  <span className="truncate">{info.text}</span>
                                </button>
                              ) : (
                                <span
                                  className="truncate select-text"
                                  style={{ color: "var(--text-secondary)" }}
                                  title={info.text}
                                >
                                  {info.text}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* VolumeMounts */}
                  {volumeMounts.length > 0 && (
                    <div className="mt-2">
                      <div
                        className="mb-1 text-[10.5px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Volume Mounts ({volumeMounts.length})
                      </div>
                      <div className="space-y-1">
                        {volumeMounts.map((vm, vmIdx) => (
                          <div
                            key={`${String(vm.name)}-${vmIdx}`}
                            className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 font-mono text-[11px]"
                            style={{ backgroundColor: "var(--bg-elevated)" }}
                          >
                            <span style={{ color: "var(--text-primary)" }}>
                              {String(vm.name ?? "")}
                            </span>
                            <span
                              className="truncate"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {String(vm.mountPath ?? "")}
                              {vm.readOnly ? " (ro)" : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Accordion>
      )}

      {/* Volumes */}
      {podData.volumes.length > 0 && (
        <Accordion title="Volumes" badge={podData.volumes.length}>
          <div className="space-y-1.5 pt-1 text-[12px]">
            {podData.volumes.map((v, idx) => {
              const vName = asString(v.name) ?? `vol-${idx}`;
              const pvc = asRecord(v.persistentVolumeClaim);
              const cm = asRecord(v.configMap);
              const secret = asRecord(v.secret);
              const claimName = asString(pvc?.claimName);
              const cmName = asString(cm?.name);
              const secretName = asString(secret?.secretName);

              return (
                <div
                  key={vName}
                  className="flex items-center justify-between rounded-lg border px-3 py-2"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <span className="font-mono font-medium">{vName}</span>
                  {claimName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/persistentvolumeclaims",
                          name: claimName,
                          namespace: item.namespace,
                          kind: "PersistentVolumeClaim",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>PVC/{claimName}</span>
                    </button>
                  ) : cmName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/configmaps",
                          name: cmName,
                          namespace: item.namespace,
                          kind: "ConfigMap",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>ConfigMap/{cmName}</span>
                    </button>
                  ) : secretName ? (
                    <button
                      type="button"
                      onClick={() =>
                        onDrillInto({
                          clusterId,
                          gvr: "v1/secrets",
                          name: secretName,
                          namespace: item.namespace,
                          kind: "Secret",
                        })
                      }
                      className="inline-flex items-center gap-1 font-mono hover:underline"
                      style={{ color: "var(--accent)" }}
                    >
                      <Link2 className="size-3" />
                      <span>Secret/{secretName}</span>
                    </button>
                  ) : (
                    <span style={{ color: "var(--text-muted)" }}>
                      {Object.keys(v)
                        .filter((k) => k !== "name")
                        .join(", ")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </Accordion>
      )}

      {/* NodeSelector & Tolerations */}
      {(Object.keys(podData.nodeSelector).length > 0 ||
        podData.tolerations.length > 0) && (
        <Accordion
          title="调度约束 (NodeSelector & Tolerations)"
          icon={<Shield className="size-3.5" />}
        >
          <div className="space-y-2 pt-1 text-[12px]">
            {Object.keys(podData.nodeSelector).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(podData.nodeSelector).map(([k, v]) => (
                  <span
                    key={k}
                    className="rounded px-2 py-0.5 font-mono text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {k}={v}
                  </span>
                ))}
              </div>
            )}
            {podData.tolerations.length > 0 && (
              <div className="space-y-1">
                {podData.tolerations.map((tol, idx) => (
                  <div
                    key={idx}
                    className="rounded px-2 py-1 font-mono text-[11px]"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {asString(tol.key) ?? "*"} {asString(tol.operator) ?? "Equal"}{" "}
                    {asString(tol.value) ?? ""}{" "}
                    {tol.effect ? `:${String(tol.effect)}` : ""}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Accordion>
      )}
    </div>
  );
}
