import type {
  ApprovalDecision,
  ExecutionMode,
  PendingDialog,
} from "@navis/ipc-contract";
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  Cpu,
  FileText,
  FlaskConical,
  Folder,
  FolderTree,
  GitCompare,
  Hexagon,
  Lock,
  type LucideIcon,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { cn } from "../../lib/utils";
import {
  type DecideApprovalOptions,
  type StorePendingApproval,
  useAppStore,
} from "../../store/useAppStore";
import { useK8sStore } from "../../store/useK8sStore";
import { useSshStore } from "../../store/useSshStore";
import { ApprovalCard, ElicitationCard } from "../ApprovalCard";
import { NavisLogo } from "../NavisLogo";
import { NavisIcon } from "../ui/NavisIcon";

export interface SuggestionItem {
  icon: LucideIcon;
  label: string;
  prompt: string;
  tag?: string;
}

export const SUGGESTION_SETS: SuggestionItem[][] = [
  [
    {
      icon: ShieldCheck,
      label: "只读检查项目风险",
      prompt: "请只读检查当前项目，列出安全风险、相关文件和改进建议。",
    },
    {
      icon: FileText,
      label: "分析报错日志",
      prompt:
        "请分析上传的日志，整理异常时间线、根因和修复建议，生成复盘报告。",
    },
    {
      icon: BarChart3,
      label: "整理表格数据",
      prompt: "请清洗上传的 CSV 或 JSON 数据，汇总关键指标并生成表格。",
    },
    {
      icon: FolderTree,
      label: "排查集群异常",
      prompt:
        "请优先执行只读诊断，排查当前服务或集群的异常现象并给出可验证的修复方案。",
    },
  ],
  [
    {
      icon: CalendarClock,
      label: "设计每日巡检",
      prompt:
        "帮我设计一个定时任务方案：每天早上只读检查关键服务与用量账本，发现异常时整理摘要。",
    },
    {
      icon: GitCompare,
      label: "审查近期改动",
      prompt:
        "请以只读方式对比工作区近期改动，聚焦并发边界、错误处理与回归风险输出审校清单。",
    },
    {
      icon: FlaskConical,
      label: "补充边界测试",
      prompt:
        "请阅读当前项目核心模块代码与现有测试，补充边界条件测试并运行验证。",
    },
    {
      icon: Sparkles,
      label: "创建团队技能",
      prompt: "请根据当前项目规范，起草一份可复用的团队技能方案。",
    },
  ],
];

export interface EmptyStageContextOverride {
  k8sClusterName?: string;
  k8sNamespace?: string;
  sshHostAlias?: string;
  executionMode?: ExecutionMode;
  readOnlySession?: boolean;
  mountName?: string;
}

