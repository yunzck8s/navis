import { cn } from "../../lib/utils";

export const SLASH_COMMANDS = [
  { id: "compact", cmd: "/compact", desc: "压缩当前会话上下文，释放 Token 窗口" },
  { id: "models", cmd: "/models", desc: "打开模型与推理强度统一面板" },
  { id: "settings", cmd: "/settings", desc: "打开 Navis 设置（模型 / 外观 / 沙箱）" },
  { id: "clear", cmd: "/clear", desc: "清空当前输入框草稿" },
] as const;

export type SlashCommandId = (typeof SLASH_COMMANDS)[number]["id"];

interface SlashCommandMenuProps {
  commands: ReadonlyArray<(typeof SLASH_COMMANDS)[number]>;
  activeIndex: number;
  centered: boolean;
  onSelect: (cmdId: SlashCommandId) => void;
}

export function SlashCommandMenu({
  commands,
  activeIndex,
  centered,
  onSelect,
}: SlashCommandMenuProps) {
  if (commands.length === 0) return null;

  return (
    <div
      id="slash-command-listbox"
      role="listbox"
      aria-label="快捷命令"
      data-testid="slash-command-menu"
      className={cn(
        "cds-popover-panel absolute left-3 z-30 w-72 rounded-2xl p-1.5",
        centered
          ? "top-full mt-2 origin-top-left"
          : "bottom-full mb-2 origin-bottom-left",
      )}
    >
      {commands.map((item, idx) => {
        const selected = idx === activeIndex;
        return (
          <button
            key={item.id}
            id={`slash-cmd-opt-${item.id}`}
            type="button"
            role="option"
            aria-selected={selected}
            data-testid={`slash-cmd-${item.id}`}
            onClick={() => onSelect(item.id)}
            className="navis-row-hover flex w-full flex-col rounded-xl px-2.5 py-1.5 text-left"
            style={
              selected ? { backgroundColor: "var(--bg-active)" } : undefined
            }
          >
            <span
              className="font-mono text-[12px] font-medium"
              style={{ color: "var(--accent)" }}
            >
              {item.cmd}
            </span>
            <span
              className="text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {item.desc}
            </span>
          </button>
        );
      })}
    </div>
  );
}
