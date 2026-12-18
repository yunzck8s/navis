import { CheckCircle2, Sparkles, TerminalSquare, X, XCircle } from "lucide-react";
import { Button, IconButton } from "../ui";

const HOST_SHELL_INT_PREFIX = "navis.ssh.shellInt.";

export function getHostShellIntPref(hostId: string): "enabled" | "off" | null {
  try {
    const val = window.localStorage?.getItem(`${HOST_SHELL_INT_PREFIX}${hostId}`);
    if (val === "enabled" || val === "off") return val;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function setHostShellIntPref(
  hostId: string,
  mode: "enabled" | "off",
): void {
  try {
    window.localStorage?.setItem(`${HOST_SHELL_INT_PREFIX}${hostId}`, mode);
  } catch {
    // ignore storage errors
  }
}

export interface SshShellIntBannerProps {
  hostTitle: string;
  onChoose: (mode: "enabled" | "off") => void;
  onDismiss: () => void;
}

export function SshShellIntBanner({
  hostTitle,
  onChoose,
  onDismiss,
}: SshShellIntBannerProps) {
  return (
    <div
      data-testid="ssh-shell-int-ask-banner"
      className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-[11.5px]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <TerminalSquare
          className="size-3.5 shrink-0"
          style={{ color: "var(--accent)" }}
        />
        <span className="truncate" style={{ color: "var(--text-primary)" }}>
          是否为 <strong>{hostTitle}</strong> 启用 Shell 集成 (OSC 633)？
        </span>
        <span
          className="hidden truncate text-[10.5px] lg:inline"
          style={{ color: "var(--text-muted)" }}
        >
          启用将原子写入 ≤2MB 轻量缓存脚本以追踪命令块与 CWD；关闭保持零远端落盘。
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          variant="primary"
          size="xs"
          onClick={() => onChoose("enabled")}
          data-testid="ssh-shell-int-enable-btn"
        >
          启用命令块 (OSC 633)
        </Button>
        <Button
          variant="secondary"
          size="xs"
          onClick={() => onChoose("off")}
          data-testid="ssh-shell-int-off-btn"
        >
          保持纯终端 (零落盘)
        </Button>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="暂不决定"
          onClick={onDismiss}
          icon={<X className="size-3" />}
        />
      </div>
    </div>
  );
}

export interface LastOscCommandInfo {
  command: string;
  exitCode: number | null;
  durationMs?: number;
}

export interface SshLastCommandPillProps {
  lastCommand: LastOscCommandInfo;
  onDiagnose: (cmd: LastOscCommandInfo) => void;
}

export function SshLastCommandPill({
  lastCommand,
  onDiagnose,
}: SshLastCommandPillProps) {
  const failed = lastCommand.exitCode !== null && lastCommand.exitCode !== 0;

  return (
    <div
      data-testid="ssh-last-cmd-pill"
      className="inline-flex max-w-[260px] items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px]"
      style={
        failed
          ? {
              backgroundColor: "var(--danger-soft)",
              borderColor: "color-mix(in srgb, var(--danger) 28%, transparent)",
              color: "var(--danger)",
            }
          : {
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }
      }
      title={`${lastCommand.command}${lastCommand.exitCode !== null ? ` (exit ${lastCommand.exitCode})` : ""}`}
    >
      {failed ? (
        <XCircle className="size-3 shrink-0" />
      ) : (
        <CheckCircle2
          className="size-3 shrink-0"
          style={{ color: "var(--success)" }}
        />
      )}
      <span className="truncate">{lastCommand.command || "command"}</span>
      {lastCommand.exitCode !== null && (
        <span className="shrink-0 tabular-nums">[{lastCommand.exitCode}]</span>
      )}
      {lastCommand.durationMs !== undefined && (
        <span className="shrink-0 opacity-75 tabular-nums">
          {lastCommand.durationMs < 1000
            ? `${lastCommand.durationMs}ms`
            : `${(lastCommand.durationMs / 1000).toFixed(1)}s`}
        </span>
      )}
      {failed && (
        <button
          type="button"
          onClick={() => onDiagnose(lastCommand)}
          data-testid="ssh-last-cmd-diagnose-btn"
          className="ml-0.5 inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.2 font-sans text-[10px] font-medium"
          style={{
            backgroundColor: "var(--ws-cowork-soft)",
            color: "var(--ws-cowork)",
          }}
        >
          <Sparkles className="size-2.5" />
          <span>AI 诊断</span>
        </button>
      )}
    </div>
  );
}
