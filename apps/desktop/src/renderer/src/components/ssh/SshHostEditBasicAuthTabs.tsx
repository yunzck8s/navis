import type {
  SshAuthType,
  SshEnvTag,
  SshExternalVaultProvider,
  SshGroup,
  SshHostSummary,
  SshIdentitySummary,
  SshShellIntegrationMode,
} from "@navis/ipc-contract";
import { KeyRound } from "lucide-react";
import { OPS_ACCENT_PALETTE, OPS_ENV_OPTIONS } from "../../lib/opsTheme";
import { Button } from "../ui";
import { openCredentialsDialog } from "./sshUiEvents";

export interface SshHostFormState {
  title: string;
  hostname: string;
  port: string;
  username: string;
  groupId: string;
  envTag: SshEnvTag;
  colorAccent: string;
  favorite: boolean;
  note: string;
  authType: SshAuthType;
  password: string;
  privateKey: string;
  passphrase: string;
  identityId: string;
  identityFilePath: string;
  extProvider: SshExternalVaultProvider;
  extReference: string;
  clearSecret: boolean;
  proxyJumpChain: string[];
  proxyUrl: string;
  disableProxy: boolean;
  initialCwd: string;
  startupCommand: string;
  termType: string;
  encoding: "utf-8" | "gbk";
  verifyHostKey: boolean;
  forwardAgent: boolean;
  keepaliveIntervalSec: string;
  keepaliveCountMax: string;
  connectTimeoutSec: string;
  shellIntegration: SshShellIntegrationMode;
  enableZmodem: boolean;
  enableMonitor: boolean;
}

export type PatchHostForm = (patch: Partial<SshHostFormState>) => void;

const INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none";
const MONO_INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none";
const INPUT_STYLE = {
  backgroundColor: "var(--bg-canvas)",
  borderColor: "var(--border-default)",
  color: "var(--text-primary)",
};

