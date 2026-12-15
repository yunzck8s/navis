import type {
  SshHostSummary,
  SshShellIntegrationMode,
} from "@navis/ipc-contract";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Button, IconButton } from "../ui";
import type { PatchHostForm, SshHostFormState } from "./SshHostEditBasicAuthTabs";

const INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none";
const MONO_INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none";
const INPUT_STYLE = {
  backgroundColor: "var(--bg-canvas)",
  borderColor: "var(--border-default)",
  color: "var(--text-primary)",
};

export function SshHostProxyTab({
  form,
  patch,
  hosts,
  currentHostId,
}: {
  form: SshHostFormState;
  patch: PatchHostForm;
  hosts: SshHostSummary[];
  currentHostId?: string;
}) {
  const [nextHopId, setNextHopId] = useState("");
  const selectableHops = hosts.filter(
    (h) => h.id !== currentHostId && !form.proxyJumpChain.includes(h.id),
  );

  const moveHop = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= form.proxyJumpChain.length) return;
    const copy = [...form.proxyJumpChain];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    patch({ proxyJumpChain: copy });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div
          className="text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          ProxyJump 多跳跳板机链（最多 20 跳，按顺序逐跳隧道拨号）
        </div>
        <div className="flex items-center gap-2">
          <select
            value={nextHopId}
            onChange={(e) => setNextHopId(e.target.value)}
            className="flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
            style={INPUT_STYLE}
          >
            <option value="">选择已保存主机作为跳板机…</option>
            {selectableHops.map((h) => (
              <option key={h.id} value={h.id}>
                {h.title} ({h.username}@{h.host}:{h.port})
              </option>
            ))}
          </select>
          <Button
            variant="secondary"
            size="sm"
            disabled={!nextHopId || form.proxyJumpChain.length >= 20}
            leftIcon={<Plus className="size-3.5" />}
            onClick={() => {
              if (!nextHopId) return;
              patch({ proxyJumpChain: [...form.proxyJumpChain, nextHopId] });
              setNextHopId("");
            }}
          >
            添加跳板
          </Button>
        </div>

        {form.proxyJumpChain.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {form.proxyJumpChain.map((hopId, idx) => {
              const hopHost = hosts.find((h) => h.id === hopId);
              return (
                <div
                  key={hopId}
                  className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-muted)",
                      }}
                    >
                      Hop {idx + 1}
                    </span>
                    <span
                      className="truncate text-[12px] font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {hopHost
                        ? `${hopHost.title} (${hopHost.host}:${hopHost.port})`
                        : hopId}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton
                      size="xs"
                      variant="ghost"
                      disabled={idx === 0}
                      aria-label="上移跳板"
                      onClick={() => moveHop(idx, -1)}
                      icon={<ArrowUp className="size-3" />}
                    />
                    <IconButton
                      size="xs"
                      variant="ghost"
                      disabled={idx === form.proxyJumpChain.length - 1}
                      aria-label="下移跳板"
                      onClick={() => moveHop(idx, 1)}
                      icon={<ArrowDown className="size-3" />}
                    />
                    <IconButton
                      size="xs"
                      variant="danger-ghost"
                      aria-label="移除跳板"
                      onClick={() =>
                        patch({
                          proxyJumpChain: form.proxyJumpChain.filter(
                            (id) => id !== hopId,
                          ),
                        })
                      }
                      icon={<Trash2 className="size-3" />}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div
        className="space-y-2 border-t pt-3"
        style={{ borderColor: "var(--border-hairline)" }}
      >
        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            网络代理 URL（SOCKS5 / HTTP CONNECT，留空则沿用系统代理）
          </span>
          <input
            type="text"
            value={form.proxyUrl}
            onChange={(e) => patch({ proxyUrl: e.target.value })}
            disabled={form.disableProxy}
            placeholder="socks5://127.0.0.1:1080 或 http://127.0.0.1:7890"
            className={`${MONO_INPUT_CLASS} disabled:opacity-50`}
            style={INPUT_STYLE}
          />
        </label>

        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={form.disableProxy}
            onChange={(e) => patch({ disableProxy: e.target.checked })}
            className="size-3.5 accent-[var(--accent)]"
          />
          <span style={{ color: "var(--text-primary)" }}>
            直连目标（忽略系统代理与自定义代理 URL）
          </span>
        </label>
      </div>
    </div>
  );
}

