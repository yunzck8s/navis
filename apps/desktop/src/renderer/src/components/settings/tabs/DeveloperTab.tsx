import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FolderOpen,
  Play,
  RefreshCw,
  Square,
  Terminal,
  XCircle,
} from "lucide-react";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import {
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "../SettingsPrimitives";

function localizeVmHint(
  detail?: string,
  fallback = "由 Navis 自动托管运行环境",
): string {
  if (!detail) return fallback;
  if (/[\u4e00-\u9fa5]/.test(detail)) return detail;
  const lower = detail.toLowerCase();
  if (lower.includes("vmcompute") && lower.includes("running")) {
    return "Hyper-V 虚拟化服务运行正常";
  }
  if (lower.includes("standby")) return "守护服务待机中";
  if (lower.includes("not connected") || lower.includes("disconnected")) {
    return "未连接";
  }
  if (lower.includes("unavailable") || lower.includes("not found")) {
    return "当前不可用";
  }
  if (lower.includes("preview")) return "当前为预览模式";
  if (
    lower.includes("local execution") ||
    lower.includes("start navis-cowork-svc")
  ) {
    return "未检测到运行中的 Micro-VM 守护服务，当前由隔离工作区自动透明托管。";
  }
  return detail;
}

export function DeveloperTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const mcpServers = useAppStore((s) => s.mcpServers);
  const vmStatus = useAppStore((s) => s.vmStatus);
  const platformInfo = useAppStore((s) => s.platformInfo);
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const refreshVmStatus = useAppStore((s) => s.refreshVmStatus);
  const startVm = useAppStore((s) => s.startVm);
  const stopVm = useAppStore((s) => s.stopVm);
  const setSettingsTab = useAppStore((s) => s.setSettingsTab);
  const showToast = useAppStore((s) => s.showToast);

  const [vmExpanded, setVmExpanded] = useState(
    highlightedAnchor === "vm-diagnostics",
  );
  const [refreshingVm, setRefreshingVm] = useState(false);
  const [restartingDaemon, setRestartingDaemon] = useState(false);
  const [exportingDiag, setExportingDiag] = useState(false);

  const externalServers = mcpServers.filter((srv) => !srv.builtIn);
  const isVmActive = Boolean(vmStatus?.vmRunning && vmStatus?.guestConnected);

  const handleRefreshVm = async () => {
    setRefreshingVm(true);
    try {
      await refreshVmStatus();
    } finally {
      setRefreshingVm(false);
    }
  };

  const handleRestartDaemon = async () => {
    setRestartingDaemon(true);
    try {
      const res = await getNavisApi().settings.restartOpsDaemon();
      showToast(
        res.ok
          ? "已重启后台守护进程 (navis-ops-daemon)"
          : `重启失败：${res.error ?? "未知错误"}`,
      );
    } finally {
      setRestartingDaemon(false);
    }
  };

  const handleExportDiagnostics = async () => {
    setExportingDiag(true);
    try {
      const res = await getNavisApi().settings.exportDiagnostics();
      if (res.ok) {
        showToast(`已导出诊断报告至 ${res.exportedPath ?? ""}`);
      }
    } finally {
      setExportingDiag(false);
    }
  };

  return (
    <div>
      {/* 1. Local MCP Servers (1:1 Claude Desktop Developer tab) */}
      <SettingsSection
        id="developer-tools"
        title="本地 MCP 服务器"
        description="添加、调试或直接编辑本地 stdio/HTTP MCP 服务配置文件。"
        highlighted={highlightedAnchor === "developer-tools"}
        rightSlot={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void getNavisApi().settings.openConfigFile({ target: "mcp" })
              }
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <FileCode2 className="size-3.5" />
              <span>编辑配置</span>
            </button>
            <button
              type="button"
              onClick={() => setSettingsTab("customize")}
              className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-secondary)",
              }}
            >
              <span>管理连接器</span>
            </button>
          </div>
        }
      >
        {externalServers.length === 0 ? (
          <SettingsRow
            title="尚未配置本地或外部 MCP 服务器"
            description="点击「编辑配置」可直接打开 mcp-servers.json，或在「自定义 → MCP 连接器」中添加。"
          />
        ) : (
          externalServers.map((srv) => (
            <SettingsRow
              key={srv.id}
              title={srv.name}
              description={
                srv.transport === "http"
                  ? srv.url
                  : `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`
              }
              control={
                <span
                  className="rounded-full px-2.5 py-0.5 text-[11.5px] font-medium"
                  style={{
                    backgroundColor:
                      srv.status === "connected"
                        ? "var(--success-soft)"
                        : srv.status === "error"
                          ? "var(--danger-soft)"
                          : "var(--bg-hover)",
                    color:
                      srv.status === "connected"
                        ? "var(--success)"
                        : srv.status === "error"
                          ? "var(--danger)"
                          : "var(--text-muted)",
                  }}
                >
                  {srv.status === "connected"
                    ? `运行中 · ${srv.toolCount} 工具`
                    : srv.status === "error"
                      ? "异常"
                      : srv.status === "starting"
                        ? "启动中"
                        : "已停止"}
                </span>
              }
            />
          ))
        )}
      </SettingsSection>

      {/* 2. Troubleshooting & Developer Tools */}
      <SettingsSection title="故障排查与开发工具">
        <SettingsRow
          title="打开运行日志目录"
          description="查看 dev.log 与各子进程运行日志。"
          control={
            <button
              type="button"
              onClick={() =>
                void getNavisApi().settings.openConfigFile({ target: "logs" })
              }
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <FolderOpen className="size-3.5" />
              <span>打开日志目录</span>
            </button>
          }
        />

        <SettingsRow
          title="打开设置配置文件"
          description="查看主进程 settings.json 与当前存储根目录。"
          control={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  void getNavisApi().settings.openConfigFile({
                    target: "settings",
                  })
                }
                className="cds-ghost-btn rounded-lg border px-2.5 py-1 text-[12px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                settings.json
              </button>
              <button
                type="button"
                onClick={() =>
                  void getNavisApi().settings.openConfigFile({
                    target: "dataDir",
                  })
                }
                className="cds-ghost-btn rounded-lg border px-2.5 py-1 text-[12px]"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-secondary)",
                }}
              >
                数据目录
              </button>
            </div>
          }
        />

        <SettingsRow
          title="导出诊断报告"
          description="汇总系统版本、存储路径、守护进程健康度、Micro-VM 状态与最近日志（自动脱敏）。"
          control={
            <button
              type="button"
              disabled={exportingDiag}
              onClick={() => void handleExportDiagnostics()}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <Download className="size-3.5" />
              <span>{exportingDiag ? "生成中…" : "导出报告"}</span>
            </button>
          }
        />

        <SettingsRow
          title="重启后台守护进程 (ops-daemon)"
          description="重新拉起 Go SQLite/MCP/网关守护进程，用于恢复连接异常。"
          control={
            <button
              type="button"
              disabled={restartingDaemon}
              onClick={() => void handleRestartDaemon()}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <RefreshCw
                className={`size-3.5 ${restartingDaemon ? "animate-spin" : ""}`}
              />
              <span>{restartingDaemon ? "重启中…" : "重启守护进程"}</span>
            </button>
          }
        />

        <SettingsRow
          title="开发者工具 (DevTools)"
          description={
            platformInfo
              ? `Navis v${platformInfo.appVersion} · Electron ${platformInfo.electronVersion} · Node ${platformInfo.nodeVersion} · Native ${platformInfo.nativeAddonLoaded ? "已加载" : "未加载"}`
              : "打开独立渲染进程调试窗口。"
          }
          control={
            <button
              type="button"
              onClick={() => void getNavisApi().settings.openDevTools()}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <Terminal className="size-3.5" />
              <span>打开 DevTools</span>
            </button>
          }
        />
      </SettingsSection>

      {/* 3. Collapsible Micro-VM Diagnostics & Resource Tuning (default collapsed) */}
      <section
        id="settings-anchor-vm-diagnostics"
        className={`rounded-xl border transition-colors ${highlightedAnchor === "vm-diagnostics" ? "cds-anchor-washed" : ""}`}
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <button
          type="button"
          data-testid="toggle-vm-diagnostics-btn"
          aria-expanded={vmExpanded}
          onClick={() => setVmExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
        >
          <div className="flex items-center gap-2">
            {vmExpanded ? (
              <ChevronDown className="size-4 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="size-4 text-[var(--text-muted)]" />
            )}
            <div>
              <div
                className="text-[14px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                运行环境与 Micro-VM 诊断
              </div>
              <div
                className="text-[12px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {isVmActive
                  ? "Micro-VM 沙箱运行中"
                  : vmStatus?.serviceConnected && vmStatus?.bundleReady
                    ? "Micro-VM 沙箱已就绪（点击展开详情与资源配置）"
                    : "自动沙箱托管中（点击展开虚拟化、守护服务状态与资源调节）"}
              </div>
            </div>
          </div>

          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: isVmActive
                ? "var(--success-soft)"
                : "var(--bg-hover)",
              color: isVmActive ? "var(--success)" : "var(--text-secondary)",
            }}
          >
            <span
              className="size-1.5 rounded-full"
              style={{
                backgroundColor: isVmActive ? "var(--success)" : "var(--accent)",
              }}
            />
            <span>{isVmActive ? "运行中" : "自动托管"}</span>
          </span>
        </button>

        {vmExpanded && (
          <div
            data-testid="vm-diagnostics-panel"
            className="space-y-4 border-t px-4 py-4"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            {/* Status summary + start/stop */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p
                className="max-w-[460px] text-[12px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {localizeVmHint(vmStatus?.actionableHint)}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRefreshVm()}
                  disabled={refreshingVm}
                  className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px]"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <RefreshCw
                    className={`size-3.5 ${refreshingVm ? "animate-spin" : ""}`}
                  />
                  <span>{refreshingVm ? "检测中…" : "重新检测"}</span>
                </button>
                {vmStatus?.vmRunning ? (
                  <button
                    type="button"
                    onClick={() => void stopVm()}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors hover:bg-red-500/10"
                    style={{
                      borderColor: "var(--danger)",
                      color: "var(--danger)",
                    }}
                  >
                    <Square className="size-3" />
                    <span>停止 Micro-VM</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void startVm()}
                    disabled={
                      !vmStatus?.serviceConnected || !vmStatus?.bundleReady
                    }
                    className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium disabled:opacity-45"
                  >
                    <Play className="size-3" />
                    <span>启动 Micro-VM</span>
                  </button>
                )}
              </div>
            </div>

            {/* 3 diagnostic indicators */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div
                className="rounded-lg border p-3 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">Hyper-V 虚拟化</span>
                  {vmStatus?.hypervisorAvailable ? (
                    <CheckCircle2
                      className="size-3.5"
                      style={{ color: "var(--success)" }}
                    />
                  ) : (
                    <XCircle
                      className="size-3.5"
                      style={{ color: "var(--text-muted)" }}
                    />
                  )}
                </div>
                <p
                  className="mt-1 text-[11.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {localizeVmHint(vmStatus?.hypervisorDetail, "检测中…")}
                </p>
              </div>

              <div
                className="rounded-lg border p-3 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">守护服务连接</span>
                  {vmStatus?.serviceConnected ? (
                    <CheckCircle2
                      className="size-3.5"
                      style={{ color: "var(--success)" }}
                    />
                  ) : (
                    <XCircle
                      className="size-3.5"
                      style={{ color: "var(--text-muted)" }}
                    />
                  )}
                </div>
                <p
                  className="mt-1 text-[11.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {localizeVmHint(vmStatus?.serviceDetail, "未连接")}
                </p>
              </div>

              <div
                className="rounded-lg border p-3 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium">沙箱守护进程</span>
                  {vmStatus?.guestConnected ? (
                    <CheckCircle2
                      className="size-3.5"
                      style={{ color: "var(--success)" }}
                    />
                  ) : (
                    <XCircle
                      className="size-3.5"
                      style={{ color: "var(--text-muted)" }}
                    />
                  )}
                </div>
                <p
                  className="mt-1 text-[11.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {vmStatus?.guestConnected ? "guestd 通信通道已连接" : "待机中"}
                </p>
              </div>
            </div>

            {/* In-process SDK MCP banner */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
              }}
            >
              <span style={{ color: "var(--text-secondary)" }}>
                Cowork 内置工具信道（sdkMcpServers）：cowork · scheduled-tasks · skills
              </span>
              <span
                className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: "var(--success-soft)",
                  color: "var(--success)",
                }}
              >
                进程内零端口直连
              </span>
            </div>

            {/* VM Resource Tuning */}
            <div className="settings-group-dividers">
              <SettingsRow
                title="Micro-VM 内存上限"
                description="下次启动 Micro-VM 时生效；自动模式根据宿主机可用内存动态分配。"
                control={
                  <SettingsSelect<string>
                    ariaLabel="Micro-VM 内存上限"
                    value={String(appSettings.vmMemoryMb)}
                    onChange={(val) =>
                      void updateAppSettings({
                        vmMemoryMb: Number.parseInt(val, 10),
                      })
                    }
                    options={[
                      { value: "0", label: "自动分配" },
                      { value: "2048", label: "2 GB (2048 MB)" },
                      { value: "4096", label: "4 GB (4096 MB)" },
                      { value: "8192", label: "8 GB (8192 MB)" },
                      { value: "16384", label: "16 GB (16384 MB)" },
                    ]}
                  />
                }
              />

              <SettingsRow
                title="Micro-VM vCPU 核心数"
                description="分配给沙箱虚拟机的逻辑处理器数量。"
                control={
                  <SettingsSelect<string>
                    ariaLabel="Micro-VM vCPU 核心数"
                    value={String(appSettings.vmCpuCount)}
                    onChange={(val) =>
                      void updateAppSettings({
                        vmCpuCount: Number.parseInt(val, 10),
                      })
                    }
                    options={[
                      { value: "0", label: "自动分配" },
                      { value: "2", label: "2 vCPU" },
                      { value: "4", label: "4 vCPU" },
                      { value: "6", label: "6 vCPU" },
                      { value: "8", label: "8 vCPU" },
                    ]}
                  />
                }
              />

              <SettingsRow
                title="空闲自动休眠超时"
                description="无活跃任务超过该时长后自动关闭 Micro-VM 释放宿主机内存。"
                control={
                  <SettingsSelect<string>
                    ariaLabel="空闲自动休眠超时"
                    value={String(appSettings.vmIdleTimeoutSec)}
                    onChange={(val) =>
                      void updateAppSettings({
                        vmIdleTimeoutSec: Number.parseInt(val, 10),
                      })
                    }
                    options={[
                      { value: "900", label: "15 分钟" },
                      { value: "1800", label: "30 分钟（默认）" },
                      { value: "3600", label: "60 分钟" },
                      { value: "0", label: "不自动关闭" },
                    ]}
                  />
                }
              />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
