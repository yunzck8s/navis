import type { K8sCompactItem } from "@navis/ipc-contract";
import { Cpu, Server, ShieldAlert } from "lucide-react";
import { useMemo } from "react";
import { Accordion } from "../../ui";
import { ResourceMetricsChart } from "../ResourceMetricsChart";
import {
  asBoolean,
  asRecord,
  asRecordArray,
  asString,
  formatCpuCores,
  formatQuantityBytes,
  parseCpuCores,
  parseMemoryBytes,
} from "./detailHelpers";

export interface NodeDetailSectionProps {
  clusterId: string;
  item: K8sCompactItem;
}

interface CapacityBarRow {
  label: string;
  allocatableLabel: string;
  capacityLabel: string;
  pct: number;
}

export function NodeDetailSection({ clusterId, item }: NodeDetailSectionProps) {
  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec) ?? {};
  const statusObj = asRecord(rawObj.status) ?? {};
  const nodeInfo = asRecord(statusObj.nodeInfo) ?? {};
  const capacity = asRecord(statusObj.capacity) ?? {};
  const allocatable = asRecord(statusObj.allocatable) ?? {};
  const addresses = asRecordArray(statusObj.addresses);
  const taints = asRecordArray(spec.taints);

  const podCIDR = asString(spec.podCIDR);
  const podCIDRs = Array.isArray(spec.podCIDRs)
    ? spec.podCIDRs.map((c) => String(c))
    : [];
  const unschedulable =
    asBoolean(spec.unschedulable) ??
    item.status.toLowerCase().includes("schedulingdisabled");

  const capacityRows = useMemo<CapacityBarRow[]>(() => {
    const rows: CapacityBarRow[] = [];

    const cpuCap = parseCpuCores(capacity.cpu);
    const cpuAlloc = parseCpuCores(allocatable.cpu);
    if (cpuCap !== null || cpuAlloc !== null) {
      const cap = cpuCap ?? cpuAlloc ?? 0;
      const alloc = cpuAlloc ?? cpuCap ?? 0;
      const pct = cap > 0 ? Math.min(100, Math.round((alloc / cap) * 100)) : 0;
      rows.push({
        label: "CPU",
        allocatableLabel: formatCpuCores(alloc),
        capacityLabel: formatCpuCores(cap),
        pct,
      });
    }

    const memCap = parseMemoryBytes(capacity.memory);
    const memAlloc = parseMemoryBytes(allocatable.memory);
    if (memCap !== null || memAlloc !== null) {
      const cap = memCap ?? memAlloc ?? 0;
      const alloc = memAlloc ?? memCap ?? 0;
      const pct = cap > 0 ? Math.min(100, Math.round((alloc / cap) * 100)) : 0;
      rows.push({
        label: "Memory",
        allocatableLabel: formatQuantityBytes(allocatable.memory ?? cap),
        capacityLabel: formatQuantityBytes(capacity.memory ?? alloc),
        pct,
      });
    }

    const podsCap = Number(capacity.pods);
    const podsAlloc = Number(allocatable.pods);
    if (Number.isFinite(podsCap) || Number.isFinite(podsAlloc)) {
      const cap = Number.isFinite(podsCap) ? podsCap : podsAlloc;
      const alloc = Number.isFinite(podsAlloc) ? podsAlloc : podsCap;
      const pct = cap > 0 ? Math.min(100, Math.round((alloc / cap) * 100)) : 0;
      rows.push({
        label: "Pods",
        allocatableLabel: String(alloc),
        capacityLabel: String(cap),
        pct,
      });
    }

    const ephCap = parseMemoryBytes(capacity["ephemeral-storage"]);
    const ephAlloc = parseMemoryBytes(allocatable["ephemeral-storage"]);
    if (ephCap !== null || ephAlloc !== null) {
      const cap = ephCap ?? ephAlloc ?? 0;
      const alloc = ephAlloc ?? ephCap ?? 0;
      const pct = cap > 0 ? Math.min(100, Math.round((alloc / cap) * 100)) : 0;
      rows.push({
        label: "Ephemeral Storage",
        allocatableLabel: formatQuantityBytes(
          allocatable["ephemeral-storage"] ?? cap,
        ),
        capacityLabel: formatQuantityBytes(
          capacity["ephemeral-storage"] ?? alloc,
        ),
        pct,
      });
    }

    return rows;
  }, [allocatable, capacity]);

  return (
    <div className="space-y-3">
      {/* Node System Info & Scheduling */}
      <Accordion
        title="节点系统信息 (System Info)"
        icon={<Server className="size-3.5" />}
        defaultOpen
      >
        <div className="space-y-2.5 pt-1">
          <dl className="grid grid-cols-[145px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
            <dt style={{ color: "var(--text-muted)" }}>调度状态</dt>
            <dd>
              <span
                className="inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: unschedulable
                    ? "var(--warning-soft)"
                    : "var(--success-soft)",
                  color: unschedulable ? "var(--warning)" : "var(--success)",
                }}
              >
                {unschedulable ? "不可调度 (Unschedulable)" : "可调度 (Schedulable)"}
              </span>
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>Kubelet Version</dt>
            <dd className="font-mono select-text">
              {asString(nodeInfo.kubeletVersion) || "—"}
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>Container Runtime</dt>
            <dd className="font-mono select-text">
              {asString(nodeInfo.containerRuntimeVersion) || "—"}
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>OS Image</dt>
            <dd className="select-text">
              {asString(nodeInfo.osImage) || "—"}
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>Kernel Version</dt>
            <dd className="font-mono select-text">
              {asString(nodeInfo.kernelVersion) || "—"}
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>Architecture</dt>
            <dd className="font-mono">
              {asString(nodeInfo.architecture) || "—"}
            </dd>

            <dt style={{ color: "var(--text-muted)" }}>Pod CIDR</dt>
            <dd className="font-mono select-text">
              {podCIDRs.length > 0 ? podCIDRs.join(", ") : podCIDR || "—"}
            </dd>
          </dl>

          {/* Addresses */}
          {addresses.length > 0 && (
            <div>
              <div
                className="mb-1 text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Addresses
              </div>
              <div className="flex flex-wrap gap-1.5">
                {addresses.map((addr, idx) => (
                  <span
                    key={`${asString(addr.type)}-${idx}`}
                    className="rounded-md px-2 py-0.5 font-mono text-[11px] select-text"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {asString(addr.type)}: {asString(addr.address)}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Taints */}
          {taints.length > 0 && (
            <div>
              <div
                className="mb-1 flex items-center gap-1 text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                <ShieldAlert className="size-3" />
                <span>Taints ({taints.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {taints.map((t, idx) => {
                  const key = asString(t.key) ?? "";
                  const val = asString(t.value);
                  const eff = asString(t.effect) ?? "";
                  const text = val ? `${key}=${val}:${eff}` : `${key}:${eff}`;
                  return (
                    <span
                      key={`${text}-${idx}`}
                      className="rounded-md px-2 py-0.5 font-mono text-[11px] select-text"
                      style={{
                        backgroundColor: "var(--warning-soft)",
                        color: "var(--warning)",
                      }}
                    >
                      {text}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </Accordion>

      {/* Capacity vs Allocatable */}
      {capacityRows.length > 0 && (
        <Accordion
          title="Capacity vs Allocatable"
          icon={<Cpu className="size-3.5" />}
          defaultOpen
        >
          <div className="space-y-2.5 pt-1">
            {capacityRows.map((row) => (
              <div key={row.label} className="space-y-1">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span
                    className="font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {row.label}
                  </span>
                  <span
                    className="font-mono tabular-nums"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {row.allocatableLabel} / {row.capacityLabel} ({row.pct}%)
                  </span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full"
                  style={{ backgroundColor: "var(--bg-active)" }}
                >
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${row.pct}%`,
                      backgroundColor: "var(--accent)",
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Accordion>
      )}

      {/* Metrics */}
      <Accordion title="资源监控 (Metrics)" defaultOpen>
        <div className="pt-1">
          <ResourceMetricsChart
            clusterId={clusterId}
            scope="node"
            targetName={item.name}
            compact
          />
        </div>
      </Accordion>
    </div>
  );
}
