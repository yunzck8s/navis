import type {
  SshMonitorSection,
  SshMonitorSnapshot,
} from "@navis/ipc-contract";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cpu,
  HardDrive,
  ListTree,
  MemoryStick,
  Network,
  RotateCw,
  Server,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type SshMonitorStatusEvent,
  sshWsClient,
} from "../../lib/sshWsClient";
import { useSshStore } from "../../store/useSshStore";
import { Button, IconButton, Popover } from "../ui";
import {
  CpuMonitorCard,
  DiskMonitorCard,
  GpuMonitorCard,
  MemoryMonitorCard,
  NetworkMonitorCard,
  ProcessesMonitorCard,
  SystemMonitorCard,
} from "./SshMonitorCards";
import { openProcessManagerModal } from "./sshUiEvents";

const MONITOR_LAYOUT_KEY = "navis.ssh.monitorLayout.v1";

const DEFAULT_ORDER: SshMonitorSection[] = [
  "system",
  "cpu",
  "memory",
  "network",
  "disk",
  "gpu",
  "processes",
];

const CARD_META: Record<
  SshMonitorSection,
  { label: string; icon: typeof Server }
> = {
  system: { label: "系统信息", icon: Server },
  cpu: { label: "CPU", icon: Cpu },
  memory: { label: "内存与 Swap", icon: MemoryStick },
  network: { label: "网络", icon: Network },
  disk: { label: "磁盘", icon: HardDrive },
  gpu: { label: "GPU", icon: Activity },
  processes: { label: "进程 TOP", icon: ListTree },
};

interface StoredLayout {
  order: SshMonitorSection[];
  hidden: SshMonitorSection[];
}

function readMonitorLayout(): StoredLayout {
  try {
    const raw = window.localStorage?.getItem(MONITOR_LAYOUT_KEY);
    if (!raw) return { order: [...DEFAULT_ORDER], hidden: [] };
    const parsed = JSON.parse(raw) as Partial<StoredLayout>;
    const validSet = new Set<SshMonitorSection>(DEFAULT_ORDER);
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((s): s is SshMonitorSection => validSet.has(s))
      : [];
    for (const s of DEFAULT_ORDER) {
      if (!order.includes(s)) order.push(s);
    }
    const hidden = Array.isArray(parsed.hidden)
      ? parsed.hidden.filter((s): s is SshMonitorSection => validSet.has(s))
      : [];
    return { order, hidden };
  } catch {
    return { order: [...DEFAULT_ORDER], hidden: [] };
  }
}

export interface SshMonitorPanelProps {
  hostId: string;
  visible?: boolean;
}

