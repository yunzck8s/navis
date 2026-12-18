import type { SessionTreeNode, SessionTreeSnapshot } from "@navis/ipc-contract";
import {
  Bot,
  GitBranch,
  GitFork,
  Pencil,
  RefreshCw,
  Scissors,
  User,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo } from "react";
import { MOTION_SPRING } from "../lib/motion/presets";
import { backdropVariants, dialogPanelVariants } from "../lib/motion/variants";
import { cn } from "../lib/utils";

export interface SessionTreePopoverProps {
  open: boolean;
  tree: SessionTreeSnapshot | null | undefined;
  loading?: boolean;
  onClose: () => void;
  onNavigateBranch: (nodeId: string) => void;
  onEditNode?: (node: SessionTreeNode) => void;
  onForkNode: (nodeId: string) => void;
  onRefresh?: () => void;
}

interface FlatTreeRow {
  node: SessionTreeNode;
  depth: number;
  isLeaf: boolean;
  isRoot: boolean;
}

function buildFlattenedTree(nodes: readonly SessionTreeNode[]): FlatTreeRow[] {
  if (nodes.length === 0) return [];
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const childrenMap = new Map<string, SessionTreeNode[]>();

  for (const n of nodes) {
    if (n.parentId && byId.has(n.parentId)) {
      const list = childrenMap.get(n.parentId) ?? [];
      list.push(n);
      childrenMap.set(n.parentId, list);
    }
  }

  const roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
  const out: FlatTreeRow[] = [];
  const visited = new Set<string>();

  const walk = (node: SessionTreeNode, depth: number) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const childList = childrenMap.get(node.id) ?? [];
    out.push({
      node,
      depth,
      isLeaf: childList.length === 0,
      isRoot: depth === 0,
    });
    for (const child of childList) {
      walk(child, depth + 1);
    }
  };

  for (const root of roots) {
    walk(root, 0);
  }
  // Safety: append any disconnected nodes
  for (const node of nodes) {
    if (!visited.has(node.id)) {
      walk(node, 0);
    }
  }
  return out;
}

