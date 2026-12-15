import { Check, Copy, Fingerprint, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSshStore } from "../../store/useSshStore";
import { Button, ConfirmDialog } from "../ui";

/**
 * Global handshake-blocking host key verification modal (`first_seen` vs `changed`).
 * Subscribes to `useSshStore.pendingHostKeyPrompt` and sends `hostkey.decide` over `/ws/ssh`.
 */
export function SshHostKeyVerifyDialog() {
  const prompt = useSshStore((s) => s.pendingHostKeyPrompt);
  const hosts = useSshStore((s) => s.hosts);
  const submitHostKeyDecision = useSshStore((s) => s.submitHostKeyDecision);

  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const decidedPromptIdRef = useRef<string | null>(null);

  useEffect(() => {
    setRiskAcknowledged(false);
    setCopiedKey(null);
    if (!prompt) {
      decidedPromptIdRef.current = null;
    }
  }, [prompt]);

  const matchedHost = prompt
    ? hosts.find((h) => h.id === prompt.hostId)
    : undefined;
  const isChanged = prompt?.reason === "changed";

  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText?.(value);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1500);
  };

  const handleClose = () => {
    if (!prompt) return;
    if (decidedPromptIdRef.current === prompt.promptId) return;
    decidedPromptIdRef.current = prompt.promptId;
    submitHostKeyDecision(prompt.promptId, "reject");
  };

  const handleConfirmSave = () => {
    if (!prompt) return;
    if (isChanged && !riskAcknowledged) {
      return {
        ok: false,
        error: "请先勾选风险确认复选框，确认您已核实远端主机指纹变更。",
      };
    }
    decidedPromptIdRef.current = prompt.promptId;
    submitHostKeyDecision(prompt.promptId, "accept_save");
    return { ok: true };
  };

  const handleAcceptOnce = () => {
    if (!prompt) return;
    decidedPromptIdRef.current = prompt.promptId;
    submitHostKeyDecision(prompt.promptId, "accept_once");
  };

  return (
    <ConfirmDialog
      open={prompt !== null}
      onClose={handleClose}
      onConfirm={handleConfirmSave}
      tone={isChanged ? "danger" : "info"}
      title={
        isChanged
          ? "主机密钥指纹变更警告"
          : "验证远端 SSH 主机指纹"
      }
      description={
        isChanged
          ? "远端主机的公钥指纹与本地 known_hosts 已保存记录不一致，可能存在中间人攻击 (MITM) 或远端系统已重装。"
          : "首次连接该主机，请核对下方 SSH 主机指纹，确认无误后再建立连接。"
      }
      target={
        prompt
          ? {
              kind: prompt.keyType,
              name: matchedHost
                ? `${matchedHost.title} (${prompt.hostPort})`
                : prompt.hostPort,
            }
          : undefined
      }
      impactNote={
        isChanged
          ? "继续连接并覆盖指纹将替换本地 known_hosts 中的旧记录；如非计划内重装/更换密钥，请立即拒绝连接。"
          : undefined
      }
      checkboxes={
        isChanged
          ? [
              {
                id: "ssh-hostkey-mitm-ack",
                label: "我已核实该主机更换了密钥或重装系统，确认覆盖旧指纹",
                description: "覆盖后将信任新指纹并写入本地 known_hosts",
                checked: riskAcknowledged,
                onChange: setRiskAcknowledged,
              },
            ]
          : undefined
      }
      confirmLabel={isChanged ? "覆盖并信任" : "信任并保存"}
      cancelLabel="拒绝"
    >
      {prompt && (
        <div
          data-testid="ssh-hostkey-dialog-body"
          className="space-y-2.5 text-[11.5px]"
        >
          {isChanged && prompt.previousSha256 && (
            <div
              className="rounded-lg border px-2.5 py-2"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor:
                  "color-mix(in srgb, var(--danger) 30%, transparent)",
              }}
            >
              <div
                className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold"
                style={{ color: "var(--danger)" }}
              >
                <ShieldAlert className="size-3.5 shrink-0" />
                <span>已保存旧指纹 (SHA256)</span>
              </div>
              <div
                className="break-all font-mono text-[11px]"
                style={{ color: "var(--text-primary)" }}
              >
                {prompt.previousSha256}
              </div>
            </div>
          )}

          <div
            className="rounded-lg border px-2.5 py-2"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span
                className="flex items-center gap-1.5 text-[11px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                <Fingerprint className="size-3.5 shrink-0" />
                <span>{isChanged ? "新主机指纹 (SHA256)" : "SHA256 指纹"}</span>
              </span>
              <button
                type="button"
                onClick={() => copyText("sha256", prompt.sha256)}
                className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {copiedKey === "sha256" ? (
                  <>
                    <Check className="size-3" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3" />
                    <span>复制</span>
                  </>
                )}
              </button>
            </div>
            <div
              data-testid="ssh-hostkey-sha256"
              className="select-all break-all font-mono text-[11px]"
              style={{ color: "var(--text-primary)" }}
            >
              {prompt.sha256}
            </div>
          </div>

          {prompt.md5 && (
            <div
              className="rounded-lg border px-2.5 py-2"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <span
                  className="text-[11px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  MD5 指纹
                </span>
                <button
                  type="button"
                  onClick={() => copyText("md5", prompt.md5)}
                  className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {copiedKey === "md5" ? (
                    <>
                      <Check className="size-3" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>
              <div
                data-testid="ssh-hostkey-md5"
                className="select-all break-all font-mono text-[11px]"
                style={{ color: "var(--text-primary)" }}
              >
                {prompt.md5}
              </div>
            </div>
          )}

          {!isChanged && (
            <div className="flex items-center justify-between pt-1">
              <span
                className="text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                如为临时主机，可仅信任本次会话而不写入 known_hosts
              </span>
              <Button
                variant="secondary"
                size="xs"
                onClick={handleAcceptOnce}
                data-testid="ssh-hostkey-accept-once-btn"
              >
                仅本次信任
              </Button>
            </div>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
