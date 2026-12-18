import type { QueuedMessageItem } from "@navis/ipc-contract";
import {
  AlertCircle,
  Check,
  CornerDownRight,
  GripVertical,
  ListOrdered,
  Loader2,
  Paperclip,
  Pencil,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { AnimatePresence, motion, Reorder, useDragControls } from "motion/react";
import { useState } from "react";
import { MOTION_SPRING, MOTION_TRANSITION } from "../../lib/motion/presets";

export type QueuedDraftItem = QueuedMessageItem;

interface QueueReorderRowProps {
  item: QueuedMessageItem;
  displayIndex: number;
  movableIndex: number;
  movableTotal: number;
  isStreaming: boolean;
  onMoveByKey: (movableIndex: number, delta: -1 | 1) => void;
  onEdit?: (id: string, nextText: string) => void;
  onPromoteToSteer?: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * R11: Locked pinned row (`status === "starting"` or `"steering"`).
 * Rendered in an independent list outside `Reorder.Group` so neither pointer drag
 * nor `Alt+↑/↓` can ever move a queued item ahead of an in-flight starting item.
 */
function LockedQueueRow({
  item,
  displayIndex,
}: {
  item: QueuedMessageItem;
  displayIndex: number;
}) {
  const isStarting = item.status === "starting";
  const attachments = item.attachments ?? [];

  return (
    <motion.li
      id={item.id}
      data-testid={`queue-locked-row-${item.id}`}
      data-queue-item-status={item.status}
      data-queue-item-locked="true"
      layout="position"
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: MOTION_TRANSITION.exitFast }}
      transition={MOTION_SPRING.reorder}
      className="group relative flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-[12px]"
      style={{
        backgroundColor:
          "color-mix(in srgb, var(--accent) 6%, var(--bg-elevated))",
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          disabled
          aria-label={`第 ${displayIndex + 1} 条消息正在启动并已锁定置顶，不可调序`}
          className="flex size-5 shrink-0 cursor-not-allowed items-center justify-center rounded opacity-40"
          style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
        >
          <GripVertical className="size-3.5" />
        </button>
        <span
          className="w-4 shrink-0 font-mono text-[10.5px] tabular-nums"
          style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
        >
          {displayIndex + 1}.
        </span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className="min-w-0 flex-1 truncate"
            style={{ color: "var(--ink-primary, var(--text-primary))" }}
          >
            {item.text}
          </span>
          {attachments.length > 0 && (
            <span
              data-testid="queue-item-attachments-badge"
              className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--ink-secondary, var(--text-secondary))",
              }}
            >
              <Paperclip className="size-2.5" />
              {attachments.length}
            </span>
          )}
          {isStarting && (
            <span
              data-testid="queue-item-starting-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{
                borderColor: "var(--border-hairline)",
                backgroundColor: "var(--bg-elevated)",
                color: "var(--accent)",
              }}
            >
              <Loader2 className="size-2.5 animate-spin" />
              <span>启动中…</span>
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          title="启动中消息不可编辑"
          aria-label="编辑排队消息"
          disabled
          className="cds-ghost-btn flex size-6 cursor-not-allowed items-center justify-center rounded-md opacity-40"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          type="button"
          data-testid="queue-promote-steer-btn"
          title="该消息正在启动下一回合，无需转为引导"
          aria-label="转为立即引导"
          disabled
          className="cds-ghost-btn flex size-6 cursor-not-allowed items-center justify-center rounded-md opacity-40"
        >
          <CornerDownRight className="size-3.5" />
        </button>
        <button
          type="button"
          title="启动中消息不可移除"
          aria-label="移除排队消息"
          disabled
          className="cds-ghost-btn flex size-6 cursor-not-allowed items-center justify-center rounded-md opacity-40"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </motion.li>
  );
}

