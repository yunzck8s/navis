import type { SshShellIntegrationMode } from "@navis/ipc-contract";
import { Folder, ShieldAlert, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getEnvTag, isProdEnv, resolveOpsAccent } from "../../lib/opsTheme";
import { isPasswordPromptText } from "../../lib/sshAutocomplete";
import { parseSshError } from "../../lib/sshError";
import { type SshPtyHandle, sshWsClient } from "../../lib/sshWsClient";
import {
  sharedTerminalPool,
  type TerminalPool,
} from "../../lib/terminalPool";
import { type SshTerminalTab, useSshStore } from "../../store/useSshStore";
import { readSshSettingsPreferences } from "../settings/tabs/SshTab";
import {
  BaseTerminalPane,
  type BaseTerminalPaneHandle,
  type TerminalConnectionStatus,
  type TerminalDiagnosePayload,
  type TerminalTransport,
  type TerminalTransportCallbacks,
} from "../shared/BaseTerminalPane";
import { Tooltip } from "../ui";
import { SshQuickInputBar } from "./SshQuickInputBar";
import {
  getHostShellIntPref,
  type LastOscCommandInfo,
  setHostShellIntPref,
  SshLastCommandPill,
  SshShellIntBanner,
} from "./SshShellIntBanner";
import { subscribeSshUiEvents } from "./sshUiEvents";

const SSH_TERM_FONT_SIZE_KEY = "navis.ssh.terminalFontSize";
const SSH_TERM_SCROLLBACK_KEY = "navis.ssh.terminalScrollback";

interface ManagedSshPtySession {
  handle: SshPtyHandle;
  exited: boolean;
  exitCode: number | null;
  exitReason?: string;
  errorCode?: string;
  errorMessage?: string;
  status: TerminalConnectionStatus;
  callbacks: TerminalTransportCallbacks | null;
}