interface ChatEmptyStageProps {
  greeting: string;
  draft: string;
  sessionApprovals: StorePendingApproval[];
  sessionDialogs: PendingDialog[];
  persistentComposer: ReactNode;
  contextOverride?: EmptyStageContextOverride;
  onDecideApproval: (
    approvalId: string,
    decision: ApprovalDecision,
    reasonOrOptions?: string | DecideApprovalOptions,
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
  onSelectSuggestion: (prompt: string) => void;
}

export function ChatEmptyStage({
  greeting,
  draft,
  sessionApprovals,
  sessionDialogs,
  persistentComposer,
  contextOverride,
  onDecideApproval,
  onAnswerDialog,
  onSelectSuggestion,
}: ChatEmptyStageProps) {
  const reducedMotion = useReducedMotion();
  const [suggestionSetIdx, setSuggestionSetIdx] = useState(0);
  const [arriveKey, setArriveKey] = useState(0);

  // Pull live cross-workspace context (K8s, SSH, Workspace mode, read-only session)
  const activeSession = useAppStore((s) => s.activeSession ?? s.draftSession);
  const vmStatus = useAppStore((s) => s.vmStatus);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const k8sClusters = useK8sStore((s) => s.clusters);
  const selectedNsByCluster = useK8sStore((s) => s.selectedNamespacesByCluster);
  const sshActiveTabId = useSshStore((s) => s.activeTabId);
  const sshOpenTabs = useSshStore((s) => s.openTabs);
  const sshHosts = useSshStore((s) => s.hosts);

  const k8sClusterName = useMemo(() => {
    if (contextOverride?.k8sClusterName !== undefined) {
      return contextOverride.k8sClusterName || undefined;
    }
    if (!activeClusterId) return undefined;
    return (
      k8sClusters.find((c) => c.id === activeClusterId)?.name ?? activeClusterId
    );
  }, [contextOverride?.k8sClusterName, activeClusterId, k8sClusters]);

  const k8sNamespace = useMemo(() => {
    if (contextOverride?.k8sNamespace !== undefined) {
      return contextOverride.k8sNamespace || undefined;
    }
    if (!activeClusterId) return undefined;
    const nsList = selectedNsByCluster[activeClusterId];
    return nsList && nsList.length > 0 ? nsList[0] : undefined;
  }, [contextOverride?.k8sNamespace, activeClusterId, selectedNsByCluster]);

  const sshHostAlias = useMemo(() => {
    if (contextOverride?.sshHostAlias !== undefined) {
      return contextOverride.sshHostAlias || undefined;
    }
    const tab = sshOpenTabs.find((t) => t.tabId === sshActiveTabId) ?? sshOpenTabs[0];
    if (!tab) return undefined;
    const host = sshHosts.find((h) => h.id === tab.hostId);
    return host?.title ?? host?.host ?? tab.title;
  }, [contextOverride?.sshHostAlias, sshActiveTabId, sshOpenTabs, sshHosts]);

  const executionMode: ExecutionMode =
    contextOverride?.executionMode ??
    activeSession?.executionMode ??
    vmStatus?.executionMode ??
    "local";

  const readOnlySession = Boolean(
    contextOverride?.readOnlySession ?? activeSession?.readOnlySession,
  );

  const primaryMountName = useMemo(() => {
    if (contextOverride?.mountName !== undefined) {
      return contextOverride.mountName || undefined;
    }
    return activeSession?.mounts.find((m) => m.mode !== "off")?.name;
  }, [contextOverride?.mountName, activeSession?.mounts]);

  // Dynamically prioritize context-aware suggestions on set 0
  const suggestionSets = useMemo<SuggestionItem[][]>(() => {
    const contextual: SuggestionItem[] = [];
    if (k8sClusterName) {
      const nsScope = k8sNamespace ? `（命名空间 ${k8sNamespace}）` : "";
      contextual.push(
        {
          icon: Hexagon,
          label: `巡检 ${k8sClusterName} 异常 Pod`,
          tag: "K8s",
          prompt: `请只读巡检集群 ${k8sClusterName}${nsScope} 中状态异常的 Pod 与近期 Warning Events，定位根因并给出修复建议。`,
        },
        {
          icon: BarChart3,
          label: `检查 ${k8sClusterName} 节点水位`,
          tag: "K8s",
          prompt: `请只读查看集群 ${k8sClusterName} 的节点资源水位、调度状态与潜在驱逐风险。`,
        },
      );
    }
    if (sshHostAlias) {
      contextual.push({
        icon: Terminal,
        label: `诊断 ${sshHostAlias} 主机健康`,
        tag: "SSH",
        prompt: `请只读诊断 SSH 主机 ${sshHostAlias} 的 CPU、内存、磁盘占用及关键 systemd 服务状态。`,
      });
    }
    if (primaryMountName) {
      contextual.push({
        icon: GitCompare,
        label: `梳理 ${primaryMountName} 架构风险`,
        tag: "目录",
        prompt: `请只读梳理已挂载目录 ${primaryMountName} 的核心架构、近期 Git 改动与潜在回归风险。`,
      });
    }

    if (contextual.length === 0) return SUGGESTION_SETS;

    const firstSet = [
      ...contextual.slice(0, 4),
      ...SUGGESTION_SETS[0].slice(0, Math.max(0, 4 - contextual.length)),
    ];
    return [firstSet, ...SUGGESTION_SETS];
  }, [k8sClusterName, k8sNamespace, sshHostAlias, primaryMountName]);

  const activeSuggestions =
    suggestionSets[suggestionSetIdx % suggestionSets.length];

  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-12"
      data-testid="cowork-empty-stage"
    >
      <div className="flex w-full max-w-[720px] flex-col items-center">
        <div
          className={cn(
            "flex flex-col items-center",
            !reducedMotion && "navis-welcome",
            draft && "navis-typing",
          )}
        >
          <NavisLogo size="lg" className="navis-compass mb-4" />
          <h1
            data-testid="empty-greeting"
            className="mb-3 text-center text-[26px] font-semibold tracking-tight"
            style={{ color: "var(--ink-primary)" }}
          >
            {greeting}
          </h1>

          {/* Context-Aware Status Strip */}
          <div
            data-testid="empty-context-strip"
            className="mb-5 flex flex-wrap items-center justify-center gap-1.5 text-[11px]"
          >
            <span
              data-testid="empty-context-mode"
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium"
              style={{
                backgroundColor:
                  executionMode === "vm"
                    ? "var(--sem-success-soft)"
                    : "var(--bg-surface-2)",
                borderColor:
                  executionMode === "vm"
                    ? "var(--sem-success-border)"
                    : "var(--border-hairline)",
                color:
                  executionMode === "vm"
                    ? "var(--sem-success)"
                    : "var(--ink-secondary)",
              }}
            >
              <NavisIcon icon={Cpu} scale="xs" />
              <span>{executionMode === "vm" ? "VM 沙箱" : "本机 Local"}</span>
            </span>

            {readOnlySession && (
              <span
                data-testid="empty-context-readonly"
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium"
                style={{
                  backgroundColor: "var(--sem-warning-soft)",
                  borderColor: "var(--sem-warning-border)",
                  color: "var(--sem-warning)",
                }}
              >
                <NavisIcon icon={Lock} scale="xs" />
                <span>只读会话</span>
              </span>
            )}

            {k8sClusterName && (
              <span
                data-testid="empty-context-k8s"
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono font-medium"
                style={{
                  backgroundColor: "var(--ws-k8s-soft)",
                  borderColor: "var(--ws-k8s-border)",
                  color: "var(--ws-k8s)",
                }}
              >
                <NavisIcon icon={Hexagon} scale="xs" />
                <span>
                  {k8sClusterName}
                  {k8sNamespace ? ` / ${k8sNamespace}` : ""}
                </span>
              </span>
            )}

            {sshHostAlias && (
              <span
                data-testid="empty-context-ssh"
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono font-medium"
                style={{
                  backgroundColor: "var(--ws-ssh-soft)",
                  borderColor: "var(--ws-ssh-border)",
                  color: "var(--ws-ssh)",
                }}
              >
                <NavisIcon icon={Terminal} scale="xs" />
                <span>{sshHostAlias}</span>
              </span>
            )}

            {primaryMountName && (
              <span
                data-testid="empty-context-mount"
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono font-medium"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  borderColor: "var(--accent-border)",
                  color: "var(--accent)",
                }}
              >
                <NavisIcon icon={Folder} scale="xs" />
                <span>{primaryMountName}</span>
              </span>
            )}
          </div>
        </div>

        {(sessionApprovals.length > 0 || sessionDialogs.length > 0) && (
          <div className="cds-approval-promote mb-4 w-full space-y-3">
            {sessionApprovals.map((approval) => (
              <ApprovalCard
                key={approval.id}
                approval={approval}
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

        <div className={cn("w-full", !reducedMotion && "navis-compose-in")}>
          {persistentComposer}
        </div>

        <div
          data-testid="cowork-suggestions"
          className="mt-5 w-full max-w-[700px]"
        >
          <div className="mb-1.5 flex items-center justify-between px-2.5">
            <span
              className="text-[11.5px] font-medium"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {k8sClusterName || sshHostAlias || primaryMountName
                ? "基于当前工作区上下文推荐"
                : "为你推荐"}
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
              "grid grid-cols-2 gap-x-3 gap-y-1",
              !reducedMotion && "navis-suggestions",
            )}
          >
            {activeSuggestions.map((item) => {
              const Icon = item.icon;
              return (
                <li className="min-w-0" key={item.label}>
                  <button
                    type="button"
                    onClick={() => onSelectSuggestion(item.prompt)}
                    className="cds-ghost-btn group flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-lg"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <NavisIcon icon={Icon} scale="sm" />
                      </span>
                      <span
                        className="truncate text-[13px]"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {item.label}
                      </span>
                      {item.tag && (
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{
                            backgroundColor: "var(--bg-surface-2)",
                            color: "var(--ink-tertiary)",
                          }}
                        >
                          {item.tag}
                        </span>
                      )}
                    </span>
                    <NavisIcon
                      icon={ArrowRight}
                      scale="sm"
                      className={cn(
                        "opacity-0 group-hover:opacity-100",
                        !reducedMotion &&
                          "-translate-x-1 transition-[opacity,transform] duration-150 group-hover:translate-x-0",
                      )}
                      style={{ color: "var(--ink-tertiary)" }}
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
