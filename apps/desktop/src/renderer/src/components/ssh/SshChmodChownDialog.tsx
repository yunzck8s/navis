import type { SshSftpEntry } from "@navis/ipc-contract";
import { ShieldAlert, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import { ConfirmDialog, FormDialog } from "../ui";
import {
  formatOctalMode,
  parseOctalMode,
  shellQuotePosix,
} from "./SshSftpHelpers";

export interface SshChmodChownDialogProps {
  open: boolean;
  hostId: string;
  hostTitle: string;
  isProd: boolean;
  entry: SshSftpEntry | null;
  onClose: () => void;
  onSaved?: () => void;
}

const BIT_ROWS: ReadonlyArray<{
  label: string;
  bits: ReadonlyArray<{ label: string; mask: number }>;
}> = [
  {
    label: "所有者 (Owner)",
    bits: [
      { label: "读 (r)", mask: 0o400 },
      { label: "写 (w)", mask: 0o200 },
      { label: "执行 (x)", mask: 0o100 },
    ],
  },
  {
    label: "所属组 (Group)",
    bits: [
      { label: "读 (r)", mask: 0o040 },
      { label: "写 (w)", mask: 0o020 },
      { label: "执行 (x)", mask: 0o010 },
    ],
  },
  {
    label: "其他 (Other)",
    bits: [
      { label: "读 (r)", mask: 0o004 },
      { label: "写 (w)", mask: 0o002 },
      { label: "执行 (x)", mask: 0o001 },
    ],
  },
];

export function buildChmodChownPreview(opts: {
  path: string;
  octal: string;
  owner: string;
  group: string;
  recursive: boolean;
  useSudo: boolean;
}): string {
  const prefix = opts.useSudo ? "sudo " : "";
  const recFlag = opts.recursive ? "-R " : "";
  const quotedPath = shellQuotePosix(opts.path);
  const parts: string[] = [];

  if (parseOctalMode(opts.octal) !== null) {
    parts.push(`${prefix}chmod ${recFlag}${opts.octal.trim()} ${quotedPath}`);
  }
  const cleanOwner = opts.owner.trim();
  const cleanGroup = opts.group.trim();
  if (cleanOwner || cleanGroup) {
    const spec = cleanGroup ? `${cleanOwner}:${cleanGroup}` : cleanOwner;
    parts.push(`${prefix}chown ${recFlag}${spec} ${quotedPath}`);
  }
  return parts.join(" && ") || "# 未指定权限或属主变更";
}

export function SshChmodChownDialog({
  open,
  hostId,
  hostTitle,
  isProd,
  entry,
  onClose,
  onSaved,
}: SshChmodChownDialogProps) {
  const [modeBits, setModeBits] = useState<number>(0o644);
  const [octalText, setOctalText] = useState("0644");
  const [owner, setOwner] = useState("");
  const [group, setGroup] = useState("");
  const [recursive, setRecursive] = useState(false);
  const [useSudo, setUseSudo] = useState(false);
  const [prodConfirmOpen, setProdConfirmOpen] = useState(false);

  useEffect(() => {
    if (!open || !entry) return;
    const masked = entry.mode & 0o7777;
    setModeBits(masked);
    setOctalText(formatOctalMode(masked));
    setOwner(entry.owner ?? "");
    setGroup(entry.group ?? "");
    setRecursive(false);
    setUseSudo(false);
    setProdConfirmOpen(false);
  }, [open, entry]);

  const parsedOctal = parseOctalMode(octalText);
  const commandPreview = useMemo(
    () =>
      buildChmodChownPreview({
        path: entry?.path ?? "",
        octal: octalText,
        owner,
        group,
        recursive,
        useSudo,
      }),
    [entry?.path, octalText, owner, group, recursive, useSudo],
  );

  const toggleBit = (mask: number) => {
    const next = modeBits ^ mask;
    setModeBits(next);
    setOctalText(formatOctalMode(next));
  };

  const handleOctalChange = (raw: string) => {
    setOctalText(raw);
    const parsed = parseOctalMode(raw);
    if (parsed !== null) {
      setModeBits(parsed);
    }
  };

  const executeChmodChown = async () => {
    if (!entry) return { ok: false, error: "未选择目标文件" };
    if (parsedOctal === null && !owner.trim() && !group.trim()) {
      return { ok: false, error: "请提供合法的八进制权限或属主/属组" };
    }
    try {
      await getNavisApi().ssh.sftpChmodChown({
        hostId,
        path: entry.path,
        ...(parsedOctal !== null ? { mode: parsedOctal } : {}),
        ...(owner.trim() ? { owner: owner.trim() } : {}),
        ...(group.trim() ? { group: group.trim() } : {}),
        recursive,
        useSudo,
      });
      navisToast.success("已更新远端权限与属主", {
        id: `navis:sftp:chmod:${hostId}:${entry.path}`,
        description: entry.path,
      });
      onSaved?.();
      return { ok: true };
    } catch (err) {
      const parsed = parseSshError(err);
      return { ok: false, error: parsed.message };
    }
  };

  const handleSubmit = async () => {
    if (!entry) return { ok: false, error: "未选择目标路径" };
    if (parsedOctal === null && octalText.trim().length > 0) {
      return { ok: false, error: "八进制权限格式无效（应为 3–4 位 0–7 数字，如 0644）" };
    }
    if (recursive && isProd) {
      setProdConfirmOpen(true);
      return {
        ok: false,
        error: "生产环境递归修改 (-R) 需要先在二次安全确认框中完成确认。",
      };
    }
    return executeChmodChown();
  };

  return (
    <>
      <FormDialog
        open={open && entry !== null}
        onClose={onClose}
        onSubmit={handleSubmit}
        title="修改权限与属主 (chmod / chown)"
        subtitle={entry?.path}
        icon={<SlidersHorizontal className="size-4" />}
        maxWidthClass="max-w-[540px]"
        submitLabel="应用变更"
      >
        <div
          data-testid="ssh-chmod-dialog-body"
          className="space-y-3.5 text-[12px]"
        >
          {/* 3x3 Permission Matrix */}
          <div
            className="rounded-xl border p-3"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className="text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                权限矩阵 (r / w / x)
              </span>
              <div className="flex items-center gap-1.5">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  八进制:
                </span>
                <input
                  type="text"
                  value={octalText}
                  onChange={(e) => handleOctalChange(e.target.value)}
                  aria-label="八进制权限"
                  data-testid="ssh-chmod-octal-input"
                  className="w-16 rounded-md border px-2 py-0.5 text-center font-mono text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor:
                      parsedOctal === null
                        ? "var(--danger)"
                        : "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>
            </div>

            <div className="space-y-2">
              {BIT_ROWS.map((row) => (
                <div
                  key={row.label}
                  className="grid grid-cols-4 items-center gap-2"
                >
                  <span
                    className="text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {row.label}
                  </span>
                  {row.bits.map((bit) => (
                    <label
                      key={bit.mask}
                      className="flex cursor-pointer items-center gap-1.5"
                    >
                      <input
                        type="checkbox"
                        checked={(modeBits & bit.mask) !== 0}
                        onChange={() => toggleBit(bit.mask)}
                        className="size-3.5 accent-[var(--accent)]"
                      />
                      <span style={{ color: "var(--text-primary)" }}>
                        {bit.label}
                      </span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* Owner & Group */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span
                className="block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                所有者 (owner)
              </span>
              <input
                type="text"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder="例如：www-data / root"
                aria-label="所有者"
                className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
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
                所属组 (group)
              </span>
              <input
                type="text"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="例如：www-data / staff"
                aria-label="所属组"
                className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </label>
          </div>

          {/* Options */}
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={recursive}
                onChange={(e) => setRecursive(e.target.checked)}
                className="size-3.5 accent-[var(--accent)]"
              />
              <span style={{ color: "var(--text-primary)" }}>
                递归应用至子目录 (-R)
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={useSudo}
                onChange={(e) => setUseSudo(e.target.checked)}
                className="size-3.5 accent-[var(--accent)]"
              />
              <span style={{ color: "var(--text-primary)" }}>
                使用 sudo 提权执行
              </span>
            </label>
          </div>

          {recursive && isProd && (
            <div
              className="flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor:
                  "color-mix(in srgb, var(--danger) 30%, transparent)",
                color: "var(--danger)",
              }}
            >
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>
                生产主机 (PROD) 递归修改权限 (-R) 属于高危变更，提交时需输入主机名二次确认。
              </span>
            </div>
          )}

          {/* Live Command Preview */}
          <div className="space-y-1">
            <span
              className="block text-[11px] font-medium"
              style={{ color: "var(--text-muted)" }}
            >
              实时命令预览
            </span>
            <pre
              data-testid="ssh-chmod-preview"
              className="overflow-x-auto rounded-lg border px-3 py-2 font-mono text-[11.5px] whitespace-pre-wrap break-all"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              {commandPreview}
            </pre>
          </div>
        </div>
      </FormDialog>

      {/* L3 Confirmation for PROD recursive chmod/chown */}
      <ConfirmDialog
        open={prodConfirmOpen}
        onClose={() => setProdConfirmOpen(false)}
        onConfirm={async () => {
          const res = await executeChmodChown();
          if (res.ok) {
            onClose();
          }
          return res;
        }}
        tone="danger"
        title="确认在生产主机执行递归 chmod / chown (-R)"
        description={`即将在生产主机 ${hostTitle} 上递归修改 ${entry?.path ?? ""} 及其所有子目录的权限/属主。`}
        impactNote={commandPreview}
        confirmPhrase={hostTitle || "PROD"}
        confirmLabel="确认递归修改"
      />
    </>
  );
}
