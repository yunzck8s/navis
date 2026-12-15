import { Folder, Laptop } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import {
  sharedTerminalPool,
  type TerminalPool,
} from "../../lib/terminalPool";
import { useAppStore } from "../../store/useAppStore";
import { readSshSettingsPreferences } from "../settings/tabs/SshTab";
import {
  BaseTerminalPane,
  type TerminalConnectionStatus,
  type TerminalDiagnosePayload,
  type TerminalTransport,
  type TerminalTransportCallbacks,
} from "../shared/BaseTerminalPane";
import { Tooltip } from "../ui";

interface ManagedLocalShellSession {
  sessionId: string | null;
  exited: boolean;
  exitCode: number | null;
  errorMessage?: string;
  status: TerminalConnectionStatus;
  callbacks: TerminalTransportCallbacks | null;
  pendingInputs: string[];
  unsubEvent?: () => void;
}

const activeLocalShellSessions = new Map<string, ManagedLocalShellSession>();

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeBase64ForXterm(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes).replace(/\r?\n/g, "\r\n");
}

function sendToLocalSession(session: ManagedLocalShellSession, data: string): void {
  if (session.exited) return;
  const normalized = data.replace(/\r/g, "\n");
  if (session.sessionId) {
    void getNavisApi()
      .ssh.writeLocalShell({
        sessionId: session.sessionId,
        dataBase64: utf8ToBase64(normalized),
      })
      .catch(() => undefined);
  } else {
    session.pendingInputs.push(normalized);
  }
}

export function disposeLocalTerminalSession(
  tabId: string,
  pool: TerminalPool = sharedTerminalPool,
): void {
  const session = activeLocalShellSessions.get(tabId);
  if (session) {
    session.unsubEvent?.();
    if (session.sessionId) {
      void getNavisApi()
        .ssh.closeLocalShell({ sessionId: session.sessionId })
        .catch(() => undefined);
    }
    session.callbacks = null;
    activeLocalShellSessions.delete(tabId);
  }
  pool.close(tabId);
}

export interface SshLocalTerminalPaneProps {
  tabId: string;
  shellId?: string;
  label: string;
  initialCwd?: string;
  active: boolean;
  isDark?: boolean;
  pool?: TerminalPool;
}

export function SshLocalTerminalPane({
  tabId,
  shellId,
  label,
  initialCwd,
  active,
  isDark,
  pool = sharedTerminalPool,
}: SshLocalTerminalPaneProps) {
  const prefs = useMemo(() => readSshSettingsPreferences(), []);
  const [resolvedLabel, setResolvedLabel] = useState(label);
  const [resolvedCwd, setResolvedCwd] = useState(initialCwd ?? "");

  const transport = useMemo<TerminalTransport>(
    () => ({
      connect: ({ cols, rows, forceReconnect, callbacks }) => {
        const makeHandle = (session: ManagedLocalShellSession) => ({
          sendInput: (data: string) => sendToLocalSession(session, data),
          resize: () => undefined,
          detach: () => {
            if (session.callbacks === callbacks) session.callbacks = null;
          },
          close: () => disposeLocalTerminalSession(tabId, pool),
        });

        const existing = activeLocalShellSessions.get(tabId);
        if (existing && !forceReconnect) {
          existing.callbacks = callbacks;
          if (existing.exited) callbacks.onExit?.(existing.exitCode, undefined, { silent: true });
          else if (existing.errorMessage) callbacks.onError?.(existing.errorMessage, undefined, { silent: true });
          else callbacks.onStatus?.(existing.status);
          return makeHandle(existing);
        }

        if (existing) disposeLocalTerminalSession(tabId, pool);

        const session: ManagedLocalShellSession = {
          sessionId: null,
          exited: false,
          exitCode: null,
          status: "connecting",
          callbacks,
          pendingInputs: [],
        };
        activeLocalShellSessions.set(tabId, session);
        callbacks.onStatus?.("connecting");

        const api = getNavisApi().ssh;
        session.unsubEvent = api.onLocalShellEvent((ev) => {
          if (!session.sessionId || ev.sessionId !== session.sessionId) return;
          if (ev.kind === "data" && ev.dataBase64) {
            try {
              const chunk = decodeBase64ForXterm(ev.dataBase64);
              if (session.callbacks) session.callbacks.onData(chunk);
              else pool.get(tabId)?.term.write(chunk);
            } catch {
              // ignore decode errors
            }
          } else if (ev.kind === "exit") {
            session.exited = true;
            session.exitCode = ev.exitCode ?? 0;
            session.status = "disconnected";
            session.callbacks?.onExit?.(session.exitCode);
          } else if (ev.kind === "error") {
            session.errorMessage = ev.message ?? "本机终端执行异常";
            session.status = "error";
            session.callbacks?.onError?.(session.errorMessage);
          }
        });

        void api
          .openLocalShell({ shellId, cwd: initialCwd, cols, rows })
          .then((res) => {
            if (activeLocalShellSessions.get(tabId) !== session) {
              void api.closeLocalShell({ sessionId: res.sessionId }).catch(() => undefined);
              return;
            }
            session.sessionId = res.sessionId;
            session.status = "connected";
            setResolvedLabel(res.shell.label);
            setResolvedCwd(res.cwd);
            session.callbacks?.onStatus?.("connected");
            for (const queued of session.pendingInputs.splice(0)) {
              sendToLocalSession(session, queued);
            }
          })
          .catch((err) => {
            const parsed = parseSshError(err);
            session.errorMessage = parsed.message;
            session.status = "error";
            session.callbacks?.onError?.(parsed.message);
          });

        return makeHandle(session);
      },
    }),
    [tabId, shellId, initialCwd, pool],
  );

  const handleDiagnose = useCallback(
    async (payload: TerminalDiagnosePayload) => {
      const app = useAppStore.getState();
      app.setActiveView("cowork");
      await app.createSession({ title: `本机终端诊断 · ${resolvedLabel}` });
      const prompt = [
        `请协助诊断本机终端 (${resolvedLabel}) 中的命令输出问题：`,
        resolvedCwd ? `当前目录: ${resolvedCwd}` : "",
        payload.errorMessage ? `错误: ${payload.errorMessage}` : "",
        payload.snippet ? `\n\`\`\`\n${payload.snippet}\n\`\`\`` : "",
      ]
        .filter(Boolean)
        .join("\n");
      await app.sendMessage(prompt);
    },
    [resolvedLabel, resolvedCwd],
  );

  return (
    <BaseTerminalPane
      terminalId={tabId}
      title={resolvedLabel}
      active={active}
      isDark={isDark}
      pool={pool}
      transport={transport}
      toolbarLeft={
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            data-testid="local-terminal-shell-pill"
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <Laptop className="size-3 shrink-0" />
            <span>本机 · {resolvedLabel}</span>
          </span>
          {resolvedCwd && (
            <Tooltip content={`当前工作目录: ${resolvedCwd}`} side="bottom">
              <span
                data-testid="local-terminal-cwd-pill"
                className="inline-flex max-w-[220px] items-center gap-1 truncate rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}
              >
                <Folder className="size-3 shrink-0" />
                <span className="truncate">{resolvedCwd}</span>
              </span>
            </Tooltip>
          )}
        </div>
      }
      defaultFontSize={prefs.terminalFontSize}
      defaultScrollback={prefs.terminalScrollback}
      preserveBufferOnReconnect
      disposeOnUnmount={false}
      pasteSafetyGuard
      onDiagnose={handleDiagnose}
      showDiagnoseButton="always"
      testId={`ssh-local-terminal-pane-${tabId}`}
    />
  );
}