export function SshHostBasicTab({
  form,
  patch,
  groups,
}: {
  form: SshHostFormState;
  patch: PatchHostForm;
  groups: SshGroup[];
}) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            主机别名
          </span>
          <input
            type="text"
            value={form.title}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="例如：prod-api-01"
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            所属分组
          </span>
          <select
            value={form.groupId}
            onChange={(e) => patch({ groupId: e.target.value })}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            <option value="">未分组</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="grid grid-cols-12 gap-3">
        <label className="col-span-6 space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            主机地址 (IP / 域名) *
          </span>
          <input
            type="text"
            value={form.hostname}
            onChange={(e) => patch({ hostname: e.target.value })}
            placeholder="10.0.1.10 或 server.example.com"
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="col-span-2 space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            端口
          </span>
          <input
            type="number"
            min={1}
            max={65535}
            value={form.port}
            onChange={(e) => patch({ port: e.target.value })}
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="col-span-4 space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            用户名 *
          </span>
          <input
            type="text"
            value={form.username}
            onChange={(e) => patch({ username: e.target.value })}
            placeholder="root"
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            环境标签（PROD 自动启用高危护栏）
          </span>
          <select
            value={form.envTag}
            onChange={(e) => patch({ envTag: e.target.value as SshEnvTag })}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            {OPS_ENV_OPTIONS.map((opt) => (
              <option key={opt.value || "none"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            矿石识别色
          </span>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => patch({ colorAccent: "" })}
              className="rounded-md border px-2 py-0.5 text-[11px]"
              style={{
                backgroundColor: !form.colorAccent
                  ? "var(--bg-active)"
                  : "var(--bg-canvas)",
                borderColor: !form.colorAccent
                  ? "var(--accent)"
                  : "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              自动
            </button>
            {OPS_ACCENT_PALETTE.map((swatch) => {
              const selected = form.colorAccent === swatch.hex;
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  onClick={() => patch({ colorAccent: swatch.hex })}
                  title={swatch.name}
                  aria-label={`选择颜色 ${swatch.name}`}
                  className="size-5 cursor-pointer rounded-full transition-transform hover:scale-110"
                  style={{
                    backgroundColor: swatch.hex,
                    boxShadow: selected
                      ? "0 0 0 2px var(--bg-elevated), 0 0 0 3.5px var(--accent)"
                      : undefined,
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      <label className="block space-y-1">
        <span
          className="block text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          备注
        </span>
        <textarea
          rows={2}
          value={form.note}
          onChange={(e) => patch({ note: e.target.value })}
          placeholder="用途、所在可用区、业务线说明…"
          className={INPUT_CLASS}
          style={INPUT_STYLE}
        />
      </label>

      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={form.favorite}
          onChange={(e) => patch({ favorite: e.target.checked })}
          className="size-3.5 accent-[var(--accent)]"
        />
        <span style={{ color: "var(--text-primary)" }}>加入收藏列表</span>
      </label>
    </div>
  );
}

export function SshHostAuthTab({
  form,
  patch,
  host,
  identities,
}: {
  form: SshHostFormState;
  patch: PatchHostForm;
  host: SshHostSummary | null;
  identities: SshIdentitySummary[];
}) {
  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span
          className="block text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          认证方式
        </span>
        <select
          value={form.authType}
          onChange={(e) => patch({ authType: e.target.value as SshAuthType })}
          className={INPUT_CLASS}
          style={INPUT_STYLE}
        >
          <option value="password">密码认证 (Password)</option>
          <option value="private_key">私钥认证 (Private Key)</option>
          <option value="identity">引用凭据库身份 (Identity)</option>
          <option value="agent">
            本机 SSH Agent (Named Pipe / SSH_AUTH_SOCK)
          </option>
          <option value="interactive">
            交互式认证 / 2FA (Keyboard-Interactive)
          </option>
          <option value="external_vault">
            外部凭据库 (Keychain / KeePassXC / 1Password)
          </option>
        </select>
      </label>

      {form.authType === "password" && (
        <label className="block space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            登录密码
          </span>
          <input
            type="password"
            value={form.password}
            onChange={(e) => patch({ password: e.target.value })}
            placeholder={
              host?.hasSecret ? "留空保持现有加密密码不变" : "输入 SSH 登录密码"
            }
            className={MONO_INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>
      )}

      {form.authType === "private_key" && (
        <div className="space-y-2.5">
          <label className="block space-y-1">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              私钥 PEM 内容（加密存入凭据库）
            </span>
            <textarea
              rows={5}
              value={form.privateKey}
              onChange={(e) => patch({ privateKey: e.target.value })}
              placeholder={
                host?.hasSecret
                  ? "留空保持现有加密私钥"
                  : "-----BEGIN OPENSSH PRIVATE KEY-----"
              }
              className="w-full rounded-lg border p-2 font-mono text-[11px] outline-none"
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
                私钥口令（可选）
              </span>
              <input
                type="password"
                value={form.passphrase}
                onChange={(e) => patch({ passphrase: e.target.value })}
                placeholder={host?.hasPassphrase ? "留空保持现有口令" : "可选"}
                className={MONO_INPUT_CLASS}
                style={INPUT_STYLE}
              />
            </label>

            <label className="space-y-1">
              <span
                className="block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                本机私钥路径 (IdentityFile)
              </span>
              <input
                type="text"
                value={form.identityFilePath}
                onChange={(e) => patch({ identityFilePath: e.target.value })}
                placeholder="~/.ssh/id_ed25519"
                className={MONO_INPUT_CLASS}
                style={INPUT_STYLE}
              />
            </label>
          </div>
        </div>
      )}

      {form.authType === "identity" && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span
              className="text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              选择托管凭据
            </span>
            <Button
              variant="ghost"
              size="xs"
              leftIcon={<KeyRound className="size-3" />}
              onClick={() => openCredentialsDialog("identities")}
            >
              管理凭据库
            </Button>
          </div>
          <select
            value={form.identityId}
            onChange={(e) => patch({ identityId: e.target.value })}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            <option value="">请选择凭据…</option>
            {identities.map((id) => (
              <option key={id.id} value={id.id}>
                {id.name} ({id.kind}
                {id.username ? ` · ${id.username}` : ""})
              </option>
            ))}
          </select>
        </div>
      )}

      {form.authType === "agent" && (
        <div
          className="rounded-xl border px-3 py-2.5 text-[11.5px] leading-relaxed"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          自动连接本机 SSH Agent：Windows 通过{" "}
          <code className="font-mono">\\.\pipe\openssh-ssh-agent</code> /
          Pageant，macOS 与 Linux 通过{" "}
          <code className="font-mono">SSH_AUTH_SOCK</code>。
        </div>
      )}

      {form.authType === "interactive" && (
        <div
          className="rounded-xl border px-3 py-2.5 text-[11.5px] leading-relaxed"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          握手期间遇到 OTP / 动态口令挑战时，将自动弹出交互式验证弹窗（最长等待 10 分钟）。
        </div>
      )}

      {form.authType === "external_vault" && (
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              外部凭据库类型
            </span>
            <select
              value={form.extProvider}
              onChange={(e) =>
                patch({
                  extProvider: e.target.value as SshExternalVaultProvider,
                })
              }
              className={INPUT_CLASS}
              style={INPUT_STYLE}
            >
              <option value="os_keychain">OS Keychain / 凭据管理器</option>
              <option value="keepassxc">KeePassXC CLI</option>
              <option value="onepassword">1Password CLI (op)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              条目引用 *
            </span>
            <input
              type="text"
              value={form.extReference}
              onChange={(e) => patch({ extReference: e.target.value })}
              placeholder="op://Vault/Item/password"
              className={MONO_INPUT_CLASS}
              style={INPUT_STYLE}
            />
          </label>
        </div>
      )}

      {host?.hasSecret && (
        <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11.5px]">
          <input
            type="checkbox"
            checked={form.clearSecret}
            onChange={(e) => patch({ clearSecret: e.target.checked })}
            className="size-3.5 accent-[var(--danger)]"
          />
          <span style={{ color: "var(--danger)" }}>
            清除此主机已保存的加密凭据
          </span>
        </label>
      )}
    </div>
  );
}
