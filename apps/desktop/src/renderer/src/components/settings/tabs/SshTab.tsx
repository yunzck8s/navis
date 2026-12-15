import { useEffect, useState } from "react";
import { FileCode2, Keyboard, Lock, RefreshCw, ShieldCheck } from "lucide-react";
import { useAppStore } from "../../../store/useAppStore";
import { useSshStore } from "../../../store/useSshStore";
import { ToggleSwitch } from "../../ToggleSwitch";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
  SettingsSelect,
} from "../SettingsPrimitives";

export type SshCursorStylePref = "block" | "underline" | "bar";
export type SshRightClickPref = "menu" | "paste" | "paste_menu";
export type SshShellIntegrationPolicy = "ask" | "enabled" | "off";
export type SshSftpConflictPolicy = "ask" | "overwrite" | "skip" | "rename";
export type SshVaultIdleLockPref = "off" | "1m" | "5m" | "15m" | "30m";

export const SSH_PREF_KEYS = {
  terminalFontSize: "navis.ssh.terminalFontSize",
  terminalScrollback: "navis.ssh.terminalScrollback",
  terminalCursorStyle: "navis.ssh.terminalCursorStyle",
  terminalRightClick: "navis.ssh.terminalRightClick",
  keepaliveSec: "navis.ssh.keepaliveSec",
  preserveScrollbackOnReconnect: "navis.ssh.preserveScrollbackOnReconnect",
  shellIntegrationPolicy: "navis.ssh.shellIntegrationPolicy",
  zmodemEnabled: "navis.ssh.zmodemEnabled",
  monitorIntervalSec: "navis.ssh.monitorIntervalSec",
  sftpConflictPolicy: "navis.ssh.sftpConflictPolicy",
  sftpTransferConcurrency: "navis.ssh.sftpTransferConcurrency",
  vaultIdleLock: "navis.ssh.vaultIdleLock",
  providerOsKeychain: "navis.ssh.providerOsKeychain",
  providerKeePassXC: "navis.ssh.providerKeePassXC",
  providerOnePassword: "navis.ssh.providerOnePassword",
} as const;

export interface SshSettingsPreferences {
  terminalFontSize: number;
  terminalScrollback: number;
  terminalCursorStyle: SshCursorStylePref;
  terminalRightClick: SshRightClickPref;
  keepaliveSec: number;
  preserveScrollbackOnReconnect: boolean;
  shellIntegrationPolicy: SshShellIntegrationPolicy;
  zmodemEnabled: boolean;
  monitorIntervalSec: number;
  sftpConflictPolicy: SshSftpConflictPolicy;
  sftpTransferConcurrency: number;
  vaultIdleLock: SshVaultIdleLockPref;
  providerOsKeychain: boolean;
  providerKeePassXC: boolean;
  providerOnePassword: boolean;
}

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function readIntPref(key: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(readPref(key, String(fallback)), 10);
  return Number.isNaN(parsed) ? fallback : Math.max(min, Math.min(max, parsed));
}

