import type {
  SshCommandHistoryItem,
  SshQuickCommand,
} from "@navis/ipc-contract";
import { CornerDownLeft, Lock, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import {
  getSshCompletions,
  type SshCompletionItem,
} from "../../lib/sshAutocomplete";
import { IconButton } from "../ui";

export interface SshQuickInputBarProps {
  hostId: string;
  open: boolean;
  initialText?: string;
  initialTextVersion?: number;
  passwordPromptActive?: boolean;
  onClose: () => void;
  onExecute: (command: string) => void;
}

const SOURCE_LABELS: Record<SshCompletionItem["source"], string> = {
  spec: "CLI",
  quick_command: "快捷",
  history: "历史",
};

export function SshQuickInputBar({
  hostId,
  open,
  initialText = "",
  initialTextVersion = 0,
  passwordPromptActive = false,
  onClose,
  onExecute,
}: SshQuickInputBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [line, setLine] = useState(initialText);
  const [suggestions, setSuggestions] = useState<SshCompletionItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [quickCommands, setQuickCommands] = useState<SshQuickCommand[]>([]);
  const [history, setHistory] = useState<SshCommandHistoryItem[]>([]);

  useEffect(() => {
    if (!open) return;
    if (initialText) {
      setLine(initialText);
    }
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, initialText, initialTextVersion]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const api = getNavisApi().ssh;
    void Promise.allSettled([
      api.listQuickCommands?.() ?? Promise.resolve([]),
      api.listCommandHistory?.({ hostId, limit: 100 }) ?? Promise.resolve([]),
    ]).then(([qcRes, histRes]) => {
      if (cancelled) return;
      if (qcRes.status === "fulfilled" && Array.isArray(qcRes.value)) {
        setQuickCommands(qcRes.value);
      }
      if (histRes.status === "fulfilled" && Array.isArray(histRes.value)) {
        setHistory(histRes.value);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, hostId]);

  useEffect(() => {
    if (!open || passwordPromptActive || !line.trim()) {
      setSuggestions([]);
      setSelectedIndex(0);
      return;
    }
    let cancelled = false;
    void getSshCompletions({
      line,
      quickCommands,
      history,
      passwordPromptActive,
      limit: 6,
    })
      .then((items) => {
        if (cancelled) return;
        setSuggestions(items);
        setSelectedIndex(0);
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, line, quickCommands, history, passwordPromptActive]);

  if (!open) return null;

  const acceptSuggestion = (item: SshCompletionItem) => {
    setLine(item.insertText);
    setSuggestions([]);
    setSelectedIndex(0);
    inputRef.current?.focus();
  };

  const handleSubmit = () => {
    if (!line.trim()) return;
    onExecute(line);
    setLine("");
    setSuggestions([]);
    setSelectedIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Tab" && suggestions.length > 0 && !passwordPromptActive) {
      e.preventDefault();
      const target = suggestions[selectedIndex] ?? suggestions[0];
      if (target) acceptSuggestion(target);
      return;
    }
    if (e.key === "ArrowDown" && suggestions.length > 0) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % suggestions.length);
      return;
    }
    if (e.key === "ArrowUp" && suggestions.length > 0) {
      e.preventDefault();
      setSelectedIndex(
        (prev) => (prev - 1 + suggestions.length) % suggestions.length,
      );
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (suggestions.length > 0) {
        setSuggestions([]);
      } else {
        onClose();
      }
      return;
    }
    // Decision #5 Option A: Enter ALWAYS sends current line and NEVER auto-accepts a completion
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div
      data-testid="ssh-quick-input-bar"
      className="relative shrink-0 border-t px-2.5 py-1.5"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {suggestions.length > 0 && !passwordPromptActive && (
        <div
          data-testid="ssh-quick-input-suggestions"
          role="listbox"
          aria-label="命令补全建议"
          className="absolute right-2.5 bottom-full left-2.5 z-30 mb-1 max-h-48 overflow-y-auto rounded-xl border p-1"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          {suggestions.map((item, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  acceptSuggestion(item);
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11.5px]"
                style={{
                  backgroundColor: active ? "var(--bg-active)" : "transparent",
                  color: "var(--text-primary)",
                }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="shrink-0 rounded px-1 py-0.2 font-mono text-[9.5px] font-medium"
                    style={{
                      backgroundColor: "var(--bg-hover)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {SOURCE_LABELS[item.source]}
                  </span>
                  <span className="truncate font-mono font-medium">
                    {item.label}
                  </span>
                  <span
                    className="truncate text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.description}
                  </span>
                </span>
                <span
                  className="shrink-0 rounded border px-1 font-mono text-[9.5px]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  Tab
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <Terminal
          className="size-3.5 shrink-0"
          style={{ color: "var(--text-muted)" }}
        />
        <input
          ref={inputRef}
          type="text"
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            passwordPromptActive
              ? "检测到密码/口令提示，已暂停自动补全…"
              : "输入命令（Tab 接受补全，Enter 发送至终端）…"
          }
          aria-label="终端快捷命令输入"
          data-testid="ssh-quick-input-field"
          className="h-6 min-w-0 flex-1 rounded-md border px-2 font-mono text-[11.5px] outline-none"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        />
        {passwordPromptActive && (
          <span
            data-testid="ssh-quick-input-pwd-guard"
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
            style={{
              backgroundColor: "var(--warning-soft)",
              color: "var(--warning)",
            }}
          >
            <Lock className="size-2.5" />
            <span>防泄漏</span>
          </span>
        )}
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!line.trim()}
          data-testid="ssh-quick-input-send-btn"
          className="cds-ghost-btn inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-[11px] font-medium disabled:opacity-40"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <CornerDownLeft className="size-3" />
          <span>发送</span>
        </button>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="关闭快捷输入栏"
          onClick={onClose}
          icon={<X className="size-3" />}
        />
      </div>
    </div>
  );
}