function formatNodeClock(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function SessionTreePopover({
  open,
  tree,
  loading = false,
  onClose,
  onNavigateBranch,
  onEditNode,
  onForkNode,
  onRefresh,
}: SessionTreePopoverProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const rows = useMemo(
    () => buildFlattenedTree(tree?.nodes ?? []),
    [tree?.nodes],
  );

  const activeLeafId = tree?.activeLeafId ?? null;
  const branchCount = Math.max(
    tree?.branchCount ?? 0,
    rows.filter((r) => r.isLeaf).length,
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="session-tree-backdrop"
          variants={backdropVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
        >
          <motion.div
            key="session-tree-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="会话分支树"
            data-testid="session-tree-popover"
            variants={dialogPanelVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[76vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border"
            style={{
              backgroundColor: "var(--bg-popover)",
              borderColor: "var(--border-machined)",
              boxShadow: "var(--shadow-popover)",
            }}
          >
            {/* Header */}
            <div
              className="flex items-center justify-between gap-2 border-b px-4 py-3"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="flex items-center gap-2">
                <GitBranch
                  className="size-4 shrink-0"
                  style={{ color: "var(--accent)" }}
                />
                <span
                  className="text-[13.5px] font-semibold"
                  style={{ color: "var(--ink-primary, var(--text-primary))" }}
                >
                  会话分支树
                </span>
                <span
                  className="rounded-full px-2 py-0.5 font-mono text-[11px] tabular-nums"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--ink-secondary, var(--text-secondary))",
                  }}
                >
                  共 {branchCount} 条路径 · {rows.length} 节点
                </span>
              </div>

              <div className="flex items-center gap-1">
                {onRefresh && (
                  <button
                    type="button"
                    aria-label="刷新分支树"
                    title="刷新分支树"
                    onClick={onRefresh}
                    className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
                    style={{
                      color: "var(--ink-secondary, var(--text-secondary))",
                    }}
                  >
                    <RefreshCw
                      className={cn("size-3.5", loading && "animate-spin")}
                    />
                  </button>
                )}
                <button
                  type="button"
                  data-testid="session-tree-close-btn"
                  aria-label="关闭会话分支树"
                  onClick={onClose}
                  className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg"
                  style={{
                    color: "var(--ink-secondary, var(--text-secondary))",
                  }}
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="min-h-[160px] flex-1 overflow-y-auto px-3 py-2.5">
              {rows.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-1.5 py-10 text-center text-[12.5px]"
                  style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
                >
                  <GitBranch className="size-5 opacity-50" />
                  <span>当前会话尚未形成 JSONL 分支记录</span>
                </div>
              ) : (
                <ul role="tree" className="space-y-1">
                  {rows.map(({ node, depth, isRoot }) => {
                    const isActiveLeaf =
                      activeLeafId !== null && node.id === activeLeafId;
                    const isActivePath = Boolean(node.isActiveBranch) || isActiveLeaf;
                    const isCompaction =
                      node.role === "compaction" || node.type === "compaction";
                    const isUser = node.role === "user";
                    const isAssistant = node.role === "assistant";
                    const clock = formatNodeClock(node.timestamp);

                    return (
                      <motion.li
                        key={node.id}
                        role="treeitem"
                        aria-selected={isActiveLeaf}
                        data-testid={`tree-node-${node.id}`}
                        data-active-leaf={isActiveLeaf ? "true" : "false"}
                        data-active-branch={isActivePath ? "true" : "false"}
                        layout="position"
                        transition={MOTION_SPRING.listItem}
                        style={{
                          paddingLeft: `${Math.min(depth, 8) * 18 + 6}px`,
                        }}
                        className="relative"
                      >
                        {depth > 0 && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute top-0 bottom-0 w-px"
                            style={{
                              left: `${Math.min(depth, 8) * 18 - 4}px`,
                              backgroundColor: isActivePath
                                ? "var(--accent)"
                                : "var(--border-hairline)",
                              opacity: isActivePath ? 0.55 : 0.7,
                            }}
                          />
                        )}

                        <div
                          className={cn(
                            "group flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 transition-colors duration-150",
                            isActiveLeaf
                              ? "border-[var(--accent)]"
                              : "border-transparent hover:bg-[var(--bg-hover)]",
                          )}
                          style={
                            isActiveLeaf
                              ? {
                                  backgroundColor:
                                    "color-mix(in srgb, var(--accent) 8%, var(--bg-elevated))",
                                }
                              : isActivePath
                                ? { backgroundColor: "var(--bg-canvas)" }
                                : undefined
                          }
                        >
                          <button
                            type="button"
                            data-testid={`tree-node-select-${node.id}`}
                            onClick={() => onNavigateBranch(node.id)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            {/* Node bullet */}
                            <span
                              className="flex size-5 shrink-0 items-center justify-center rounded-full"
                              style={{
                                backgroundColor: isCompaction
                                  ? "var(--sem-warning-soft, rgba(217, 155, 58, 0.14))"
                                  : isActivePath
                                    ? "var(--accent-soft)"
                                    : "var(--bg-hover)",
                                color: isCompaction
                                  ? "var(--sem-warning, #d99b3a)"
                                  : isActivePath
                                    ? "var(--accent)"
                                    : "var(--ink-tertiary, var(--text-muted))",
                              }}
                            >
                              {isCompaction ? (
                                <Scissors className="size-3" />
                              ) : isUser ? (
                                <User className="size-3" />
                              ) : isAssistant ? (
                                <Bot className="size-3" />
                              ) : (
                                <span className="size-1.5 rounded-full bg-current" />
                              )}
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isRoot && (
                                  <span
                                    className="rounded px-1 py-0.2 font-mono text-[9.5px]"
                                    style={{
                                      backgroundColor: "var(--bg-hover)",
                                      color:
                                        "var(--ink-tertiary, var(--text-muted))",
                                    }}
                                  >
                                    根
                                  </span>
                                )}
                                <span
                                  className="text-[11.5px] font-medium"
                                  style={{
                                    color: isCompaction
                                      ? "var(--sem-warning, #d99b3a)"
                                      : "var(--ink-primary, var(--text-primary))",
                                  }}
                                >
                                  {isCompaction
                                    ? "上下文压缩锚点"
                                    : isUser
                                      ? "用户"
                                      : isAssistant
                                        ? "助手"
                                        : node.type}
                                </span>
                                {node.label && (
                                  <span
                                    className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                                    style={{
                                      backgroundColor: "var(--bg-hover)",
                                      color:
                                        "var(--ink-secondary, var(--text-secondary))",
                                    }}
                                  >
                                    {node.label}
                                  </span>
                                )}
                                {isActiveLeaf ? (
                                  <span
                                    data-testid="tree-active-leaf-badge"
                                    className="rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                    style={{
                                      backgroundColor: "var(--accent-solid, var(--accent))",
                                      color: "var(--ink-on-accent, #ffffff)",
                                    }}
                                  >
                                    活跃叶节点
                                  </span>
                                ) : isActivePath ? (
                                  <span
                                    className="rounded-full px-1.5 py-0.5 text-[10px]"
                                    style={{
                                      backgroundColor: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    当前路径
                                  </span>
                                ) : null}
                                {clock && (
                                  <span
                                    className="font-mono text-[10px] tabular-nums"
                                    style={{
                                      color:
                                        "var(--ink-tertiary, var(--text-muted))",
                                    }}
                                  >
                                    {clock}
                                  </span>
                                )}
                              </div>
                              {node.preview && (
                                <div
                                  className="mt-0.5 truncate text-[12px]"
                                  style={{
                                    color:
                                      "var(--ink-secondary, var(--text-secondary))",
                                  }}
                                >
                                  {node.preview}
                                </div>
                              )}
                            </div>
                          </button>

                          {/* Node actions */}
                          <div className="flex shrink-0 items-center gap-1">
                            {!isActiveLeaf && (
                              <button
                                type="button"
                                data-testid={`tree-switch-${node.id}`}
                                onClick={() => onNavigateBranch(node.id)}
                                className="cds-ghost-btn rounded-md px-2 py-1 text-[11px] font-medium"
                                style={{ color: "var(--accent)" }}
                                title="切换查看此分支（不修改历史消息）"
                              >
                                切换
                              </button>
                            )}
                            {isUser && onEditNode && (
                              <button
                                type="button"
                                data-testid={`tree-edit-${node.id}`}
                                onClick={() => onEditNode(node)}
                                className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px]"
                                style={{
                                  color:
                                    "var(--ink-secondary, var(--text-secondary))",
                                }}
                                title="编辑此历史消息并创建新分支（取消不改活跃叶节点）"
                              >
                                <Pencil className="size-3" />
                                <span>编辑</span>
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`tree-fork-${node.id}`}
                              onClick={() => onForkNode(node.id)}
                              className="cds-ghost-btn inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px]"
                              style={{
                                color:
                                  "var(--ink-secondary, var(--text-secondary))",
                              }}
                              title="从此节点分叉为独立新会话（零污染源会话）"
                            >
                              <GitFork className="size-3" />
                              <span>分叉</span>
                            </button>
                          </div>
                        </div>
                      </motion.li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Footer */}
            <div
              className="flex items-center justify-between border-t px-4 py-2 text-[11px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--ink-tertiary, var(--text-muted))",
              }}
            >
              <span>
                单击节点可切换查看分支并即时持久化；分叉将创建独立会话目录
              </span>
              <span className="font-mono">Esc 关闭</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
