import type { SshMonitorSnapshot } from "@navis/ipc-contract";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui";
import { formatBps, formatBytes, formatUptime } from "./SshSftpHelpers";

function MiniSparkline({
  values,
  color,
  maxOverride,
}: {
  values: number[];
  color: string;
  maxOverride?: number;
}) {
  const width = 220;
  const height = 34;
  if (values.length < 2) {
    return (
      <div
        className="h-[34px] w-full rounded"
        style={{ backgroundColor: "var(--bg-canvas)" }}
      />
    );
  }
  const maxVal = maxOverride ?? Math.max(1, ...values);
  const points = values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * width;
      const y = height - 3 - (Math.min(v, maxVal) / maxVal) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-[34px] w-full rounded"
      style={{ backgroundColor: "var(--bg-canvas)" }}
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

function TopProcessRows({
  items,
}: {
  items: Array<{ key: number; label: string; title: string; value: string }>;
}) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-0.5 pt-0.5">
      {items.map((item) => (
        <div
          key={item.key}
          className="flex items-center justify-between gap-2 font-mono text-[10.5px]"
        >
          <span
            className="truncate"
            style={{ color: "var(--text-secondary)" }}
            title={item.title}
          >
            {item.label}
          </span>
          <span
            className="shrink-0 tabular-nums"
            style={{ color: "var(--text-primary)" }}
          >
            {item.value}
          </span>
        </div>
      ))}
    </div>
  );
}

export function SystemMonitorCard({
  system,
}: {
  system?: SshMonitorSnapshot["system"];
}) {
  const [copiedIp, setCopiedIp] = useState(false);
  if (!system) {
    return (
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        正在采集系统信息…
      </div>
    );
  }
  const primaryIp = system.ipAddresses[0] ?? "—";
  const highLoad = system.cpuCores > 0 && system.loadAvg1 >= system.cpuCores;

  return (
    <div data-testid="monitor-card-system" className="space-y-1.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span style={{ color: "var(--text-muted)" }}>IP 地址</span>
        <span className="flex items-center gap-1 font-mono" style={{ color: "var(--text-primary)" }}>
          <span>{primaryIp}</span>
          {primaryIp !== "—" && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText?.(primaryIp);
                setCopiedIp(true);
                setTimeout(() => setCopiedIp(false), 1200);
              }}
              aria-label="复制 IP"
              className="cds-ghost-btn flex size-4 cursor-pointer items-center justify-center rounded"
            >
              {copiedIp ? (
                <Check className="size-2.5" style={{ color: "var(--success)" }} />
              ) : (
                <Copy className="size-2.5" />
              )}
            </button>
          )}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span style={{ color: "var(--text-muted)" }}>系统 / 内核</span>
        <span
          className="truncate font-mono"
          style={{ color: "var(--text-primary)" }}
          title={`${system.osName ?? ""} ${system.kernel ?? ""}`}
        >
          {system.osName || "Linux"} {system.osVersion ?? ""}
        </span>
      </div>

      {system.kernel && (
        <div className="flex items-center justify-between gap-2">
          <span style={{ color: "var(--text-muted)" }}>Kernel</span>
          <span
            className="truncate font-mono text-[10.5px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {system.kernel}
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <span style={{ color: "var(--text-muted)" }}>运行时间 / 时区</span>
        <span className="font-mono" style={{ color: "var(--text-primary)" }}>
          {formatUptime(system.uptimeSec)}
          {system.timezone ? ` · ${system.timezone}` : ""}
        </span>
      </div>

      <div
        data-testid="monitor-load-average"
        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1"
        style={{
          backgroundColor: highLoad
            ? "var(--warning-soft)"
            : "var(--bg-canvas)",
        }}
      >
        <span
          style={{ color: highLoad ? "var(--warning)" : "var(--text-muted)" }}
        >
          Load Avg ({system.cpuCores || "?"} vCPU)
        </span>
        <span
          className="font-mono font-medium tabular-nums"
          style={{
            color: highLoad ? "var(--warning)" : "var(--text-primary)",
          }}
        >
          {system.loadAvg1.toFixed(2)} / {system.loadAvg5.toFixed(2)} /{" "}
          {system.loadAvg15.toFixed(2)}
        </span>
      </div>
    </div>
  );
}