export function SshMonitorPanel({
  hostId,
  visible = true,
}: SshMonitorPanelProps) {
  const host = useSshStore((s) => s.hosts.find((h) => h.id === hostId));
  const sendToCoworkDiagnosis = useSshStore((s) => s.sendToCoworkDiagnosis);

  const [layout, setLayout] = useState<StoredLayout>(readMonitorLayout);
  const [configOpen, setConfigOpen] = useState(false);
  const configBtnRef = useRef<HTMLButtonElement | null>(null);

  const [snapshot, setSnapshot] = useState<SshMonitorSnapshot | null>(null);
  const [monitorStatus, setMonitorStatus] =
    useState<SshMonitorStatusEvent | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [rxHistory, setRxHistory] = useState<number[]>([]);
  const [txHistory, setTxHistory] = useState<number[]>([]);

  useEffect(() => {
    try {
      window.localStorage?.setItem(MONITOR_LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      // ignore storage errors
    }
  }, [layout]);

  const hiddenSet = useMemo(() => new Set(layout.hidden), [layout.hidden]);
  const visibleSections = useMemo(
    () => layout.order.filter((s) => !hiddenSet.has(s)),
    [layout.order, hiddenSet],
  );
  const visibleSectionsKey = visibleSections.join(",");

  useEffect(() => {
    setSnapshot(null);
    setMonitorStatus(null);
    setCpuHistory([]);
    setRxHistory([]);
    setTxHistory([]);
  }, [hostId]);

  // Subscribe only when visible & only to visible sections so hiding a card or switching views stops remote probing
  useEffect(() => {
    if (!visible || !hostId || visibleSections.length === 0) return undefined;
    const sub = sshWsClient.subscribeMonitor(
      { hostId, sections: visibleSections },
      {
        onData: (data) => {
          setSnapshot(data);
          if (data.cpu) {
            setCpuHistory((prev) =>
              [...prev, data.cpu!.usagePercent].slice(-30),
            );
          }
          if (data.network) {
            setRxHistory((prev) => [...prev, data.network!.rxBps].slice(-30));
            setTxHistory((prev) => [...prev, data.network!.txBps].slice(-30));
          }
        },
        onStatus: (status) => {
          setMonitorStatus(status);
        },
      },
    );
    return () => sub.unsubscribe();
  }, [visible, hostId, visibleSectionsKey]);

  const toggleCardVisibility = (section: SshMonitorSection) => {
    setLayout((prev) => {
      const exists = prev.hidden.includes(section);
      return {
        ...prev,
        hidden: exists
          ? prev.hidden.filter((s) => s !== section)
          : [...prev.hidden, section],
      };
    });
  };

  const moveCard = (section: SshMonitorSection, delta: -1 | 1) => {
    setLayout((prev) => {
      const idx = prev.order.indexOf(section);
      const nextIdx = idx + delta;
      if (idx === -1 || nextIdx < 0 || nextIdx >= prev.order.length) {
        return prev;
      }
      const copy = [...prev.order];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return { ...prev, order: copy };
    });
  };

  const alertReasons = useMemo(() => {
    const reasons: string[] = [];
    if (snapshot?.cpu && snapshot.cpu.usagePercent >= 85) {
      reasons.push(`CPU ${snapshot.cpu.usagePercent.toFixed(1)}%`);
    }
    if (
      snapshot?.system &&
      snapshot.system.cpuCores > 0 &&
      snapshot.system.loadAvg1 >= snapshot.system.cpuCores
    ) {
      reasons.push(`Load ${snapshot.system.loadAvg1.toFixed(2)}`);
    }
    const hotMount = snapshot?.disk?.mounts.find((m) => m.usagePercent >= 90);
    if (hotMount) {
      reasons.push(
        `磁盘 ${hotMount.mountPoint} ${Math.round(hotMount.usagePercent)}%`,
      );
    }
    return reasons;
  }, [snapshot]);

  const handleDiagnoseAlert = () => {
    void sendToCoworkDiagnosis({
      hostId,
      hostAlias: host?.title ?? hostId,
      hostAddr: host ? `${host.host}:${host.port}` : undefined,
      envTag: host?.envTag,
      monitorAlert:
        alertReasons.length > 0
          ? `实时监控告警: ${alertReasons.join(" · ")}`
          : "主动请求分析当前主机 XTMON/1 系统性能指标",
      triggerSource: "monitor_alert",
      includeMetricsSnapshot: true,
    });
  };

  return (
    <div
      data-testid="ssh-monitor-panel"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Top Status & Card Picker Bar */}
      <div
        className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 text-[11px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor:
                monitorStatus?.state === "paused_backoff" ||
                monitorStatus?.state === "unavailable"
                  ? "var(--warning)"
                  : "var(--success)",
            }}
          />
          <span
            className="truncate font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            XTMON/1 无 Agent
          </span>
          {monitorStatus?.throttleMultiplier &&
            monitorStatus.throttleMultiplier > 1 && (
              <span
                className="rounded px-1 py-0.2 font-mono text-[10px]"
                style={{
                  backgroundColor: "var(--warning-soft)",
                  color: "var(--warning)",
                }}
              >
                退避 {monitorStatus.throttleMultiplier}x
              </span>
            )}
        </div>

        <button
          ref={configBtnRef}
          type="button"
          onClick={() => setConfigOpen((v) => !v)}
          data-testid="monitor-card-picker-btn"
          className="cds-ghost-btn inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[11px]"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <SlidersHorizontal className="size-3" />
          <span>卡片</span>
        </button>

        <Popover
          open={configOpen}
          onOpenChange={setConfigOpen}
          anchorRef={configBtnRef}
          align="end"
          ariaLabel="监控卡片开关"
          className="w-52 p-2"
        >
          <div className="space-y-1 text-[12px]">
            <div
              className="px-1.5 pb-1 text-[11px] font-medium"
              style={{ color: "var(--text-muted)" }}
            >
              关闭卡片将立即停止远端采集
            </div>
            {layout.order.map((sec) => (
              <label
                key={sec}
                className="navis-row-hover flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1"
              >
                <input
                  type="checkbox"
                  checked={!hiddenSet.has(sec)}
                  onChange={() => toggleCardVisibility(sec)}
                  aria-label={`显示 ${CARD_META[sec].label}`}
                  className="size-3.5 accent-[var(--accent)]"
                />
                <span style={{ color: "var(--text-primary)" }}>
                  {CARD_META[sec].label}
                </span>
              </label>
            ))}
          </div>
        </Popover>
      </div>

      {/* Monitor Status Banners */}
      {monitorStatus?.state === "paused_bastion" && (
        <div
          data-testid="monitor-status-bastion"
          className="border-b px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor: "var(--accent-soft)",
            borderColor: "var(--border-subtle)",
            color: "var(--accent)",
          }}
        >
          检测到堡垒机资产菜单，已自动暂停监控探针以避免干扰交互。
        </div>
      )}

      {monitorStatus?.state === "paused_backoff" && (
        <div
          data-testid="monitor-status-backoff"
          className="flex items-center justify-between gap-2 border-b px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor: "var(--warning-soft)",
            borderColor: "var(--border-subtle)",
            color: "var(--warning)",
          }}
        >
          <span className="truncate">
            {monitorStatus.reason || "连续采样异常，监控已自动暂停保护"}
          </span>
          <Button
            variant="secondary"
            size="xs"
            leftIcon={<RotateCw className="size-3" />}
            onClick={() => sshWsClient.resetMonitorBackoff(hostId)}
            data-testid="monitor-reset-backoff-btn"
          >
            恢复监控
          </Button>
        </div>
      )}

      {monitorStatus?.state === "unavailable" && (
        <div
          className="border-b px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor: "var(--bg-hover)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-muted)",
          }}
        >
          目标主机禁用了 SSH exec 通道，仅支持纯终端模式。
        </div>
      )}

      {/* High-Load / Disk Alert Bar with AI Diagnose */}
      {alertReasons.length > 0 && (
        <div
          data-testid="monitor-alert-bar"
          className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 text-[11px]"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "color-mix(in srgb, var(--danger) 30%, transparent)",
            color: "var(--danger)",
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate font-medium">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span className="truncate">{alertReasons.join(" · ")}</span>
          </span>
          <Button
            variant="ai"
            size="xs"
            leftIcon={<Sparkles className="size-3" />}
            onClick={handleDiagnoseAlert}
          >
            AI 诊断
          </Button>
        </div>
      )}

      {/* Reorderable Solid Cards */}
      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {visibleSections.map((section, idx) => {
          if (
            section === "gpu" &&
            (!snapshot?.gpu?.supported || snapshot.gpu.devices.length === 0)
          ) {
            return null;
          }
          const meta = CARD_META[section];
          const Icon = meta.icon;

          return (
            <div
              key={section}
              className="rounded-xl border p-2.5"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <Icon
                    className="size-3.5 shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  />
                  <span style={{ color: "var(--text-primary)" }}>
                    {meta.label}
                  </span>
                </div>
                <div className="flex items-center gap-0.5">
                  <IconButton
                    size="xs"
                    variant="ghost"
                    disabled={idx === 0}
                    aria-label={`上移 ${meta.label}`}
                    onClick={() => moveCard(section, -1)}
                    icon={<ArrowUp className="size-3" />}
                  />
                  <IconButton
                    size="xs"
                    variant="ghost"
                    disabled={idx === visibleSections.length - 1}
                    aria-label={`下移 ${meta.label}`}
                    onClick={() => moveCard(section, 1)}
                    icon={<ArrowDown className="size-3" />}
                  />
                </div>
              </div>

              {section === "system" && (
                <SystemMonitorCard system={snapshot?.system} />
              )}
              {section === "cpu" && (
                <CpuMonitorCard cpu={snapshot?.cpu} history={cpuHistory} />
              )}
              {section === "memory" && (
                <MemoryMonitorCard memory={snapshot?.memory} />
              )}
              {section === "network" && (
                <NetworkMonitorCard
                  network={snapshot?.network}
                  rxHistory={rxHistory}
                  txHistory={txHistory}
                />
              )}
              {section === "disk" && <DiskMonitorCard disk={snapshot?.disk} />}
              {section === "gpu" && snapshot?.gpu && (
                <GpuMonitorCard gpu={snapshot.gpu} />
              )}
              {section === "processes" && (
                <ProcessesMonitorCard
                  processes={snapshot?.processes}
                  onOpenModal={() => openProcessManagerModal(hostId)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
