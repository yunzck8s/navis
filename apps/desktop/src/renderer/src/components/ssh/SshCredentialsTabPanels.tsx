import type {
  SshIdentityKind,
  SshIdentitySummary,
  SshKeyAlgorithm,
  SshKeyPairResult,
  SshKnownHost,
} from "@navis/ipc-contract";
import {
  Check,
  Copy,
  Fingerprint,
  KeyRound,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Button, EmptyState, IconButton } from "../ui";

export const IDENTITY_KIND_LABELS: Record<SshIdentityKind, string> = {
  password: "密码",
  private_key: "私钥",
  interactive: "交互认证",
};

const INPUT_CLASS =
  "w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none";
const INPUT_STYLE = {
  backgroundColor: "var(--bg-canvas)",
  borderColor: "var(--border-default)",
  color: "var(--text-primary)",
};

export function IdentitiesTabPanel({
  identities,
  copiedId,
  onCopy,
  onCreate,
  onEdit,
  onDelete,
}: {
  identities: SshIdentitySummary[];
  copiedId: string | null;
  onCopy: (key: string, val: string) => void;
  onCreate: () => void;
  onEdit: (item: SshIdentitySummary) => void;
  onDelete: (item: SshIdentitySummary) => void;
}) {
  if (identities.length === 0) {
    return (
      <EmptyState
        icon={<KeyRound className="size-5" />}
        title="暂无托管 SSH 凭据"
        description="创建可复用的密码或私钥身份，供多台主机统一引用。"
        action={
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="size-3.5" />}
            onClick={onCreate}
          >
            新增第一条凭据
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-2">
      {identities.map((item) => (
        <div
          key={item.id}
          className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span
                className="truncate text-[13px] font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                {item.name}
              </span>
              <span
                className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--text-secondary)",
                }}
              >
                {IDENTITY_KIND_LABELS[item.kind]}
              </span>
              {item.hasSecret && (
                <span
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]"
                  style={{
                    backgroundColor: "var(--success-soft)",
                    color: "var(--success)",
                  }}
                >
                  <ShieldCheck className="size-3" />
                  已加密托管
                </span>
              )}
            </div>
            <div
              className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {item.username && <span>用户: {item.username}</span>}
              {item.publicKeyFingerprint && (
                <span className="truncate">{item.publicKeyFingerprint}</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {item.publicKey && (
              <Button
                variant="ghost"
                size="xs"
                leftIcon={
                  copiedId === `pub-${item.id}` ? (
                    <Check className="size-3" />
                  ) : (
                    <Copy className="size-3" />
                  )
                }
                onClick={() => onCopy(`pub-${item.id}`, item.publicKey ?? "")}
              >
                公钥
              </Button>
            )}
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={`编辑凭据 ${item.name}`}
              onClick={() => onEdit(item)}
              icon={<Pencil className="size-3.5" />}
            />
            <IconButton
              size="xs"
              variant="danger-ghost"
              aria-label={`删除凭据 ${item.name}`}
              onClick={() => onDelete(item)}
              icon={<Trash2 className="size-3.5" />}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function KeygenTabPanel({
  copiedId,
  onCopy,
  onGenerate,
}: {
  copiedId: string | null;
  onCopy: (key: string, val: string) => void;
  onGenerate: (req: {
    name: string;
    algorithm: SshKeyAlgorithm;
    username?: string;
    passphrase?: string;
    comment?: string;
  }) => Promise<{ ok: boolean; data?: SshKeyPairResult; error?: string }>;
}) {
  const [keyName, setKeyName] = useState("");
  const [keyAlgo, setKeyAlgo] = useState<SshKeyAlgorithm>("ed25519");
  const [keyUsername, setKeyUsername] = useState("");
  const [keyPassphrase, setKeyPassphrase] = useState("");
  const [keyComment, setKeyComment] = useState("navis-ssh");
  const [generating, setGenerating] = useState(false);
  const [generatedKey, setGeneratedKey] = useState<SshKeyPairResult | null>(
    null,
  );
  const [keygenError, setKeygenError] = useState<string | null>(null);

  const handleGenerate = async () => {
    if (!keyName.trim()) {
      setKeygenError("请输入新密钥凭据名称");
      return;
    }
    setKeygenError(null);
    setGenerating(true);
    try {
      const res = await onGenerate({
        name: keyName.trim(),
        algorithm: keyAlgo,
        username: keyUsername.trim() || undefined,
        passphrase: keyPassphrase || undefined,
        comment: keyComment.trim() || undefined,
      });
      if (!res.ok || !res.data) {
        setKeygenError(res.error ?? "生成密钥失败");
        return;
      }
      setGeneratedKey(res.data);
      setKeyName("");
      setKeyPassphrase("");
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="space-y-4 text-[12px]">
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
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="例如：prod-ops-ed25519"
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            密钥算法
          </span>
          <select
            value={keyAlgo}
            onChange={(e) => setKeyAlgo(e.target.value as SshKeyAlgorithm)}
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          >
            <option value="ed25519">Ed25519（推荐）</option>
            <option value="rsa4096">RSA-4096（传统兼容）</option>
          </select>
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            默认用户名（可选）
          </span>
          <input
            type="text"
            value={keyUsername}
            onChange={(e) => setKeyUsername(e.target.value)}
            placeholder="root / deploy"
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>

        <label className="space-y-1">
          <span
            className="block text-[11.5px] font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            私钥保护口令（可选）
          </span>
          <input
            type="password"
            value={keyPassphrase}
            onChange={(e) => setKeyPassphrase(e.target.value)}
            placeholder="留空则无口令"
            className={INPUT_CLASS}
            style={INPUT_STYLE}
          />
        </label>
      </div>

      <label className="block space-y-1">
        <span
          className="block text-[11.5px] font-medium"
          style={{ color: "var(--text-secondary)" }}
        >
          公钥注释
        </span>
        <input
          type="text"
          value={keyComment}
          onChange={(e) => setKeyComment(e.target.value)}
          className={`${INPUT_CLASS} font-mono`}
          style={INPUT_STYLE}
        />
      </label>

      {keygenError && (
        <div
          className="rounded-lg border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor:
              "color-mix(in srgb, var(--danger) 30%, transparent)",
            color: "var(--danger)",
          }}
        >
          {keygenError}
        </div>
      )}

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          loading={generating}
          leftIcon={<KeyRound className="size-3.5" />}
          onClick={() => void handleGenerate()}
        >
          生成密钥对并存入凭据库
        </Button>
      </div>

      {generatedKey && (
        <div
          className="space-y-2 rounded-xl border p-3"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[12px] font-semibold"
              style={{ color: "var(--success)" }}
            >
              已生成并加密托管：{generatedKey.identity.name} (
              {generatedKey.algorithm})
            </span>
            <Button
              variant="secondary"
              size="xs"
              leftIcon={
                copiedId === "gen-pub" ? (
                  <Check className="size-3" />
                ) : (
                  <Copy className="size-3" />
                )
              }
              onClick={() => onCopy("gen-pub", generatedKey.publicKey)}
            >
              {copiedId === "gen-pub" ? "已复制公钥" : "复制公钥"}
            </Button>
          </div>
          <div
            className="font-mono text-[11px]"
            style={{ color: "var(--text-secondary)" }}
          >
            SHA256: {generatedKey.sha256Fingerprint}
          </div>
          <textarea
            readOnly
            rows={3}
            value={generatedKey.publicKey}
            className="w-full rounded-lg border p-2 font-mono text-[11px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          />
        </div>
      )}
    </div>
  );
}

export function KnownHostsTabPanel({
  knownHosts,
  copiedId,
  onCopy,
  onRemove,
}: {
  knownHosts: SshKnownHost[];
  copiedId: string | null;
  onCopy: (key: string, val: string) => void;
  onRemove: (item: SshKnownHost) => void;
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return knownHosts;
    return knownHosts.filter(
      (k) =>
        k.hostPort.toLowerCase().includes(q) ||
        k.keyType.toLowerCase().includes(q) ||
        k.sha256Fingerprint.toLowerCase().includes(q),
    );
  }, [knownHosts, query]);

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
          style={{ color: "var(--text-muted)" }}
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索主机地址、算法或 SHA256 指纹…"
          className="w-full rounded-lg border py-1.5 pr-3 pl-8 text-[12px] outline-none"
          style={INPUT_STYLE}
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Fingerprint className="size-5" />}
          title="暂无已信任的主机指纹"
          description="首次连接主机并点击「信任并保存」后，其公钥指纹将显示在此处。"
        />
      ) : (
        <div className="space-y-2">
          {filtered.map((kh) => (
            <div
              key={kh.hostPort}
              className="flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono text-[12.5px] font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {kh.hostPort}
                  </span>
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: "var(--bg-hover)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {kh.keyType}
                  </span>
                </div>
                <div
                  className="break-all font-mono text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  SHA256: {kh.sha256Fingerprint}
                </div>
                {kh.md5Fingerprint && (
                  <div
                    className="break-all font-mono text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    MD5: {kh.md5Fingerprint}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={`复制 ${kh.hostPort} 指纹`}
                  onClick={() => onCopy(`kh-${kh.hostPort}`, kh.sha256Fingerprint)}
                  icon={
                    copiedId === `kh-${kh.hostPort}` ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )
                  }
                />
                <IconButton
                  size="xs"
                  variant="danger-ghost"
                  aria-label={`移除 ${kh.hostPort}`}
                  onClick={() => onRemove(kh)}
                  icon={<Trash2 className="size-3.5" />}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
