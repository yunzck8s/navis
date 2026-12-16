import type {
  ApprovalDecision,
  PendingApproval,
  PendingDialog,
} from "@navis/ipc-contract";
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  FileText,
  FlaskConical,
  FolderTree,
  GitCompare,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { cn } from "../../lib/utils";
import { ApprovalCard, ElicitationCard } from "../ApprovalCard";
import { NavisLogo } from "../NavisLogo";

export const SUGGESTION_SETS = [
  [
    {
      icon: ShieldCheck,
      label: "以只读模式审计当前工作区的安全边界与依赖风险",
      prompt:
        "请以只读方式审计当前挂载的项目目录，梳理整体架构、潜在安全风险与优化建议，并附上文件路径说明。",
    },
    {
      icon: FileText,
      label: "解析报错日志并输出结构化复盘报告",
      prompt:
        "请分析我上传的日志文件，梳理异常时间线与根因，并在 outputs/ 中输出一份结构化复盘报告。",
    },
    {
      icon: BarChart3,
      label: "清洗整理 CSV / JSON 数据并汇总关键指标",
      prompt:
        "请分析上传的 CSV/JSON 数据，清洗异常记录并汇总关键指标，生成整理后的表格输出至 outputs/。",
    },
    {
      icon: FolderTree,
      label: "优先只读诊断服务与集群异常，给出可验证修复方案",
      prompt:
        "请优先执行只读诊断，排查当前服务或集群的异常现象并给出可验证的修复方案。",
    },
  ],
  [
    {
      icon: CalendarClock,
      label: "创建一个每日早间系统健康巡检定时任务",
      prompt:
        "帮我设计一个定时任务方案：每天早上只读检查关键服务与用量账本，发现异常时整理摘要。",
    },
    {
      icon: GitCompare,
      label: "对比近期分支改动并生成代码审校清单",
      prompt:
        "请以只读方式对比工作区近期改动，聚焦并发边界、错误处理与回归风险输出审校清单。",
    },
    {
      icon: FlaskConical,
      label: "检查核心模块并补充边界测试用例",
      prompt:
        "请阅读当前项目核心模块代码与现有测试，补充边界条件测试并运行验证。",
    },
    {
      icon: Sparkles,
      label: "沉淀当前团队规范为可复用的 Cowork 技能包",
      prompt:
        "请结合当前目录结构与规范，在 outputs/ 中起草一份可复用的 Cowork 技能包设计方案。",
    },
  ],
];

interface ChatEmptyStageProps {
  greeting: string;
  draft: string;
  sessionApprovals: PendingApproval[];
  sessionDialogs: PendingDialog[];
  persistentComposer: ReactNode;
  onDecideApproval: (
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
    updatedInput?: Record<string, unknown>,
  ) => void;
  onAnswerDialog: (
    dialogId: string,
    answer: {
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    },
  ) => void;
  onHoverPromptChange: (prompt: string | null) => void;
  onSelectSuggestion: (prompt: string) => void;
}

export function ChatEmptyStage({
  greeting,
  draft,
  sessionApprovals,
  sessionDialogs,
  persistentComposer,
  onDecideApproval,
  onAnswerDialog,
  onHoverPromptChange,
  onSelectSuggestion,
}: ChatEmptyStageProps) {
  const reducedMotion = useReducedMotion();
  const [suggestionSetIdx, setSuggestionSetIdx] = useState(0);
  const [arriveKey, setArriveKey] = useState(0);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeSuggestions =
    SUGGESTION_SETS[suggestionSetIdx % SUGGESTION_SETS.length];

  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-12"
      data-testid="cowork-empty-stage"
    >
      <div className="flex w-full max-w-[720px] flex-col items-center">
        <div
          className={cn(
            "flex flex-col items-center",
            !reducedMotion && "cds-greeting-in",
          )}
        >
          <NavisLogo size="lg" className="mb-4" />
          <h1
            data-testid="empty-greeting"
            className="mb-2 text-center text-[26px] font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            {greeting}
          </h1>
          <p
            className="mb-6 text-center text-[13px]"
            style={{ color: "var(--text-secondary)" }}
          >
            挂载安全工作目录，在本地 Micro-VM 沙箱中完成代码审校、日志诊断与报告输出
          </p>
        </div>

        {(sessionApprovals.length > 0 || sessionDialogs.length > 0) && (
          <div className="cds-approval-promote mb-4 w-full space-y-3">
            {sessionApprovals.map((approval, idx) => (
              <ApprovalCard
                key={approval.id}
                approval={approval}
                isPrimary={idx === 0}
                onDecide={onDecideApproval}
              />
            ))}
            {sessionDialogs.map((dialog) => (
              <ElicitationCard
                key={dialog.id}
                dialog={dialog}
                onAnswer={onAnswerDialog}
              />
            ))}
          </div>
        )}

        {persistentComposer}

        <div
          data-testid="cowork-suggestions"
          className="mt-5 w-full max-w-[700px]"
        >
          <div className="mb-1.5 flex items-center justify-between px-2.5">
            <span
              className="text-[11.5px] font-medium"
              style={{ color: "var(--text-muted)" }}
            >
              为你推荐
            </span>
            <button
              type="button"
              data-testid="shuffle-suggestions-btn"
              onClick={() => {
                setSuggestionSetIdx((i) => i + 1);
                setArriveKey((k) => k + 1);
              }}
              className="cds-ghost-btn rounded-md px-2 py-0.5 text-[11.5px]"
            >
              换一组
            </button>
          </div>

          <ul
            key={arriveKey}
            className={cn(
              "space-y-0.5",
              arriveKey > 0 && !reducedMotion && "cds-arrive",
            )}
          >
            {activeSuggestions.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.label}>
                  <button
                    type="button"
                    onMouseEnter={() => {
                      if (hoverTimerRef.current) {
                        clearTimeout(hoverTimerRef.current);
                      }
                      hoverTimerRef.current = setTimeout(() => {
                        if (!draft.trim()) {
                          onHoverPromptChange(item.prompt);
                        }
                      }, 240);
                    }}
                    onMouseLeave={() => {
                      if (hoverTimerRef.current) {
                        clearTimeout(hoverTimerRef.current);
                      }
                      onHoverPromptChange(null);
                    }}
                    onClick={() => {
                      if (hoverTimerRef.current) {
                        clearTimeout(hoverTimerRef.current);
                      }
                      onHoverPromptChange(null);
                      onSelectSuggestion(item.prompt);
                    }}
                    className="cds-ghost-btn group flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-lg"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      <span
                        className="truncate text-[13px]"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {item.label}
                      </span>
                    </span>
                    <ArrowRight
                      className={cn(
                        "size-3.5 shrink-0 opacity-0 group-hover:opacity-100",
                        !reducedMotion &&
                          "-translate-x-1 transition-all duration-150 group-hover:translate-x-0",
                      )}
                      style={{ color: "var(--text-muted)" }}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