export function SshHostInitTab({
  form,
  patch,
}: {
  form: SshHostFormState;
  patch: PatchHostForm;
}) {
  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span
          className="block text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          默认工作目录 (initialCwd)
        </span>
        <input
          type="text"
          value={form.initialCwd}
          onChange={(e) => patch({ initialCwd: e.target.value })}
          placeholder="/var/log 或 /srv/app"
          className={MONO_INPUT_CLASS}
          style={INPUT_STYLE}
        />
      </label>

      <label className="block space-y-1">
        <span
          className="block text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          登录后初始化命令 (startupCommand)
        </span>
        <textarea
          rows={3}
          value={form.startupCommand}
          onChange={(e) => patch({ startupCommand: e.target.value })}
          placeholder="例如：tmux attach || tmux new"
          className="w-full rounded-lg border p-2 font-mono text-[11.5px] outline-none"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-default)",
            color: "var(--text-primary)",
          }}
        />
      </label>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            终端类型 (TERM)
          </span>
          <input
            type="text"
            value={form.termType}
            onChange={(e) => patch({ termType: e.target.value })}
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            字符编码
          </span>
          <select
            value={form.encoding}
            onChange={(e) =>
              patch({ encoding: e.target.value as "utf-8" | "gbk" })
            }
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            <option value="utf-8">UTF-8（默认）</option>
            <option value="gbk">GBK（旧版中文主机）</option>
          </select>
        </label>
      </div>
    </div>
  );
}

export function SshHostAdvancedTab({
  form,
  patch,
}: {
  form: SshHostFormState;
  patch: PatchHostForm;
}) {
  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={form.verifyHostKey}
          onChange={(e) => patch({ verifyHostKey: e.target.checked })}
          className="mt-0.5 size-3.5 accent-[var(--accent)]"
        />
        <div>
          <div className="font-medium" style={{ color: "var(--text-primary)" }}>
            启用 known_hosts 主机指纹验证（推荐）
          </div>
          <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            首次连接或指纹变更时暂停握手并弹窗确认，防范 MITM 攻击
          </div>
        </div>
      </label>

      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={form.forwardAgent}
          onChange={(e) => patch({ forwardAgent: e.target.checked })}
          className="mt-0.5 size-3.5 accent-[var(--accent)]"
        />
        <div>
          <div className="font-medium" style={{ color: "var(--text-primary)" }}>
            允许 SSH Agent 转发 (ForwardAgent)
          </div>
          <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            默认关闭，仅在受信任跳板机或内网开发环境按需开启
          </div>
        </div>
      </label>

      {form.forwardAgent && (
        <div
          className="flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: "var(--warning-soft)",
            borderColor:
              "color-mix(in srgb, var(--warning) 30%, transparent)",
            color: "var(--warning)",
          }}
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            安全提示：开启 Agent 转发后，远端拥有 root 权限的用户可能在会话期间复用你的本机 SSH Agent 签名能力。请勿在不受信任主机上启用。
          </span>
        </div>
      )}

      <div className="grid grid-cols-3 gap-3 pt-1">
        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            Keepalive 间隔 (秒)
          </span>
          <input
            type="number"
            min={0}
            max={3600}
            value={form.keepaliveIntervalSec}
            onChange={(e) => patch({ keepaliveIntervalSec: e.target.value })}
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            最大丢包次数
          </span>
          <input
            type="number"
            min={1}
            max={100}
            value={form.keepaliveCountMax}
            onChange={(e) => patch({ keepaliveCountMax: e.target.value })}
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            连接超时 (秒)
          </span>
          <input
            type="number"
            min={1}
            max={300}
            value={form.connectTimeoutSec}
            onChange={(e) => patch({ connectTimeoutSec: e.target.value })}
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3 pt-1">
        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            Shell Integration (OSC 633)
          </span>
          <select
            value={form.shellIntegration}
            onChange={(e) =>
              patch({
                shellIntegration: e.target.value as SshShellIntegrationMode,
              })
            }
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            <option value="inherit">沿用全局策略（首次询问）</option>
            <option value="enabled">为此主机启用</option>
            <option value="off">禁用（远端零落盘）</option>
          </select>
        </label>

        <div className="flex flex-col justify-end gap-1.5 pb-0.5">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={form.enableMonitor}
              onChange={(e) => patch({ enableMonitor: e.target.checked })}
              className="size-3.5 accent-[var(--accent)]"
            />
            <span style={{ color: "var(--text-primary)" }}>
              允许无 Agent 监控探针
            </span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={form.enableZmodem}
              onChange={(e) => patch({ enableZmodem: e.target.checked })}
              className="size-3.5 accent-[var(--accent)]"
            />
            <span style={{ color: "var(--text-primary)" }}>
              启用 ZMODEM (rz/sz) 帧侦测
            </span>
          </label>
        </div>
      </div>
    </div>
  );
}
