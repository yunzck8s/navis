import { KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSshStore } from "../../store/useSshStore";
import { FormDialog } from "../ui";

/**
 * Global keyboard-interactive / 2FA challenge dialog subscribed to
 * `useSshStore.pendingAuth2faPrompt`.
 */
export function Ssh2faDialog() {
  const prompt = useSshStore((s) => s.pendingAuth2faPrompt);
  const hosts = useSshStore((s) => s.hosts);
  const submitAuth2faReply = useSshStore((s) => s.submitAuth2faReply);

  const [answers, setAnswers] = useState<string[]>([]);
  const repliedPromptIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (prompt) {
      setAnswers(prompt.prompts.map(() => ""));
    } else {
      setAnswers([]);
      repliedPromptIdRef.current = null;
    }
  }, [prompt]);

  const matchedHost = prompt
    ? hosts.find((h) => h.id === prompt.hostId)
    : undefined;

  const handleClose = () => {
    if (!prompt) return;
    if (repliedPromptIdRef.current === prompt.promptId) return;
    repliedPromptIdRef.current = prompt.promptId;
    submitAuth2faReply(prompt.promptId, [], true);
  };

  const handleSubmit = () => {
    if (!prompt) return;
    repliedPromptIdRef.current = prompt.promptId;
    submitAuth2faReply(prompt.promptId, answers, false);
    return { ok: true };
  };

  return (
    <FormDialog
      open={prompt !== null}
      onClose={handleClose}
      onSubmit={handleSubmit}
      title={prompt?.name?.trim() || "SSH 交互式 / 双因素认证"}
      subtitle={
        matchedHost
          ? `${matchedHost.title} (${matchedHost.username}@${matchedHost.host}:${matchedHost.port})`
          : prompt?.hostId
      }
      icon={<KeyRound className="size-4" />}
      submitLabel="提交验证"
      cancelLabel="取消连接"
    >
      {prompt && (
        <div data-testid="ssh-2fa-dialog-body" className="space-y-3">
          {prompt.instruction && (
            <div
              className="rounded-lg border px-3 py-2 text-[12px] leading-relaxed whitespace-pre-wrap"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-secondary)",
              }}
            >
              {prompt.instruction}
            </div>
          )}

          {prompt.prompts.length === 0 ? (
            <p
              className="text-[12px]"
              style={{ color: "var(--text-secondary)" }}
            >
              远端主机请求确认继续认证流程。
            </p>
          ) : (
            <div className="space-y-2.5">
              {prompt.prompts.map((item, idx) => (
                <label
                  key={`${prompt.promptId}-${idx}`}
                  className="block space-y-1"
                >
                  <span
                    className="block text-[12px] font-medium"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {item.prompt || `验证项 ${idx + 1}`}
                  </span>
                  <input
                    type={item.echo ? "text" : "password"}
                    value={answers[idx] ?? ""}
                    autoFocus={idx === 0}
                    autoComplete="one-time-code"
                    onChange={(e) => {
                      const val = e.target.value;
                      setAnswers((prev) => {
                        const next = [...prev];
                        next[idx] = val;
                        return next;
                      });
                    }}
                    className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12.5px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </FormDialog>
  );
}