export function CpuMonitorCard({
  cpu,
  history,
}: {
  cpu?: SshMonitorSnapshot["cpu"];
  history: number[];
}) {
  if (!cpu) {
    return (
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        正在采样 CPU 基线…
      </div>
    );
  }
  const usage = Math.round(cpu.usagePercent * 10) / 10;
  const toneColor =
    usage >= 85
      ? "var(--danger)"
      : usage >= 65
        ? "var(--warning)"
        : "#5B82C4";

  return (
    <div data-testid="monitor-card-cpu" className="space-y-2 text-[11px]">
      <div className="flex items-baseline justify-between gap-2">
        <span
          className="font-mono text-[15px] font-semibold tabular-nums"
          style={{ color: toneColor }}
        >
          {usage.toFixed(1)}%
        </span>
        <span className="font-mono text-[10.5px]" style={{ color: "var(--text-muted)" }}>
          user {(cpu.userPercent ?? 0).toFixed(0)}% · sys{" "}
          {(cpu.systemPercent ?? 0).toFixed(0)}%
        </span>
      </div>

      <MiniSparkline values={history} color={toneColor} maxOverride={100} />

      {cpu.perCorePercent.length > 0 && (
        <div className="grid grid-cols-4 gap-1">
          {cpu.perCorePercent.slice(0, 16).map((pct, idx) => (
            <div key={`core-${idx}`} className="space-y-0.5">
              <div
                className="flex justify-between font-mono text-[9.5px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                <span>C{idx}</span>
                <span>{Math.round(pct)}%</span>
              </div>
              <div
                className="h-1 overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-hover)" }}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.min(100, pct)}%`,
                    backgroundColor: pct >= 85 ? "var(--danger)" : "#5B82C4",
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      <TopProcessRows
        items={cpu.topProcesses.slice(0, 3).map((p) => ({
          key: p.pid,
          label: p.command,
          title: p.command,
          value: `${p.cpuPercent.toFixed(1)}%`,
        }))}
      />
    </div>
  );
}

export function MemoryMonitorCard({
  memory,
}: {
  memory?: SshMonitorSnapshot["memory"];
}) {
  if (!memory) {
    return (
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        正在采集内存与 Swap…
      </div>
    );
  }
  const usedPct =
    memory.totalBytes > 0
      ? Math.min(100, (memory.usedBytes / memory.totalBytes) * 100)
      : memory.usagePercent;
  const cachedPct =
    memory.totalBytes > 0
      ? Math.min(100 - usedPct, (memory.cachedBytes / memory.totalBytes) * 100)
      : 0;
  const swapPct = Math.min(100, memory.swapUsagePercent);

  return (
    <div data-testid="monitor-card-memory" className="space-y-2 text-[11px]">
      <div className="flex items-baseline justify-between gap-2">
        <span
          className="font-mono text-[14px] font-semibold tabular-nums"
          style={{
            color:
              memory.usagePercent >= 90 ? "var(--danger)" : "var(--text-primary)",
          }}
        >
          {memory.usagePercent.toFixed(1)}%
        </span>
        <span
          className="font-mono text-[10.5px] tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          {formatBytes(memory.usedBytes)} / {formatBytes(memory.totalBytes)}
        </span>
      </div>

      {/* Segmented Used + Cached + Free bar */}
      <div
        className="flex h-2 w-full overflow-hidden rounded-full"
        style={{ backgroundColor: "var(--bg-hover)" }}
      >
        <div
          style={{ width: `${usedPct}%`, backgroundColor: "#4B9B7E" }}
          title={`已用 ${formatBytes(memory.usedBytes)}`}
        />
        <div
          style={{ width: `${cachedPct}%`, backgroundColor: "#C68F3C" }}
          title={`缓存 ${formatBytes(memory.cachedBytes)}`}
        />
      </div>

      <div
        className="flex items-center justify-between font-mono text-[10px]"
        style={{ color: "var(--text-muted)" }}
      >
        <span>缓存 {formatBytes(memory.cachedBytes)}</span>
        <span>可用 {formatBytes(memory.availableBytes || memory.freeBytes)}</span>
      </div>

      {/* Swap Bar */}
      <div
        data-testid="monitor-swap-section"
        className="space-y-1 rounded-lg p-2"
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        <div className="flex items-center justify-between font-mono text-[10.5px] tabular-nums">
          <span style={{ color: "var(--text-secondary)" }}>Swap</span>
          <span style={{ color: "var(--text-primary)" }}>
            {memory.swapTotalBytes > 0
              ? `${formatBytes(memory.swapUsedBytes)} / ${formatBytes(memory.swapTotalBytes)} (${swapPct.toFixed(0)}%)`
              : "未启用"}
          </span>
        </div>
        {memory.swapTotalBytes > 0 && (
          <div
            className="h-1.5 overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--bg-hover)" }}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${swapPct}%`,
                backgroundColor: swapPct >= 75 ? "var(--warning)" : "#8B7BB8",
              }}
            />
          </div>
        )}
      </div>

      <TopProcessRows
        items={memory.topProcesses.slice(0, 3).map((p) => ({
          key: p.pid,
          label: p.command,
          title: p.command,
          value: formatBytes(p.rssBytes),
        }))}
      />
    </div>
  );
}