function pickEnum<T extends string>(raw: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

export function readSshSettingsPreferences(): SshSettingsPreferences {
  return {
    terminalFontSize: readIntPref(SSH_PREF_KEYS.terminalFontSize, 13, 10, 20),
    terminalScrollback: readIntPref(SSH_PREF_KEYS.terminalScrollback, 10000, 1000, 50000),
    terminalCursorStyle: pickEnum(readPref(SSH_PREF_KEYS.terminalCursorStyle, "block"), ["block", "underline", "bar"] as const, "block"),
    terminalRightClick: pickEnum(readPref(SSH_PREF_KEYS.terminalRightClick, "menu"), ["menu", "paste", "paste_menu"] as const, "menu"),
    keepaliveSec: readIntPref(SSH_PREF_KEYS.keepaliveSec, 30, 0, 300),
    preserveScrollbackOnReconnect: readPref(SSH_PREF_KEYS.preserveScrollbackOnReconnect, "true") === "true",
    shellIntegrationPolicy: pickEnum(readPref(SSH_PREF_KEYS.shellIntegrationPolicy, "ask"), ["ask", "enabled", "off"] as const, "ask"),
    zmodemEnabled: readPref(SSH_PREF_KEYS.zmodemEnabled, "false") === "true",
    monitorIntervalSec: readIntPref(SSH_PREF_KEYS.monitorIntervalSec, 5, 3, 60),
    sftpConflictPolicy: pickEnum(readPref(SSH_PREF_KEYS.sftpConflictPolicy, "ask"), ["ask", "overwrite", "skip", "rename"] as const, "ask"),
    sftpTransferConcurrency: readIntPref(SSH_PREF_KEYS.sftpTransferConcurrency, 3, 1, 6),
    vaultIdleLock: pickEnum(readPref(SSH_PREF_KEYS.vaultIdleLock, "off"), ["off", "1m", "5m", "15m", "30m"] as const, "off"),
    providerOsKeychain: readPref(SSH_PREF_KEYS.providerOsKeychain, "true") === "true",
    providerKeePassXC: readPref(SSH_PREF_KEYS.providerKeePassXC, "false") === "true",
    providerOnePassword: readPref(SSH_PREF_KEYS.providerOnePassword, "false") === "true",
  };
}

const FONT_SIZE_OPTIONS = ["10", "11", "12", "13", "14", "15", "16", "18", "20"].map((v) => ({ value: v, label: `${v}px` }));
const SCROLLBACK_OPTIONS = [
  { value: "1000", label: "1,000 行" },
  { value: "5000", label: "5,000 行" },
  { value: "10000", label: "10,000 行（默认）" },
  { value: "20000", label: "20,000 行" },
  { value: "50000", label: "50,000 行" },
];
const CURSOR_STYLE_OPTIONS: Array<{ value: SshCursorStylePref; label: string }> = [
  { value: "block", label: "块状" },
  { value: "underline", label: "下划线" },
  { value: "bar", label: "竖线" },
];
const RIGHT_CLICK_OPTIONS: Array<{ value: SshRightClickPref; label: string }> = [
  { value: "menu", label: "打开右键菜单" },
  { value: "paste", label: "直接粘贴剪贴板" },
  { value: "paste_menu", label: "无选区粘贴 / 有选区复制" },
];
const KEEPALIVE_OPTIONS = [
  { value: "0", label: "关闭" },
  { value: "15", label: "15 秒" },
  { value: "30", label: "30 秒（推荐）" },
  { value: "60", label: "60 秒" },
  { value: "120", label: "120 秒" },
];
const SHELL_INTEGRATION_OPTIONS: Array<{ value: SshShellIntegrationPolicy; label: string }> = [
  { value: "ask", label: "首次询问" },
  { value: "enabled", label: "默认启用" },
  { value: "off", label: "关闭" },
];
const MONITOR_INTERVAL_OPTIONS = [
  { value: "3", label: "3 秒（高频）" },
  { value: "5", label: "5 秒（默认）" },
  { value: "10", label: "10 秒" },
  { value: "15", label: "15 秒" },
  { value: "30", label: "30 秒" },
  { value: "60", label: "60 秒（低负载）" },
];
const SFTP_CONFLICT_OPTIONS: Array<{ value: SshSftpConflictPolicy; label: string }> = [
  { value: "ask", label: "每次询问" },
  { value: "overwrite", label: "覆盖目标文件" },
  { value: "skip", label: "跳过已有文件" },
  { value: "rename", label: "自动重命名保留" },
];
const SFTP_CONCURRENCY_OPTIONS = [
  { value: "1", label: "1 并发（串行）" },
  { value: "2", label: "2 并发" },
  { value: "3", label: "3 并发（默认）" },
  { value: "4", label: "4 并发" },
  { value: "6", label: "6 并发" },
];
const IDLE_LOCK_OPTIONS: Array<{ value: SshVaultIdleLockPref; label: string }> = [
  { value: "off", label: "关闭自动锁屏" },
  { value: "1m", label: "闲置 1 分钟" },
  { value: "5m", label: "闲置 5 分钟" },
  { value: "15m", label: "闲置 15 分钟" },
  { value: "30m", label: "闲置 30 分钟" },
];
const EXTERNAL_PROVIDERS = [
  {
    key: "providerOsKeychain" as const,
    title: "操作系统 Keychain / Windows 凭据管理器",
    description: "默认原生加密存储与 ssh-agent 转发支持",
    ariaLabel: "启用操作系统 Keychain 提供方",
  },
  {
    key: "providerKeePassXC" as const,
    title: "KeePassXC Secret Service / Browser IPC",
    description: "从本地已解锁的 KeePassXC 数据库检索主机口令或 SSH Key",
    ariaLabel: "启用 KeePassXC 提供方",
  },
  {
    key: "providerOnePassword" as const,
    title: "1Password SSH Agent / CLI",
    description: "通过本机 1Password Agent Socket 委托签名（私钥永不离开 1Password）",
    ariaLabel: "启用 1Password 提供方",
  },
];

function configStatusBadge(src: {
  enabled: boolean;
  hostCount: number;
  lastError?: string;
}): { label: string; color: string; bg: string } {
  if (src.lastError) return { label: "读取失败", color: "var(--danger)", bg: "color-mix(in srgb, var(--danger) 12%, transparent)" };
  if (!src.enabled) return { label: "已禁用", color: "var(--text-muted)", bg: "var(--bg-active)" };
  if (src.hostCount > 0) return { label: "已同步", color: "var(--success)", bg: "color-mix(in srgb, var(--success) 12%, transparent)" };
  return { label: "未发现主机", color: "var(--warning)", bg: "color-mix(in srgb, var(--warning) 12%, transparent)" };
}

export function SshTab({ highlightedAnchor }: { highlightedAnchor: string | null }) {
  const showToast = useAppStore((s) => s.showToast);
  const configSources = useSshStore((s) => s.configSources);
  const vaultUnlocked = useSshStore((s) => s.vaultUnlocked);
  const refreshConfigSources = useSshStore((s) => s.refreshConfigSources);
  const rescanSshConfig = useSshStore((s) => s.rescanSshConfig);

  const [rescanning, setRescanning] = useState(false);
  const [prefs, setPrefs] = useState<SshSettingsPreferences>(() => readSshSettingsPreferences());

  useEffect(() => {
    void refreshConfigSources();
  }, [refreshConfigSources]);

  const updatePref = <K extends keyof SshSettingsPreferences>(field: K, value: SshSettingsPreferences[K]) => {
    setPrefs((prev) => ({ ...prev, [field]: value }));
    writePref(SSH_PREF_KEYS[field], String(value));
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      const res = await rescanSshConfig();
      if (res.ok) showToast("已重新扫描 ~/.ssh/config 主机配置");
    } finally {
      setRescanning(false);
    }
  };

  const surfaceBoxStyle = { backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-hairline)" };

  return (
    <div data-testid="settings-ssh-tab">
      <SettingsSection
        id="ssh-config-sources"
        title="~/.ssh/config 自动发现"
        description="自动解析本地 OpenSSH 配置文件及 Include 子文件中的主机别名、跳板机与私钥路径，仅在宿主机本地只读同步。"
        highlighted={highlightedAnchor === "ssh-config-sources"}
        rightSlot={
          <button
            type="button"
            data-testid="ssh-rescan-config-btn"
            disabled={rescanning}
            onClick={() => void handleRescan()}
            className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium"
            style={{ borderColor: "var(--border-default)", color: "var(--text-secondary)" }}
          >
            <RefreshCw className={`size-3.5 ${rescanning ? "animate-spin" : ""}`} />
            <span>{rescanning ? "扫描中…" : "立即重扫"}</span>
          </button>
        }
      >
        <SettingsRow
          title="已发现的配置源"
          description="修改 ~/.ssh/config 后会自动增量刷新；也可随时手动触发重扫。"
          below={
            configSources.length === 0 ? (
              <div className="rounded-xl border px-3.5 py-3 text-[12.5px]" style={{ ...surfaceBoxStyle, color: "var(--text-secondary)" }}>
                尚未检测到有效的 ~/.ssh/config 主机条目，可点击右上角「立即重扫」重新读取。
              </div>
            ) : (
              <div className="divide-y rounded-xl border" style={surfaceBoxStyle}>
                {configSources.map((src) => {
                  const badge = configStatusBadge(src);
                  return (
                    <div
                      key={src.id}
                      data-testid={`ssh-config-source-${src.path}`}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                      style={{ borderColor: "var(--border-hairline)" }}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <FileCode2 className="size-4 shrink-0" style={{ color: "var(--text-muted)" }} />
                        <div className="min-w-0">
                          <div className="truncate font-mono text-[12.5px]" style={{ color: "var(--text-primary)" }}>{src.path}</div>
                          {src.lastError && <div className="mt-0.5 truncate text-[11.5px]" style={{ color: "var(--danger)" }}>{src.lastError}</div>}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-[11.5px]" style={{ color: "var(--text-secondary)" }}>{src.hostCount} 台主机</span>
                        <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ color: badge.color, backgroundColor: badge.bg }}>{badge.label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          }
        />
      </SettingsSection>

      <SettingsSection
        id="ssh-terminal-defaults"
        title="终端默认设置"
        description="应用于新打开的 SSH 终端会话（与 K8s 工作台共享单活跃 WebGL 终端渲染池）。"
        highlighted={highlightedAnchor === "ssh-terminal-defaults"}
      >
        <SettingsRow
          title="默认终端字号"
          description="控制等宽字体渲染大小（10px – 20px）。"
          control={<SettingsSelect ariaLabel="SSH 终端字号" testId="ssh-terminal-fontsize-select" value={String(prefs.terminalFontSize)} options={FONT_SIZE_OPTIONS} onChange={(val) => updatePref("terminalFontSize", Number.parseInt(val, 10))} />}
        />
        <SettingsRow
          title="终端回滚缓冲区"
          description="单个 SSH 标签页在内存中保留的最大历史行数。"
          control={<SettingsSelect ariaLabel="SSH 终端回滚行数" testId="ssh-terminal-scrollback-select" value={String(prefs.terminalScrollback)} options={SCROLLBACK_OPTIONS} onChange={(val) => updatePref("terminalScrollback", Number.parseInt(val, 10))} />}
        />
        <SettingsRow
          title="光标样式"
          description="终端输入光标的默认形态。"
          control={<SettingsSegmentedControl value={prefs.terminalCursorStyle} options={CURSOR_STYLE_OPTIONS} testIdPrefix="ssh-cursor-style" onChange={(val) => updatePref("terminalCursorStyle", val)} />}
        />
        <SettingsRow
          title="右键行为"
          description="在终端区域点击鼠标右键时的默认交互。"
          control={<SettingsSelect ariaLabel="SSH 终端右键行为" testId="ssh-right-click-select" value={prefs.terminalRightClick} options={RIGHT_CLICK_OPTIONS} onChange={(val) => updatePref("terminalRightClick", val)} />}
          below={
            <div className="flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-[12px] leading-[18px]" style={{ ...surfaceBoxStyle, color: "var(--text-secondary)" }}>
              <Keyboard className="mt-0.5 size-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
              <div>
                <span className="font-medium" style={{ color: "var(--text-primary)" }}>快捷键冲突保护：</span>
                当焦点位于终端（<code className="font-mono">.xterm</code>）或远程编辑器（<code className="font-mono">.monaco-editor</code>）内时，
                <code className="font-mono">Ctrl+C</code>、<code className="font-mono">Ctrl+R</code>、<code className="font-mono">Ctrl+W</code>、<code className="font-mono">Esc</code> 及 Vim 按键会直接透传至远端，不会被 Navis 全局快捷键拦截。
              </div>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="ssh-connection-shell"
        title="连接保活与 Shell 增强"
        description="控制心跳探测、断线重连体验，以及交互式 Shell 协议增强策略。"
        highlighted={highlightedAnchor === "ssh-connection-shell"}
      >
        <SettingsRow
          title="SSH Keepalive 心跳间隔"
          description="定期发送保活包以防止 NAT / 防火墙回收空闲连接。"
          control={<SettingsSelect ariaLabel="SSH Keepalive 间隔" testId="ssh-keepalive-select" value={String(prefs.keepaliveSec)} options={KEEPALIVE_OPTIONS} onChange={(val) => updatePref("keepaliveSec", Number.parseInt(val, 10))} />}
        />
        <SettingsRow
          title="断线重连时保留历史输出"
          description="网络闪断或系统休眠唤醒后，在原终端缓冲区底部续写而不清空上下文。"
          control={<ToggleSwitch checked={prefs.preserveScrollbackOnReconnect} ariaLabel="断线重连时保留历史输出" onChange={(checked) => updatePref("preserveScrollbackOnReconnect", checked)} />}
        />
        <SettingsRow
          title="Shell Integration (OSC 633)"
          description="解析远端目录与命令块边界，支持 SFTP 跟随目录和失败命令一键 AI 诊断。默认首次连接主机时询问。"
          control={<SettingsSegmentedControl value={prefs.shellIntegrationPolicy} options={SHELL_INTEGRATION_OPTIONS} testIdPrefix="ssh-shell-integration" onChange={(val) => updatePref("shellIntegrationPolicy", val)} />}
        />
        <SettingsRow
          title="ZMODEM (rz / sz) 传输识别"
          description="默认关闭以避免二进制日志误触发弹窗；按需开启后可在终端内直接响应 rz / sz 传输。"
          control={<ToggleSwitch checked={prefs.zmodemEnabled} ariaLabel="启用 ZMODEM 传输识别" onChange={(checked) => updatePref("zmodemEnabled", checked)} />}
        />
      </SettingsSection>

      <SettingsSection
        id="ssh-monitor-sftp"
        title="无 Agent 监控与 SFTP 默认值"
        description="配置 XTMON/1 无 Agent 探针采样节拍及 SFTP 批量传输默认行为。"
        highlighted={highlightedAnchor === "ssh-monitor-sftp"}
      >
        <SettingsRow
          title="监控基础采集间隔"
          description="探针会自动根据远端负载退避并在终端输入时静默，保障低开销。"
          control={<SettingsSelect ariaLabel="监控基础采集间隔" testId="ssh-monitor-interval-select" value={String(prefs.monitorIntervalSec)} options={MONITOR_INTERVAL_OPTIONS} onChange={(val) => updatePref("monitorIntervalSec", Number.parseInt(val, 10))} />}
        />
        <SettingsRow
          title="SFTP 文件冲突默认策略"
          description="上传或跨机传输遇到同名文件时的默认处理方式。"
          control={<SettingsSelect ariaLabel="SFTP 文件冲突策略" testId="ssh-sftp-conflict-select" value={prefs.sftpConflictPolicy} options={SFTP_CONFLICT_OPTIONS} onChange={(val) => updatePref("sftpConflictPolicy", val)} />}
        />
        <SettingsRow
          title="上传 / 下载最大并发数"
          description="单个传输队列中同时运行的 SFTP 并发通道上限。"
          control={<SettingsSelect ariaLabel="SFTP 传输并发数" testId="ssh-sftp-concurrency-select" value={String(prefs.sftpTransferConcurrency)} options={SFTP_CONCURRENCY_OPTIONS} onChange={(val) => updatePref("sftpTransferConcurrency", Number.parseInt(val, 10))} />}
        />
      </SettingsSection>

      <SettingsSection
        id="ssh-vault-security"
        title="凭据安全与密钥库"
        description="SSH 密码与私钥由操作系统原生 DPAPI / Keychain 硬件封存，永不进入 Micro-VM 或明文落盘。"
        highlighted={highlightedAnchor === "ssh-vault-security"}
      >
        <SettingsRow
          title="本地加密密钥库状态"
          description="每机独立 256-bit DEK 经 Win32 DPAPI / macOS Keychain 封装，并采用 AES-256-GCM 加密凭据。"
          control={
            <span
              data-testid="ssh-vault-status-badge"
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium"
              style={{
                borderColor: vaultUnlocked ? "color-mix(in srgb, var(--success) 32%, transparent)" : "color-mix(in srgb, var(--warning) 32%, transparent)",
                backgroundColor: vaultUnlocked ? "color-mix(in srgb, var(--success) 10%, transparent)" : "color-mix(in srgb, var(--warning) 10%, transparent)",
                color: vaultUnlocked ? "var(--success)" : "var(--warning)",
              }}
            >
              {vaultUnlocked ? <ShieldCheck className="size-3.5" /> : <Lock className="size-3.5" />}
              <span>{vaultUnlocked ? "已解封（OS 加密保护）" : "未解封（已锁定）"}</span>
            </span>
          }
        />
        <SettingsRow
          title="闲置自动锁屏"
          description="超过指定无操作时长后要求重新确认访问 SSH 敏感操作与凭据库。"
          control={<SettingsSelect ariaLabel="SSH 闲置锁屏超时" testId="ssh-vault-idle-lock-select" value={prefs.vaultIdleLock} options={IDLE_LOCK_OPTIONS} onChange={(val) => updatePref("vaultIdleLock", val)} />}
        />
        <SettingsRow
          title="外部凭据提供方集成"
          description="启用后在连接主机或解析私钥口令时按序查询对应的外部密钥管理器。"
          below={
            <div className="divide-y rounded-xl border" style={surfaceBoxStyle}>
              {EXTERNAL_PROVIDERS.map((provider) => (
                <div key={provider.key} className="flex items-center justify-between gap-4 px-3.5 py-2.5" style={{ borderColor: "var(--border-hairline)" }}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>{provider.title}</div>
                    <div className="text-[12px]" style={{ color: "var(--text-secondary)" }}>{provider.description}</div>
                  </div>
                  <ToggleSwitch checked={prefs[provider.key]} ariaLabel={provider.ariaLabel} onChange={(checked) => updatePref(provider.key, checked)} />
                </div>
              ))}
            </div>
          }
        />
      </SettingsSection>
    </div>
  );
}
