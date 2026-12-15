import {
  Activity,
  ArrowUpDown,
  Bookmark,
  FolderTree,
  History,
  Network,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { isProdEnv } from "../../lib/opsTheme";
import { sshWsClient } from "../../lib/sshWsClient";
import {
  type SshLeftRailTab,
  type SshRightRailTab,
  useSshStore,
} from "../../store/useSshStore";
import { EmptyState, IconButton, Tooltip } from "../ui";
import { SshBookmarksRailPanel } from "./SshBookmarksRailPanel";
import { SshCommandHistoryPanel } from "./SshCommandHistoryPanel";
import { SshMonitorPanel } from "./SshMonitorPanel";
import { SshQuickCommandsPanel } from "./SshQuickCommandsPanel";
import { SshSftpPanel } from "./SshSftpPanel";
import { SshTransferQueue } from "./SshTransferQueue";
import { SshTunnelsView } from "./SshTunnelsView";
import {
  fillActiveQuickInput,
  navigateSftpPath,
  sendInputToActiveTerminal,
} from "./sshUiEvents";

const LEFT_RAIL_ITEMS: ReadonlyArray<{
  id: Exclude<SshLeftRailTab, null>;
  label: string;
  desc: string;
  icon: typeof FolderTree;
}> = [
  {
    id: "sftp",
    label: "SFTP 文件",
    desc: "请先在中央工作区连接一台 SSH 主机以浏览远端 SFTP 文件。",
    icon: FolderTree,
  },
  {
    id: "commands",
    label: "快捷指令",
    desc: "参数化快捷指令库与动态变量预览。",
    icon: Zap,
  },
  {
    id: "history",
    label: "命令历史",
    desc: "结构化 OSC 633 命令块历史与一键 AI 诊断。",
    icon: History,
  },
  {
    id: "bookmarks",
    label: "目录书签",
    desc: "收藏常用远端目录并在 SFTP 中一键跳转。",
    icon: Bookmark,
  },
];

const RIGHT_RAIL_ITEMS: ReadonlyArray<{
  id: Exclude<SshRightRailTab, null>;
  label: string;
  desc: string;
  icon: typeof Activity;
}> = [
  {
    id: "monitor",
    label: "系统监控",
    desc: "请先连接一台 SSH 主机以启动无 Agent XTMON/1 实时监控。",
    icon: Activity,
  },
  {
    id: "transfers",
    label: "传输队列",
    desc: "SFTP 并发传输队列、断点续传与冲突决策面板。",
    icon: ArrowUpDown,
  },
  {
    id: "tunnels",
    label: "SSH 隧道",
    desc: "Local (-L) / Remote (-R) / Dynamic SOCKS5 (-D) 端口转发隧道。",
    icon: Network,
  },
];

export function SshLeftRailSection() {
  const leftRailTab = useSshStore((s) => s.leftRailTab);
  const setLeftRailTab = useSshStore((s) => s.setLeftRailTab);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);
  const hosts = useSshStore((s) => s.hosts);
  const sendToCoworkDiagnosis = useSshStore((s) => s.sendToCoworkDiagnosis);

  const activeTab =
    openTabs.find((t) => t.tabId === activeTabId) ?? openTabs[0] ?? null;
  const activeHost = activeTab
    ? hosts.find((h) => h.id === activeTab.hostId) ?? null
    : null;
  const isProdHost = activeHost ? isProdEnv(activeHost) : false;
  const activeMeta = LEFT_RAIL_ITEMS.find((i) => i.id === leftRailTab);

  const dispatchCommand = (cmd: string, mode: "fill" | "paste" | "exec") => {
    const hostId = activeTab?.hostId;
    const tabId = activeTab?.tabId;
    if (mode === "fill") {
      fillActiveQuickInput({ hostId, tabId, text: cmd });
      return;
    }
    sendInputToActiveTerminal({
      hostId,
      tabId,
      data: mode === "exec" ? `${cmd}\n` : cmd,
    });
  };

  const jumpToSftpPath = (targetHostId: string, path: string) => {
    setLeftRailTab("sftp");
    const resolvedHostId = targetHostId || activeTab?.hostId;
    if (resolvedHostId) {
      // Wait a microtask in case SshSftpPanel just mounted after switching tab
      setTimeout(() => {
        navigateSftpPath({ hostId: resolvedHostId, path });
      }, 0);
    }
  };

  return (
    <>
      <div
        className="flex w-[34px] shrink-0 flex-col items-center gap-1 border-r py-2"
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-hairline)",
        }}
      >
        {LEFT_RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = leftRailTab === item.id;
          return (
            <Tooltip key={item.id} content={item.label} side="right">
              <button
                type="button"
                onClick={() => setLeftRailTab(item.id)}
                data-active={active}
                data-testid={`ssh-left-rail-btn-${item.id}`}
                aria-label={item.label}
                className="cds-ghost-btn flex size-7 cursor-pointer items-center justify-center rounded-lg"
                style={
                  active
                    ? {
                        backgroundColor: "var(--bg-active)",
                        color: "var(--accent)",
                      }
                    : { color: "var(--text-muted)" }
                }
              >
                <Icon className="size-3.5" />
              </button>
            </Tooltip>
          );
        })}
      </div>

      {activeMeta && (
        <div
          className="flex shrink-0 flex-col border-r"
          style={{
            width: leftRailTab === "sftp" ? "340px" : "290px",
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div
            className="flex h-8 shrink-0 items-center justify-between border-b px-3"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <span
              className="text-[12px] font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              {activeMeta.label}
            </span>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={`关闭 ${activeMeta.label}`}
              onClick={() => setLeftRailTab(null)}
              icon={<X className="size-3.5" />}
            />
          </div>

          {leftRailTab === "sftp" && activeTab ? (
            <SshSftpPanel
              key={activeTab.hostId}
              hostId={activeTab.hostId}
              activeCwd={activeTab.cwd}
            />
          ) : leftRailTab === "commands" ? (
            <SshQuickCommandsPanel
              hostId={activeTab?.hostId}
              isProdHost={isProdHost}
              onSendCommand={dispatchCommand}
            />
          ) : leftRailTab === "history" ? (
            <SshCommandHistoryPanel
              hostId={activeTab?.hostId}
              isProdHost={isProdHost}
              onSendCommand={(cmd, mode) => dispatchCommand(cmd, mode)}
              onOpenCwdInSftp={(cwd) => {
                if (activeTab) jumpToSftpPath(activeTab.hostId, cwd);
              }}
              onDiagnoseCommand={(item) => {
                if (!activeTab) return;
                void sendToCoworkDiagnosis({
                  hostId: activeTab.hostId,
                  hostAlias: activeHost?.title ?? activeTab.title,
                  hostAddr: activeHost
                    ? `${activeHost.host}:${activeHost.port}`
                    : undefined,
                  envTag: activeHost?.envTag,
                  currentCwd: item.cwd ?? activeTab.cwd,
                  terminalSnippet: item.commandText,
                  triggerSource: "command_block",
                  includeMetricsSnapshot: true,
                  failedOperation: {
                    action: item.commandText,
                    errorMessage:
                      item.exitCode !== undefined && item.exitCode !== null
                        ? `命令退出码 ${item.exitCode}`
                        : "请求诊断历史命令",
                  },
                });
              }}
            />
          ) : leftRailTab === "bookmarks" ? (
            <SshBookmarksRailPanel
              hostId={activeTab?.hostId}
              activeCwd={activeTab?.cwd}
              onJumpToSftp={jumpToSftpPath}
            />
          ) : (
            <EmptyState
              icon={<activeMeta.icon className="size-5" />}
              title={activeMeta.label}
              description={activeMeta.desc}
              className="flex-1"
            />
          )}
        </div>
      )}
    </>
  );
}