function QueueReorderRow({
  item,
  displayIndex,
  movableIndex,
  movableTotal,
  isStreaming,
  onMoveByKey,
  onEdit,
  onPromoteToSteer,
  onRemove,
}: QueueReorderRowProps) {
  const dragControls = useDragControls();
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(item.text);
  const canMoveUp = movableIndex > 0;
  const canMoveDown = movableIndex < movableTotal - 1;
  // R11: Disable promote-to-steer whenever session is idle (`!isStreaming`) or non-queued
  const canPromoteToSteer = isStreaming && item.status === "queued";
  const attachments = item.attachments ?? [];

  const commitEdit = () => {
    const trimmed = editDraft.trim();
    if (trimmed && trimmed !== item.text) {
      onEdit?.(item.id, trimmed);
    }
    setEditing(false);
  };

  return (
    <Reorder.Item
      value={item}
      id={item.id}
      data-testid={`queue-movable-row-${item.id}`}
      data-queue-item-status={item.status}
      dragListener={false}
      dragControls={dragControls}
      dragElastic={0.08}
      layout="position"
      initial={{ opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: MOTION_TRANSITION.exitFast }}
      transition={MOTION_SPRING.reorder}
      whileDrag={{
        scale: 1.015,
        zIndex: 20,
        boxShadow: "var(--shadow-md)",
        backgroundColor: "var(--bg-elevated)",
      }}
      className="group relative flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-[12px] hover:bg-[var(--bg-hover)]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          data-testid={`queue-drag-handle-${item.id}`}
          disabled={editing || movableTotal <= 1}
          aria-label={`拖拽调整第 ${displayIndex + 1} 条排队消息顺序（可用 Alt+上下箭头在可移动区内移动）`}
          onPointerDown={(e) =>
            !editing && movableTotal > 1 && dragControls.start(e)
          }
          onKeyDown={(e) => {
            if (editing) return;
            // R11: Alt+↑/↓ strictly operates within movable slice; first movable item Alt+↑ is a no-op
            if (e.altKey && e.key === "ArrowUp") {
              e.preventDefault();
              if (canMoveUp) onMoveByKey(movableIndex, -1);
            } else if (e.altKey && e.key === "ArrowDown") {
              e.preventDefault();
              if (canMoveDown) onMoveByKey(movableIndex, 1);
            }
          }}
          className="flex size-5 shrink-0 cursor-grab items-center justify-center rounded hover:text-[var(--ink-primary,var(--text-primary))] active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
          style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
        >
          <GripVertical className="size-3.5" />
        </button>
        <span
          className="w-4 shrink-0 font-mono text-[10.5px] tabular-nums"
          style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
        >
          {displayIndex + 1}.
        </span>

        {editing ? (
          <input
            type="text"
            data-testid={`queue-edit-input-${item.id}`}
            autoFocus
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setEditDraft(item.text);
                setEditing(false);
              }
            }}
            className="min-w-0 flex-1 rounded border px-1.5 py-0.5 text-[12px] outline-none select-text"
            style={{
              borderColor: "var(--accent)",
              backgroundColor: "var(--bg-elevated)",
              color: "var(--ink-primary, var(--text-primary))",
            }}
          />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              onDoubleClick={() => {
                if (!onEdit) return;
                setEditDraft(item.text);
                setEditing(true);
              }}
              className="min-w-0 flex-1 truncate"
              style={{ color: "var(--ink-primary, var(--text-primary))" }}
            >
              {item.text}
            </span>
            {attachments.length > 0 && (
              <span
                data-testid="queue-item-attachments-badge"
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                style={{
                  backgroundColor: "var(--bg-hover)",
                  color: "var(--ink-secondary, var(--text-secondary))",
                }}
              >
                <Paperclip className="size-2.5" />
                {attachments.length}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {editing ? (
          <>
            <button
              type="button"
              data-testid={`queue-edit-save-${item.id}`}
              title="保存修改"
              aria-label="保存排队消息修改"
              onClick={commitEdit}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md"
              style={{ color: "var(--sem-success, var(--success))" }}
            >
              <Check className="size-3.5" />
            </button>
            <button
              type="button"
              data-testid={`queue-edit-cancel-${item.id}`}
              title="取消编辑"
              aria-label="取消编辑排队消息"
              onClick={() => {
                setEditDraft(item.text);
                setEditing(false);
              }}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md"
              style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
            >
              <X className="size-3.5" />
            </button>
          </>
        ) : (
          <>
            {onEdit && (
              <button
                type="button"
                data-testid={`queue-edit-btn-${item.id}`}
                title="行内编辑排队消息"
                aria-label="编辑排队消息"
                onClick={() => {
                  setEditDraft(item.text);
                  setEditing(true);
                }}
                className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40"
                style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
              >
                <Pencil className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              data-testid="queue-promote-steer-btn"
              title={
                isStreaming
                  ? "转为立即引导：在下一个步骤边界注入当前回合"
                  : "当前无运行中回合，无法转为立即引导；请点击「继续发送下一条」"
              }
              aria-label="转为立即引导"
              disabled={!canPromoteToSteer}
              onClick={() => {
                if (!canPromoteToSteer) return;
                onPromoteToSteer?.(item.id);
              }}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40"
              style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
            >
              <CornerDownRight className="size-3.5" />
            </button>
            <button
              type="button"
              data-testid={`queue-remove-btn-${item.id}`}
              title="从队列移除"
              aria-label="移除排队消息"
              onClick={() => onRemove(item.id)}
              className="cds-ghost-btn cds-icon-press flex size-6 items-center justify-center rounded-md hover:text-[var(--sem-danger,var(--danger))] disabled:cursor-not-allowed disabled:opacity-40"
              style={{ color: "var(--ink-secondary, var(--text-secondary))" }}
            >
              <Trash2 className="size-3.5" />
            </button>
          </>
        )}
      </div>
    </Reorder.Item>
  );
}

export interface ComposerQueueBarProps {
  items: readonly QueuedMessageItem[];
  /** Whether the session currently has an active running turn; false disables promote-to-steer. */
  isStreaming?: boolean;
  /** Paused state from `queue.updated.paused` (also accepted as `queuePaused`). */
  paused?: boolean;
  queuePaused?: boolean;
  /** Unwinding state from `queue.updated.unwinding`; true disables Resume button. */
  unwinding?: boolean;
  /** Resumability from `queue.updated.canResume`; false disables Resume button. */
  canResume?: boolean;
  /** Inline pre-start error banner text. */
  pauseReason?: string | null;
  onReorder?: (next: QueuedMessageItem[]) => void;
  onEditItem?: (id: string, nextText: string) => void;
  onResumeQueue?: () => void;
  onPromoteToSteer?: (id: string) => void;
  /** Backward-compatible alias for `onPromoteToSteer`. */
  onSteerItem?: (id: string) => void;
  onRemoveItem: (id: string) => void;
}

export function ComposerQueueBar({
  items,
  isStreaming = true,
  paused,
  queuePaused,
  unwinding = false,
  canResume = true,
  pauseReason,
  onReorder,
  onEditItem,
  onResumeQueue,
  onPromoteToSteer,
  onSteerItem,
  onRemoveItem,
}: ComposerQueueBarProps) {
  const isPaused = paused ?? queuePaused ?? false;
  const inlineError = pauseReason ?? items[0]?.lastStartError ?? null;
  const resumeDisabled = unwinding || !canResume;
  const handlePromote = onPromoteToSteer ?? onSteerItem;

  // R11: Separate locked (`starting`/`steering`) items from movable (`queued`) items
  const lockedItems = items.filter(
    (it) =>
      it.status === "starting" ||
      it.status === "steering" ||
      Boolean(it.steering),
  );
  const movableItems = items.filter(
    (it) =>
      it.status !== "starting" &&
      it.status !== "steering" &&
      !it.steering,
  );

  const handleMovableReorder = (nextMovable: QueuedMessageItem[]) => {
    if (!onReorder) return;
    const movableIds = new Set(movableItems.map((it) => it.id));
    const sanitizedMovable = nextMovable.filter((it) => movableIds.has(it.id));
    if (sanitizedMovable.length !== movableItems.length) return;
    onReorder([...lockedItems, ...sanitizedMovable]);
  };

  const handleMoveMovableByKey = (fromMovableIdx: number, delta: -1 | 1) => {
    if (!onReorder) return;
    const targetIdx = fromMovableIdx + delta;
    if (
      fromMovableIdx < 0 ||
      fromMovableIdx >= movableItems.length ||
      targetIdx < 0 ||
      targetIdx >= movableItems.length
    ) {
      return;
    }
    const nextMovable = [...movableItems];
    const [moved] = nextMovable.splice(fromMovableIdx, 1);
    nextMovable.splice(targetIdx, 0, moved);
    onReorder([...lockedItems, ...nextMovable]);
  };

  return (
    <AnimatePresence initial={false}>
      {items.length > 0 && (
        <motion.div
          key="composer-queue-bar"
          data-testid="composer-queue-bar"
          data-queue-paused={isPaused ? "true" : "false"}
          data-queue-unwinding={unwinding ? "true" : "false"}
          data-streaming={isStreaming ? "true" : "false"}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 4, transition: MOTION_TRANSITION.exitFast }}
          transition={MOTION_SPRING.listItem}
          className="mx-3 mt-2.5 rounded-xl border px-2 py-1.5"
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 px-1.5">
            <div
              className="flex items-center gap-1.5 text-[11px] font-medium"
              style={{ color: "var(--ink-tertiary, var(--text-muted))" }}
            >
              <ListOrdered className="size-3.5 shrink-0" />
              <span className="tabular-nums">
                {isPaused
                  ? resumeDisabled
                    ? `${items.length} 条待发送消息（正在中止上一回合，完成后自动允许继续发送）`
                    : `${items.length} 条待发送消息（队列已暂停，消息与附件已保留，编辑/删除/调序不会自动继续）`
                  : `${items.length} 条待发送消息（本轮结束后由协调器确认启动出队 · 拖拽或 Alt+↑/↓ 调序）`}
              </span>
            </div>

            {isPaused && onResumeQueue && (
              <button
                type="button"
                data-testid="queue-resume-btn"
                disabled={resumeDisabled}
                title={
                  resumeDisabled
                    ? "正在中止上一回合，完成后自动恢复可点击"
                    : "继续发送下一条排队消息"
                }
                onClick={() => {
                  if (resumeDisabled) return;
                  onResumeQueue();
                }}
                className="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
                style={{
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--accent)",
                }}
              >
                {resumeDisabled ? (
                  <>
                    <Loader2 className="size-3 animate-spin" />
                    <span>正在中止上一回合…</span>
                  </>
                ) : (
                  <>
                    <Play className="size-3 fill-current" />
                    <span>继续发送下一条</span>
                  </>
                )}
              </button>
            )}
          </div>

          {isPaused && inlineError && (
            <div
              role="alert"
              data-testid="queue-start-error-banner"
              className="mx-1.5 mb-1.5 flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px]"
              style={{
                borderColor:
                  "color-mix(in srgb, var(--sem-danger, var(--danger)) 30%, transparent)",
                backgroundColor: "var(--sem-danger-soft, var(--danger-soft))",
                color: "var(--sem-danger, var(--danger))",
              }}
            >
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                上次启动失败：{inlineError}（消息与附件已保留，修复后可继续发送）
              </span>
            </div>
          )}

          {lockedItems.length > 0 && (
            <ul
              data-testid="composer-queue-locked-list"
              className="mb-0.5 space-y-0.5"
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {lockedItems.map((item, idx) => (
                  <LockedQueueRow
                    key={item.id}
                    item={item}
                    displayIndex={idx}
                  />
                ))}
              </AnimatePresence>
            </ul>
          )}

          {movableItems.length > 0 && (
            <Reorder.Group
              axis="y"
              values={movableItems}
              onReorder={handleMovableReorder}
              data-testid="composer-queue-movable-list"
              className="space-y-0.5"
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {movableItems.map((item, movableIdx) => (
                  <QueueReorderRow
                    key={item.id}
                    item={item}
                    displayIndex={lockedItems.length + movableIdx}
                    movableIndex={movableIdx}
                    movableTotal={movableItems.length}
                    isStreaming={isStreaming}
                    onMoveByKey={handleMoveMovableByKey}
                    onEdit={onEditItem}
                    onPromoteToSteer={handlePromote}
                    onRemove={onRemoveItem}
                  />
                ))}
              </AnimatePresence>
            </Reorder.Group>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
