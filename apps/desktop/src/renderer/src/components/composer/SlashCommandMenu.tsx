import type { SkillInfo } from "@navis/ipc-contract";
import { motion } from "motion/react";
import { createPopoverVariants } from "../../lib/motion/variants";
import { cn } from "../../lib/utils";

export const SLASH_COMMANDS = [
  {
    id: "tree",
    cmd: "/tree",
    desc: "打开可视化 JSONL 会话分支树，切换或分叉历史节点",
    group: "上下文与分支",
  },
  {
    id: "compact",
    cmd: "/compact",
    desc: "压缩当前会话上下文（支持 /compact [焦点说明]）",
    group: "上下文与分支",
  },
  {
    id: "fork",
    cmd: "/fork",
    desc: "从当前叶节点分叉为独立新会话（零污染源会话）",
    group: "上下文与分支",
  },
  {
    id: "context",
    cmd: "/context",
    desc: "打开上下文面板，查看 Token 构成、AGENTS.md 与已激活技能",
    group: "上下文与分支",
  },
  {
    id: "memory",
    cmd: "/memory",
    desc: "查看或编辑当前会话加载的 Markdown 记忆",
    group: "上下文与分支",
  },
  {
    id: "mount",
    cmd: "/mount",
    desc: "挂载本地工作文件夹到当前任务",
    group: "工作区与设置",
  },
  {
    id: "models",
    cmd: "/models",
    desc: "打开模型与推理强度统一面板",
    group: "工作区与设置",
  },
  {
    id: "settings",
    cmd: "/settings",
    desc: "打开 Navis 设置（模型 / 外观 / 沙箱）",
    group: "工作区与设置",
  },
  {
    id: "clear",
    cmd: "/clear",
    desc: "清空当前输入框草稿",
    group: "工作区与设置",
  },
] as const;

export type BuiltinSlashCommandId = (typeof SLASH_COMMANDS)[number]["id"];
export type SlashCommandId = BuiltinSlashCommandId | `skill:${string}`;

export interface SlashCommandEntry {
  id: SlashCommandId;
  cmd: string;
  desc: string;
  group: string;
  skillName?: string;
}

export function buildSlashCommandList(
  skills?: readonly SkillInfo[],
): SlashCommandEntry[] {
  const builtins: SlashCommandEntry[] = SLASH_COMMANDS.map((c) => ({ ...c }));
  const enabledSkills = (skills ?? []).filter((sk) => sk.enabled);
  const skillEntries: SlashCommandEntry[] = enabledSkills.map((sk) => ({
    id: `skill:${sk.id}` as SlashCommandId,
    cmd: `/skill:${sk.id}`,
    desc: sk.description || `激活技能 ${sk.name}`,
    group: "已启用技能 (SKILL.md)",
    skillName: sk.name,
  }));
  return [...builtins, ...skillEntries];
}

interface SlashCommandMenuProps {
  commands: ReadonlyArray<SlashCommandEntry>;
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
    <motion.div
      id="slash-command-listbox"
      role="listbox"
      aria-label="快捷命令"
      data-testid="slash-command-menu"
      variants={createPopoverVariants(centered ? "bottom" : "top")}
      initial="initial"
      animate="animate"
      exit="exit"
      className={cn(
        "cds-popover-panel absolute left-3 z-30 max-h-72 w-80 overflow-y-auto rounded-2xl p-1.5",
        centered
          ? "top-full mt-2 origin-top-left"
          : "bottom-full mb-2 origin-bottom-left",
      )}
    >
      {commands.map((item, idx) => {
        const selected = idx === activeIndex;
        const showGroupHeader =
          idx === 0 || commands[idx - 1]?.group !== item.group;
        return (
          <div key={item.id}>
            {showGroupHeader && (
              <div
                className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-medium"
                style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
              >
                {item.group}
              </div>
            )}
            <button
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
              <div className="flex items-center justify-between gap-2">
                <span
                  className="font-mono text-[12px] font-medium"
                  style={{ color: "var(--accent)" }}
                >
                  {item.cmd}
                </span>
                {item.skillName && (
                  <span
                    className="truncate text-[10.5px]"
                    style={{
                      color: "var(--ink-secondary, var(--text-secondary))",
                    }}
                  >
                    {item.skillName}
                  </span>
                )}
              </div>
              <span
                className="truncate text-[11px]"
                style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
              >
                {item.desc}
              </span>
            </button>
          </div>
        );
      })}
    </motion.div>
  );
}
