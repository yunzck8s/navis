import { CornerDownRight, ListOrdered, Trash2 } from "lucide-react";
import {
  Queue,
  QueueItem,
  QueueItemAction,
  QueueItemActions,
  QueueItemContent,
  QueueItemIndicator,
  QueueList,
  QueueSection,
  QueueSectionContent,
  QueueSectionLabel,
  QueueSectionTrigger,
} from "../ai-elements/queue";

import type { QueuedDraftItem } from "../../store/useAppStore";
export type { QueuedDraftItem } from "../../store/useAppStore";

interface ComposerQueueBarProps {
  items: readonly QueuedDraftItem[];
  onSteerItem: (id: string) => void;
  onRemoveItem: (id: string) => void;
}

export function ComposerQueueBar({
  items,
  onSteerItem,
  onRemoveItem,
}: ComposerQueueBarProps) {
  if (items.length === 0) return null;

  return (
    <Queue
      data-testid="composer-queue-bar"
      className="mx-3 mt-2.5 border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 shadow-none"
    >
      <QueueSection defaultOpen>
        <QueueSectionTrigger className="bg-transparent px-1.5 py-1 text-[11.5px] hover:bg-[var(--bg-hover)]">
          <QueueSectionLabel
            count={items.length}
            label="条待发送消息（回合结束后自动发送）"
            icon={<ListOrdered className="size-3.5" />}
          />
        </QueueSectionTrigger>
        <QueueSectionContent>
          <QueueList className="mt-1">
            {items.map((item) => (
              <QueueItem
                key={item.id}
                className="flex-row items-center justify-between gap-2 px-2 py-1 text-[12px] hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <QueueItemIndicator />
                  <QueueItemContent className="text-[var(--text-primary)]">
                    {item.text}
                  </QueueItemContent>
                </div>
                <QueueItemActions className="shrink-0">
                  <QueueItemAction
                    title="立即中断当前步骤并补充指令"
                    aria-label="立即补充指令"
                    disabled={Boolean(item.steering)}
                    onClick={() => onSteerItem(item.id)}
                    className="opacity-75 group-hover:opacity-100"
                  >
                    <CornerDownRight className="size-3.5" />
                  </QueueItemAction>
                  <QueueItemAction
                    title="从队列移除"
                    aria-label="移除排队消息"
                    disabled={Boolean(item.steering)}
                    onClick={() => onRemoveItem(item.id)}
                    className="opacity-75 group-hover:opacity-100 hover:text-[var(--danger)]"
                  >
                    <Trash2 className="size-3.5" />
                  </QueueItemAction>
                </QueueItemActions>
              </QueueItem>
            ))}
          </QueueList>
        </QueueSectionContent>
      </QueueSection>
    </Queue>
  );
}