export function SshRightRailSection({
  visible = true,
}: {
  visible?: boolean;
} = {}) {
  const rightRailTab = useSshStore((s) => s.rightRailTab);
  const setRightRailTab = useSshStore((s) => s.setRightRailTab);
  const openTabs = useSshStore((s) => s.openTabs);
  const activeTabId = useSshStore((s) => s.activeTabId);

  const activeTab =
    openTabs.find((t) => t.tabId === activeTabId) ?? openTabs[0] ?? null;
  const activeMeta = RIGHT_RAIL_ITEMS.find((i) => i.id === rightRailTab);

  const [activeTransferCount, setActiveTransferCount] = useState(0);

  useEffect(() => {
    if (!visible) return undefined;
    let activeIds = new Set<string>();
    const syncCount = () => setActiveTransferCount(activeIds.size);

    void getNavisApi()
      .ssh.sftpListTransfers()
      .then((jobs) => {
        activeIds = new Set(
          jobs
            .filter(
              (j) =>
                j.status === "queued" ||
                j.status === "running" ||
                j.status === "conflict",
            )
            .map((j) => j.id),
        );
        syncCount();
      })
      .catch(() => undefined);

    const sub = sshWsClient.subscribeTransfers(undefined, {
      onProgress: (ev) => {
        if (
          ev.status === "queued" ||
          ev.status === "running" ||
          ev.status === "conflict"
        ) {
          activeIds.add(ev.jobId);
        } else {
          activeIds.delete(ev.jobId);
        }
        syncCount();
      },
    });
    return () => sub.unsubscribe();
  }, [visible]);

  return (
    <>
      {activeMeta && (
        <div
          className="flex w-[320px] shrink-0 flex-col border-l"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div
            className="flex h-8 shrink-0 items-center justify-between border-b px-3"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <span
              className="text-[12px] font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              {activeMeta.label}
            </span>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={`关闭 ${activeMeta.label}`}
              onClick={() => setRightRailTab(null)}
              icon={<X className="size-3.5" />}
            />
          </div>

          {rightRailTab === "monitor" && activeTab ? (
            <SshMonitorPanel
              key={activeTab.hostId}
              hostId={activeTab.hostId}
              visible={visible}
            />
          ) : rightRailTab === "transfers" ? (
            <SshTransferQueue hostId={activeTab?.hostId} />
          ) : rightRailTab === "tunnels" ? (
            <SshTunnelsView hostId={activeTab?.hostId} compact />
          ) : (
            <EmptyState
              icon={<activeMeta.icon className="size-5" />}
              title={activeMeta.label}
              description={activeMeta.desc}
              className="flex-1"
            />
          )}
        </div>
      )}

      <div
        className="flex w-[34px] shrink-0 flex-col items-center gap-1 border-l py-2"
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-hairline)",
        }}
      >
        {RIGHT_RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = rightRailTab === item.id;
          const showBadge =
            item.id === "transfers" && activeTransferCount > 0;
          return (
            <Tooltip key={item.id} content={item.label} side="left">
              <button
                type="button"
                onClick={() => setRightRailTab(item.id)}
                data-active={active}
                data-testid={`ssh-right-rail-btn-${item.id}`}
                aria-label={item.label}
                className="cds-ghost-btn relative flex size-7 cursor-pointer items-center justify-center rounded-lg"
                style={
                  active
                    ? {
                        backgroundColor: "var(--bg-active)",
                        color: "var(--accent)",
                      }
                    : { color: "var(--text-muted)" }
                }
              >
                <Icon className="size-3.5" />
                {showBadge && (
                  <span
                    data-testid="ssh-rail-transfer-badge"
                    className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-0.5 font-mono text-[9px] font-semibold text-white"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    {activeTransferCount}
                  </span>
                )}
              </button>
            </Tooltip>
          );
        })}
      </div>
    </>
  );
}