export function NetworkMonitorCard({
  network,
  rxHistory,
  txHistory,
}: {
  network?: SshMonitorSnapshot["network"];
  rxHistory: number[];
  txHistory: number[];
}) {
  if (!network) {
    return (
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        正在采集网络流量…
      </div>
    );
  }
  return (
    <div data-testid="monitor-card-network" className="space-y-2 text-[11px]">
      <div className="grid grid-cols-2 gap-2 font-mono">
        {[
          { label: "↓ 下行 Rx", color: "#4B9B7E", bps: network.rxBps, total: network.rxTotalBytes },
          { label: "↑ 上行 Tx", color: "#5B82C4", bps: network.txBps, total: network.txTotalBytes },
        ].map((item) => (
          <div key={item.label} className="rounded-lg px-2 py-1" style={{ backgroundColor: "var(--bg-canvas)" }}>
            <div className="text-[10px]" style={{ color: item.color }}>{item.label}</div>
            <div className="font-semibold tabular-nums" style={{ color: "var(--text-primary)" }}>
              {formatBps(item.bps)}
            </div>
            <div className="text-[9.5px]" style={{ color: "var(--text-muted)" }}>
              累计 {formatBytes(item.total)}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <MiniSparkline values={rxHistory} color="#4B9B7E" />
        <MiniSparkline values={txHistory} color="#5B82C4" />
      </div>

      {network.interfaces.length > 0 && (
        <div className="space-y-0.5">
          {network.interfaces.slice(0, 4).map((iface) => (
            <div
              key={iface.name}
              className="flex items-center justify-between font-mono text-[10px]"
            >
              <span style={{ color: "var(--text-secondary)" }}>
                {iface.name}
              </span>
              <span style={{ color: "var(--text-muted)" }}>
                ↓{formatBps(iface.rxBps)} ↑{formatBps(iface.txBps)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DiskMonitorCard({
  disk,
}: {
  disk?: SshMonitorSnapshot["disk"];
}) {
  if (!disk) {
    return (
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        正在采集磁盘挂载与 I/O…
      </div>
    );
  }
  return (
    <div data-testid="monitor-card-disk" className="space-y-2 text-[11px]">
      <div
        className="flex items-center justify-between font-mono text-[10.5px]"
        style={{ color: "var(--text-muted)" }}
      >
        <span>读 {formatBps(disk.readBps)}</span>
        <span>写 {formatBps(disk.writeBps)}</span>
      </div>
      <div className="space-y-1.5">
        {disk.mounts.map((m) => {
          const pct = Math.min(100, m.usagePercent);
          const color =
            pct >= 95
              ? "var(--danger)"
              : pct >= 85
                ? "var(--warning)"
                : "#4A98A0";
          return (
            <div key={m.mountPoint} className="space-y-0.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10.5px]">
                <span
                  className="truncate"
                  style={{ color: "var(--text-primary)" }}
                  title={`${m.device} (${m.fsType ?? ""})`}
                >
                  {m.mountPoint}
                </span>
                <span
                  className="shrink-0 tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {formatBytes(m.usedBytes)} / {formatBytes(m.totalBytes)} (
                  {Math.round(pct)}%)
                </span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full"
                style={{ backgroundColor: "var(--bg-hover)" }}
              >
                <div
                  className="h-full rounded-full"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GpuMonitorCard({ gpu }: { gpu: NonNullable<SshMonitorSnapshot["gpu"]> }) {
  return (
    <div data-testid="monitor-card-gpu" className="space-y-2 text-[11px]">
      {gpu.devices.map((dev) => {
        const vramPct =
          dev.memoryTotalBytes > 0
            ? Math.min(100, (dev.memoryUsedBytes / dev.memoryTotalBytes) * 100)
            : 0;
        return (
          <div
            key={dev.index}
            className="space-y-1 rounded-lg p-2"
            style={{ backgroundColor: "var(--bg-canvas)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="truncate font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                GPU {dev.index} · {dev.name}
              </span>
              <span
                className="font-mono tabular-nums"
                style={{ color: "var(--accent)" }}
              >
                {Math.round(dev.utilizationPercent)}%
              </span>
            </div>
            <div
              className="flex items-center justify-between font-mono text-[10px]"
              style={{ color: "var(--text-muted)" }}
            >
              <span>
                VRAM {formatBytes(dev.memoryUsedBytes)} /{" "}
                {formatBytes(dev.memoryTotalBytes)} ({Math.round(vramPct)}%)
              </span>
              <span>
                {dev.temperatureC !== undefined ? `${dev.temperatureC}°C` : ""}
                {dev.powerWatts !== undefined
                  ? ` · ${Math.round(dev.powerWatts)}W`
                  : ""}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ProcessesMonitorCard({
  processes,
  onOpenModal,
}: {
  processes?: SshMonitorSnapshot["processes"];
  onOpenModal: () => void;
}) {
  return (
    <div data-testid="monitor-card-processes" className="space-y-2 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span
          className="font-mono text-[10.5px]"
          style={{ color: "var(--text-muted)" }}
        >
          总计 {processes?.total ?? 0} · 运行 {processes?.running ?? 0}
        </span>
        <Button
          variant="secondary"
          size="xs"
          rightIcon={<ExternalLink className="size-3" />}
          onClick={onOpenModal}
          data-testid="monitor-open-processes-btn"
        >
          进程管理
        </Button>
      </div>
      <TopProcessRows
        items={(processes?.top ?? []).slice(0, 5).map((p) => ({
          key: p.pid,
          label: `[${p.pid}] ${p.command}`,
          title: p.command,
          value: `${p.cpuPercent.toFixed(1)}%`,
        }))}
      />
    </div>
  );
}
