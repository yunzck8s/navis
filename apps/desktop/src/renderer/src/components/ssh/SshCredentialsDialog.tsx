import type {
  SshIdentityKind,
  SshIdentitySummary,
  SshKnownHost,
} from "@navis/ipc-contract";
import { KeyRound, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useSshStore } from "../../store/useSshStore";
import {
  Button,
  ConfirmDialog,
  FormDialog,
  IconButton,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";
import {
  IDENTITY_KIND_LABELS,
  IdentitiesTabPanel,
  KeygenTabPanel,
  KnownHostsTabPanel,
} from "./SshCredentialsTabPanels";
import type { SshCredentialsTab } from "./sshUiEvents";

export interface SshCredentialsDialogProps {
  open: boolean;
  initialTab?: SshCredentialsTab;
  onClose: () => void;
}

const TAB_OPTIONS: readonly SegmentedControlOption<SshCredentialsTab>[] = [
  { value: "identities", label: "登录凭据" },
  { value: "keygen", label: "密钥生成" },
  { value: "known_hosts", label: "已知主机 known_hosts" },
];

export function SshCredentialsDialog({
  open,
  initialTab = "identities",
  onClose,
}: SshCredentialsDialogProps) {
  const identities = useSshStore((s) => s.identities);
  const knownHosts = useSshStore((s) => s.knownHosts);
  const refreshIdentities = useSshStore((s) => s.refreshIdentities);
  const refreshKnownHosts = useSshStore((s) => s.refreshKnownHosts);
  const saveIdentity = useSshStore((s) => s.saveIdentity);
  const deleteIdentity = useSshStore((s) => s.deleteIdentity);
  const generateKeyPair = useSshStore((s) => s.generateKeyPair);
  const removeKnownHost = useSshStore((s) => s.removeKnownHost);

  const [activeTab, setActiveTab] = useState<SshCredentialsTab>(initialTab);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingIdentity, setEditingIdentity] =
    useState<SshIdentitySummary | null>(null);
  const [idName, setIdName] = useState("");
  const [idKind, setIdKind] = useState<SshIdentityKind>("private_key");
  const [idUsername, setIdUsername] = useState("");
  const [idPassword, setIdPassword] = useState("");
  const [idPrivateKey, setIdPrivateKey] = useState("");
  const [idPassphrase, setIdPassphrase] = useState("");
  const [idClearSecret, setIdClearSecret] = useState(false);

  const [pendingDeleteIdentity, setPendingDeleteIdentity] =
    useState<SshIdentitySummary | null>(null);
  const [pendingDeleteKnownHost, setPendingDeleteKnownHost] =
    useState<SshKnownHost | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    void refreshIdentities();
    void refreshKnownHosts();
  }, [open, initialTab, refreshIdentities, refreshKnownHosts]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !editorOpen &&
        !pendingDeleteIdentity &&
        !pendingDeleteKnownHost
      ) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, editorOpen, pendingDeleteIdentity, pendingDeleteKnownHost, onClose]);

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard?.writeText?.(val);
    setCopiedId(key);
    setTimeout(() => {
      setCopiedId((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  const openCreateIdentity = () => {
    setEditingIdentity(null);
    setIdName("");
    setIdKind("private_key");
    setIdUsername("");
    setIdPassword("");
    setIdPrivateKey("");
    setIdPassphrase("");
    setIdClearSecret(false);
    setEditorOpen(true);
  };

  const openEditIdentity = (item: SshIdentitySummary) => {
    setEditingIdentity(item);
    setIdName(item.name);
    setIdKind(item.kind);
    setIdUsername(item.username ?? "");
    setIdPassword("");
    setIdPrivateKey("");
    setIdPassphrase("");
    setIdClearSecret(false);
    setEditorOpen(true);
  };

  const handleSaveIdentity = async () => {
    if (!idName.trim()) return { ok: false, error: "请输入凭据名称" };
    const res = await saveIdentity({
      ...(editingIdentity ? { id: editingIdentity.id } : {}),
      name: idName.trim(),
      kind: idKind,
      username: idUsername.trim() || undefined,
      ...(idKind === "password" && idPassword ? { password: idPassword } : {}),
      ...(idKind === "private_key" && idPrivateKey.trim()
        ? { privateKey: idPrivateKey.trim() }
        : {}),
      ...(idKind === "private_key" && idPassphrase
        ? { passphrase: idPassphrase }
        : {}),
      ...(idClearSecret ? { clearSecret: true } : {}),
    });
    if (!res.ok) return { ok: false, error: res.error ?? "保存凭据失败" };
    return { ok: true };
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <>
      <div
        className="cds-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="SSH 凭据库与已知主机管理"
          data-testid="ssh-credentials-dialog"
          className="cds-dialog-panel flex max-h-[82vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-modal)",
          }}
        >
          <div
            className="flex items-center justify-between gap-3 border-b px-5 py-3.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-2.5">
              <div
                className="flex size-8 items-center justify-center rounded-xl"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <KeyRound className="size-4" />
              </div>
              <div>
                <h2
                  className="text-[14px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  SSH 凭据库与已知主机
                </h2>
                <p
                  className="text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  私钥与密码经本机 OS 密钥库密封后以 AES-256-GCM 加密存储，绝不明文落盘
                </p>
              </div>
            </div>
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="关闭凭据库"
              onClick={onClose}
              icon={<X className="size-4" />}
            />
          </div>

          <div
            className="flex items-center justify-between gap-2 border-b px-5 py-2.5"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <SegmentedControl
              options={TAB_OPTIONS}
              value={activeTab}
              onChange={setActiveTab}
              ariaLabel="凭据库标签页"
            />
            {activeTab === "identities" && (
              <Button
                variant="primary"
                size="xs"
                leftIcon={<Plus className="size-3.5" />}
                onClick={openCreateIdentity}
              >
                新增凭据
              </Button>
            )}
          </div>

          <div className="min-h-[320px] flex-1 overflow-y-auto px-5 py-4">
            {activeTab === "identities" && (
              <IdentitiesTabPanel
                identities={identities}
                copiedId={copiedId}
                onCopy={copyValue}
                onCreate={openCreateIdentity}
                onEdit={openEditIdentity}
                onDelete={setPendingDeleteIdentity}
              />
            )}
            {activeTab === "keygen" && (
              <KeygenTabPanel
                copiedId={copiedId}
                onCopy={copyValue}
                onGenerate={generateKeyPair}
              />
            )}
            {activeTab === "known_hosts" && (
              <KnownHostsTabPanel
                knownHosts={knownHosts}
                copiedId={copiedId}
                onCopy={copyValue}
                onRemove={setPendingDeleteKnownHost}
              />
            )}
          </div>
        </div>
      </div>

      <FormDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        onSubmit={handleSaveIdentity}
        title={editingIdentity ? "编辑 SSH 凭据" : "新增 SSH 凭据"}
        icon={<KeyRound className="size-4" />}
        submitLabel="保存凭据"
      >
        <div className="space-y-3 text-[12px]">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span
                className="block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                凭据名称 *
              </span>
              <input
                type="text"
                value={idName}
                onChange={(e) => setIdName(e.target.value)}
                placeholder="例如：生产集群通用密钥"
                className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </label>
            <label className="space-y-1">
              <span
                className="block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                凭据类型
              </span>
              <select
                value={idKind}
                onChange={(e) => setIdKind(e.target.value as SshIdentityKind)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="private_key">私钥 (Private Key)</option>
                <option value="password">密码 (Password)</option>
                <option value="interactive">交互认证 (2FA)</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span
              className="block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              默认用户名（可选）
            </span>
            <input
              type="text"
              value={idUsername}
              onChange={(e) => setIdUsername(e.target.value)}
              placeholder="root / ubuntu / deploy"
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </label>

          {idKind === "password" && (
            <label className="block space-y-1">
              <span
                className="block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                密码
              </span>
              <input
                type="password"
                value={idPassword}
                onChange={(e) => setIdPassword(e.target.value)}
                placeholder={
                  editingIdentity?.hasSecret
                    ? "留空保持当前已加密密码"
                    : "输入登录密码"
                }
                className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </label>
          )}

          {idKind === "private_key" && (
            <>
              <label className="block space-y-1">
                <span
                  className="block text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  私钥 PEM 内容
                </span>
                <textarea
                  rows={5}
                  value={idPrivateKey}
                  onChange={(e) => setIdPrivateKey(e.target.value)}
                  placeholder={
                    editingIdentity?.hasSecret
                      ? "留空保持当前已加密私钥"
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
              <label className="block space-y-1">
                <span
                  className="block text-[11.5px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  私钥口令（如私钥已加密）
                </span>
                <input
                  type="password"
                  value={idPassphrase}
                  onChange={(e) => setIdPassphrase(e.target.value)}
                  placeholder={
                    editingIdentity?.hasPassphrase ? "留空保持当前口令" : "可选"
                  }
                  className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>
            </>
          )}

          {editingIdentity?.hasSecret && (
            <label className="flex cursor-pointer items-center gap-2 text-[11.5px]">
              <input
                type="checkbox"
                checked={idClearSecret}
                onChange={(e) => setIdClearSecret(e.target.checked)}
                className="size-3.5 accent-[var(--danger)]"
              />
              <span style={{ color: "var(--danger)" }}>
                清除已保存的加密密钥/密码
              </span>
            </label>
          )}
        </div>
      </FormDialog>

      <ConfirmDialog
        open={pendingDeleteIdentity !== null}
        onClose={() => setPendingDeleteIdentity(null)}
        onConfirm={async () => {
          if (!pendingDeleteIdentity) return;
          const res = await deleteIdentity(pendingDeleteIdentity.id);
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        }}
        tone="danger"
        title="删除 SSH 凭据"
        description="删除后引用此凭据的主机需重新选择或填写认证信息。"
        target={
          pendingDeleteIdentity
            ? {
                kind: IDENTITY_KIND_LABELS[pendingDeleteIdentity.kind],
                name: pendingDeleteIdentity.name,
              }
            : undefined
        }
        confirmLabel="确认删除"
      />

      <ConfirmDialog
        open={pendingDeleteKnownHost !== null}
        onClose={() => setPendingDeleteKnownHost(null)}
        onConfirm={async () => {
          if (!pendingDeleteKnownHost) return;
          const res = await removeKnownHost(pendingDeleteKnownHost.hostPort);
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        }}
        tone="warning"
        title="移除已知主机指纹"
        description="移除后下次连接该主机将重新弹出指纹验证弹窗。"
        target={
          pendingDeleteKnownHost
            ? {
                kind: pendingDeleteKnownHost.keyType,
                name: pendingDeleteKnownHost.hostPort,
              }
            : undefined
        }
        confirmLabel="确认移除"
      />
    </>,
    document.body,
  );
}