const activeSshPtySessions = new Map<string, ManagedSshPtySession>();

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function stripAnsiForPromptDetect(raw: string): string {
  // Strip CSI escape sequences so password prompt detection works cleanly
  return raw.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function disposeSshTerminalSession(
  tabId: string,
  pool: TerminalPool = sharedTerminalPool,
): void {
  const session = activeSshPtySessions.get(tabId);
  if (session) {
    try {
      session.handle.close();
    } catch {
      // ignore close errors
    }
    session.callbacks = null;
    activeSshPtySessions.delete(tabId);
  }
  pool.close(tabId);
}

export interface SshTerminalPaneProps {
  tab: SshTerminalTab;
  active: boolean;
  isDark?: boolean;
  pool?: TerminalPool;
  disposeOnUnmount?: boolean;
  onRegisterSender?: (fn: (data: string) => void) => void;
}

export function SshTerminalPane({
  tab,
  active,
  isDark,
  pool = sharedTerminalPool,
  disposeOnUnmount = false,
  onRegisterSender,
}: SshTerminalPaneProps) {
  const host = useSshStore((s) => s.hosts.find((h) => h.id === tab.hostId));
  const updateTabState = useSshStore((s) => s.updateTabState);
  const syncCoworkContext = useSshStore((s) => s.syncCoworkContext);
  const sendToCoworkDiagnosis = useSshStore((s) => s.sendToCoworkDiagnosis);
  const paneRef = useRef<BaseTerminalPaneHandle | null>(null);
  const runningCmdRef = useRef<string>("");
  const recentTailRef = useRef<string>("");
  const cwdRef = useRef<string | undefined>(tab.cwd);
  cwdRef.current = tab.cwd;

  const prefs = useMemo(() => readSshSettingsPreferences(), []);
  const [hostShellIntOverride, setHostShellIntOverride] = useState<
    "enabled" | "off" | null
  >(() => getHostShellIntPref(tab.hostId));
  const [askBannerDismissed, setAskBannerDismissed] = useState(false);
  const [lastOscCmd, setLastOscCmd] = useState<LastOscCommandInfo | null>(null);
  const [quickInputOpen, setQuickInputOpen] = useState(false);
  const [quickInputSeed, setQuickInputSeed] = useState({ text: "", ver: 0 });
  const [passwordPromptActive, setPasswordPromptActive] = useState(false);

  const envTag = host ? getEnvTag(host) : null;
  const prod = host ? isProdEnv(host) : false;
  const accentColor = resolveOpsAccent(host);

  const hostExplicitShellInt = host?.options?.shellIntegration;
  const shouldShowAskBanner =
    !askBannerDismissed &&
    prefs.shellIntegrationPolicy === "ask" &&
    (!hostExplicitShellInt || hostExplicitShellInt === "inherit") &&
    hostShellIntOverride === null;

  const resolveEffectiveShellInt = useCallback((): SshShellIntegrationMode => {
    const latestHost = useSshStore
      .getState()
      .hosts.find((h) => h.id === tab.hostId);
    const explicit = latestHost?.options?.shellIntegration;
    if (explicit === "enabled" || explicit === "off") return explicit;
    const saved = getHostShellIntPref(tab.hostId);
    if (saved) return saved;
    const latestPrefs = readSshSettingsPreferences();
    // Decision #3 Option A: "ask" remains zero-write ("off") until user approves
    return latestPrefs.shellIntegrationPolicy === "enabled" ? "enabled" : "off";
  }, [tab.hostId]);

  useEffect(() => {
    if (!onRegisterSender) return;
    onRegisterSender((data: string) => {
      paneRef.current?.sendInput(data);
    });
  }, [onRegisterSender]);

  useEffect(() => {
    return subscribeSshUiEvents((ev) => {
      if (ev.type === "send_terminal_input") {
        const matchesTab = ev.tabId ? ev.tabId === tab.tabId : active;
        const matchesHost = ev.hostId ? ev.hostId === tab.hostId : true;
        if (matchesTab && matchesHost) {
          paneRef.current?.sendInput(ev.data);
          paneRef.current?.focus();
        }
      } else if (ev.type === "fill_quick_input") {
        const matchesTab = ev.tabId ? ev.tabId === tab.tabId : active;
        const matchesHost = ev.hostId ? ev.hostId === tab.hostId : true;
        if (matchesTab && matchesHost) {
          setQuickInputOpen(true);
          setQuickInputSeed((prev) => ({ text: ev.text, ver: prev.ver + 1 }));
        }
      }
    });
  }, [active, tab.tabId, tab.hostId]);

  useEffect(() => {
    return sshWsClient.subscribeConnectionState((wsState) => {
      const current = activeSshPtySessions.get(tab.tabId);
      if (!current || current.exited || current.errorMessage) return;
      if (wsState === "reconnecting") {
        current.status = "reconnecting";
        current.callbacks?.onStatus?.("reconnecting");
        updateTabState(tab.tabId, { status: "reconnecting" });
      } else if (wsState === "connecting" && current.status !== "connected") {
        current.status = "connecting";
        current.callbacks?.onStatus?.("connecting");
        updateTabState(tab.tabId, { status: "connecting" });
      }
    });
  }, [tab.tabId, updateTabState]);

  const transport = useMemo<TerminalTransport>(
    () => ({
      connect: ({ cols, rows, forceReconnect, callbacks }) => {
        const existing = activeSshPtySessions.get(tab.tabId);
        if (existing && !forceReconnect) {
          existing.callbacks = callbacks;
          if (existing.exited) {
            callbacks.onExit?.(existing.exitCode, existing.exitReason, {
              silent: true,
            });
          } else if (existing.errorMessage) {
            callbacks.onError?.(existing.errorMessage, existing.errorCode, {
              silent: true,
            });
          } else {
            callbacks.onStatus?.(existing.status);
          }
          return {
            sendInput: (data) => {
              if (!existing.exited) {
                existing.handle.sendInput(utf8ToBase64(data));
              }
            },
            resize: (c, r) => {
              if (!existing.exited) existing.handle.resize(c, r);
            },
            detach: () => {
              if (existing.callbacks === callbacks) existing.callbacks = null;
            },
            close: () => disposeSshTerminalSession(tab.tabId, pool),
          };
        }

        if (existing) {
          existing.callbacks = null;
          try {
            existing.handle.close();
          } catch {
            // ignore
          }
          activeSshPtySessions.delete(tab.tabId);
        }

        const session: ManagedSshPtySession = {
          exited: false,
          exitCode: null,
          status: "connecting",
          callbacks,
          handle: null as unknown as SshPtyHandle,
        };
        activeSshPtySessions.set(tab.tabId, session);
        updateTabState(tab.tabId, { status: "connecting", lastError: undefined });

        const latestHost = useSshStore
          .getState()
          .hosts.find((h) => h.id === tab.hostId);
        const latestPrefs = readSshSettingsPreferences();

        const handle = sshWsClient.openPty(
          {
            hostId: tab.hostId,
            cols,
            rows,
            termType: latestHost?.options?.termType,
            initialCwd: cwdRef.current ?? latestHost?.options?.initialCwd,
            shellIntegration: resolveEffectiveShellInt(),
            enableZmodem:
              latestHost?.options?.enableZmodem ?? latestPrefs.zmodemEnabled,
          },
          {
            onOpened: (info) => {
              session.status = "connected";
              updateTabState(tab.tabId, {
                status: "connected",
                agentForwarded: info.agentForwarded,
                shellIntegrationActive: info.shellIntegrationActive,
                lastError: undefined,
              });
              session.callbacks?.onStatus?.("connected");
            },
            onOut: (dataBase64) => {
              if (!session.exited && session.status !== "connected") {
                session.status = "connected";
                updateTabState(tab.tabId, { status: "connected" });
                session.callbacks?.onStatus?.("connected");
              }
              try {
                const bytes = base64ToBytes(dataBase64);
                const textChunk = stripAnsiForPromptDetect(
                  new TextDecoder().decode(bytes),
                );
                const nextTail = (recentTailRef.current + textChunk).slice(-240);
                recentTailRef.current = nextTail;
                const lastLine = nextTail.split(/\r?\n/).pop() ?? "";
                setPasswordPromptActive(isPasswordPromptText(lastLine));

                if (session.callbacks) {
                  session.callbacks.onData(bytes);
                } else {
                  pool.get(tab.tabId)?.term.write(bytes);
                }
              } catch {
                // ignore decode errors
              }
            },
            onOsc: (ev) => {
              if (ev.kind === "cwd" && ev.cwd) {
                updateTabState(tab.tabId, { cwd: ev.cwd });
                void syncCoworkContext({ hostId: tab.hostId, currentCwd: ev.cwd });
              } else if (ev.kind === "cmd_start" || ev.kind === "cmd_exec") {
                if (ev.command) runningCmdRef.current = ev.command;
              } else if (ev.kind === "cmd_end") {
                setLastOscCmd({
                  command: ev.command || runningCmdRef.current || "command",
                  exitCode: ev.exitCode ?? null,
                  durationMs: ev.durationMs,
                });
                runningCmdRef.current = "";
              }
            },
            onExit: (code, reason) => {
              session.exited = true;
              session.exitCode = code;
              session.exitReason = reason;
              session.status = "disconnected";
              updateTabState(tab.tabId, { status: "disconnected" });
              if (session.callbacks) {
                session.callbacks.onExit?.(code, reason);
              } else {
                const msg = reason
                  ? `会话已结束 (exit ${code}: ${reason})`
                  : `会话已结束 (exit ${code})`;
                pool.get(tab.tabId)?.term.writeln(`\r\n\x1b[33m[${msg}]\x1b[0m`);
              }
            },
            onError: (code, message) => {
              const parsed = parseSshError({ code, message });
              session.errorCode = code;
              session.errorMessage = parsed.message;
              session.status = "error";
              updateTabState(tab.tabId, {
                status: "error",
                lastError: parsed.message,
              });
              if (session.callbacks) {
                session.callbacks.onError?.(parsed.message, code);
              } else {
                pool
                  .get(tab.tabId)
                  ?.term.writeln(`\r\n\x1b[31m[错误] ${parsed.message}\x1b[0m`);
              }
            },
          },
        );

        session.handle = handle;

        return {
          sendInput: (data) => {
            if (!session.exited) {
              if (data.includes("\r") || data.includes("\n")) {
                setPasswordPromptActive(false);
              }
              session.handle.sendInput(utf8ToBase64(data));
            }
          },
          resize: (c, r) => {
            if (!session.exited) session.handle.resize(c, r);
          },
          detach: () => {
            if (session.callbacks === callbacks) session.callbacks = null;
          },
          close: () => disposeSshTerminalSession(tab.tabId, pool),
        };
      },
    }),
    [
      tab.tabId,
      tab.hostId,
      pool,
      updateTabState,
      syncCoworkContext,
      resolveEffectiveShellInt,
    ],
  );

  const handleDiagnose = useCallback(
    async (payload: TerminalDiagnosePayload) => {
      const targetHost = useSshStore
        .getState()
        .hosts.find((h) => h.id === tab.hostId);
      await sendToCoworkDiagnosis({
        hostId: tab.hostId,
        hostAlias: targetHost?.title ?? tab.title,
        hostAddr: targetHost ? `${targetHost.host}:${targetHost.port}` : undefined,
        envTag: targetHost?.envTag,
        currentCwd: tab.cwd,
        terminalSnippet: payload.snippet || undefined,
        triggerSource: "terminal_error",
        includeMetricsSnapshot: true,
        ...(payload.errorMessage || payload.exitMessage
          ? {
              failedOperation: {
                action: "ssh_terminal_session",
                errorMessage: [payload.errorMessage, payload.exitMessage]
                  .filter(Boolean)
                  .join(" | "),
              },
            }
          : {}),
      });
    },
    [tab.hostId, tab.title, tab.cwd, sendToCoworkDiagnosis],
  );

  const handleChooseShellInt = (mode: "enabled" | "off") => {
    setHostShellIntPref(tab.hostId, mode);
    setHostShellIntOverride(mode);
    setAskBannerDismissed(true);
    if (mode === "enabled") {
      paneRef.current?.reconnect();
    }
  };

  const toolbarLeft = (
    <div className="flex min-w-0 items-center gap-1.5">
      {host && (
        <span
          className="hidden truncate rounded px-1.5 py-0.5 font-mono text-[10.5px] sm:inline"
          style={{
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-muted)",
          }}
        >
          {host.username}@{host.host}:{host.port}
        </span>
      )}
      {envTag && (
        <span
          data-testid="ssh-terminal-env-badge"
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide"
          style={{
            backgroundColor:
              envTag.tone === "danger"
                ? "var(--danger-soft)"
                : envTag.tone === "warning"
                  ? "var(--warning-soft)"
                  : "var(--bg-hover)",
            color:
              envTag.tone === "danger"
                ? "var(--danger)"
                : envTag.tone === "warning"
                  ? "var(--warning)"
                  : "var(--text-secondary)",
          }}
        >
          {envTag.label}
        </span>
      )}
      {tab.cwd && (
        <Tooltip content={`当前工作目录: ${tab.cwd}`} side="bottom">
          <span
            data-testid="ssh-terminal-cwd-pill"
            className="inline-flex max-w-[180px] items-center gap-1 truncate rounded px-1.5 py-0.5 font-mono text-[10.5px]"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            <Folder className="size-3 shrink-0" />
            <span className="truncate">{tab.cwd}</span>
          </span>
        </Tooltip>
      )}
      {tab.agentForwarded && (
        <Tooltip
          content="已启用 SSH Agent 转发，请仅在受信任主机保持开启"
          side="bottom"
        >
          <span
            data-testid="ssh-terminal-agent-pill"
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
            style={{
              backgroundColor: "var(--warning-soft)",
              color: "var(--warning)",
            }}
          >
            <ShieldAlert className="size-3 shrink-0" />
            <span>Agent 转发</span>
          </span>
        </Tooltip>
      )}
    </div>
  );

  const toolbarRight = (
    <div className="flex items-center gap-1.5">
      {lastOscCmd && (
        <SshLastCommandPill
          lastCommand={lastOscCmd}
          onDiagnose={(cmd) => {
            void handleDiagnose({
              snippet: paneRef.current?.readBufferLines(50) ?? cmd.command,
              status: "connected",
              exitCode: cmd.exitCode,
              exitMessage: `命令 "${cmd.command}" 退出码 ${cmd.exitCode}`,
              errorMessage: null,
            });
          }}
        />
      )}
      <button
        type="button"
        onClick={() => setQuickInputOpen((v) => !v)}
        data-active={quickInputOpen}
        data-testid="ssh-toggle-quick-input-btn"
        className="cds-ghost-btn inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-[11px]"
        style={{ borderColor: "var(--border-subtle)" }}
        title="切换底部快捷命令输入与自动补全栏"
      >
        <SquareTerminal className="size-3" />
        <span className="hidden xl:inline">快捷输入</span>
      </button>
    </div>
  );

  return (
    <BaseTerminalPane
      ref={paneRef}
      terminalId={tab.tabId}
      title={host?.title || tab.title}
      active={active}
      isDark={isDark}
      pool={pool}
      transport={transport}
      accentColor={accentColor}
      toolbarLeft={toolbarLeft}
      toolbarRight={toolbarRight}
      topSlot={
        shouldShowAskBanner ? (
          <SshShellIntBanner
            hostTitle={host?.title ?? tab.title}
            onChoose={handleChooseShellInt}
            onDismiss={() => setAskBannerDismissed(true)}
          />
        ) : undefined
      }
      bottomSlot={
        <SshQuickInputBar
          hostId={tab.hostId}
          open={quickInputOpen}
          initialText={quickInputSeed.text}
          initialTextVersion={quickInputSeed.ver}
          passwordPromptActive={passwordPromptActive}
          onClose={() => setQuickInputOpen(false)}
          onExecute={(cmd) => {
            paneRef.current?.sendInput(`${cmd}\n`);
            paneRef.current?.focus();
          }}
        />
      }
      defaultFontSize={prefs.terminalFontSize}
      defaultScrollback={prefs.terminalScrollback}
      fontSizeStorageKey={SSH_TERM_FONT_SIZE_KEY}
      scrollbackStorageKey={SSH_TERM_SCROLLBACK_KEY}
      preserveBufferOnReconnect={prefs.preserveScrollbackOnReconnect}
      disposeOnUnmount={disposeOnUnmount}
      pasteSafetyGuard
      onDiagnose={handleDiagnose}
      showDiagnoseButton="always"
      testId={`ssh-terminal-pane-${tab.tabId}`}
      className={prod ? "border-t-2 border-t-[var(--danger)]" : undefined}
    />
  );
}
