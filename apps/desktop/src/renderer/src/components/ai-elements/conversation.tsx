"use client";

import { Button } from "@/components/shadcn/button";
import { cn } from "@/lib/utils";
import type { UIMessage } from "ai";
import { ArrowDown, DownloadIcon } from "lucide-react";
import { AnimatePresence, motion, useScroll, useTransform } from "motion/react";
import type { ComponentProps, RefObject } from "react";
import { useCallback, useEffect } from "react";
import {
  StickToBottom,
  type StickToBottomContext,
  useStickToBottomContext,
} from "use-stick-to-bottom";
import { MOTION_SPRING } from "../../lib/motion/presets";
import { floatingPillVariants } from "../../lib/motion/variants";

/**
 * Zero-fight 1-frame user yield: immediately cancels any active programmatic
 * smooth scroll as soon as the user scrolls upward via wheel or touches/drags
 * the scrollbar, preventing auto-scroll from ever fighting user intent.
 */
function ZeroFightScrollYield() {
  const { scrollRef, stopScroll } = useStickToBottomContext();

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        stopScroll();
      }
    };
    const handlePointerDown = () => {
      stopScroll();
    };
    const handleTouchStart = () => {
      stopScroll();
    };

    el.addEventListener("wheel", handleWheel, { passive: true });
    el.addEventListener("pointerdown", handlePointerDown, { passive: true });
    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("pointerdown", handlePointerDown);
      el.removeEventListener("touchstart", handleTouchStart);
    };
  }, [scrollRef, stopScroll]);

  return null;
}

export type ConversationProps = ComponentProps<typeof StickToBottom>;

export const Conversation = ({
  className,
  children,
  initial = "instant",
  resize = "instant",
  ...props
}: ConversationProps) => (
  <StickToBottom
    className={cn("relative flex-1 overflow-y-hidden", className)}
    initial={initial}
    resize={resize}
    role="log"
    {...props}
  >
    {typeof children === "function" ? (
      (ctx: StickToBottomContext) => (
        <>
          <ZeroFightScrollYield />
          {children(ctx)}
        </>
      )
    ) : (
      <>
        <ZeroFightScrollYield />
        {children}
      </>
    )}
  </StickToBottom>
);

export type ConversationContentProps = ComponentProps<
  typeof StickToBottom.Content
>;

export const ConversationContent = ({
  className,
  ...props
}: ConversationContentProps) => (
  <StickToBottom.Content
    className={cn("flex flex-col gap-8 p-4", className)}
    {...props}
  />
);

/**
 * Zero-rerender scroll-driven subtle top hairline separator driven directly by
 * Motion `useScroll` + `useTransform` (0px -> 24px opacity fade).
 */
export function ScrollHairlineShadow({
  containerRef,
  className,
}: {
  containerRef?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const stickCtx = useStickToBottomContext();
  const targetRef = containerRef ?? stickCtx.scrollRef;
  const { scrollY } = useScroll({ container: targetRef });
  const opacity = useTransform(scrollY, [0, 24], [0, 1]);

  return (
    <motion.div
      aria-hidden="true"
      data-testid="scroll-hairline-shadow"
      style={{ opacity }}
      className={cn(
        "pointer-events-none sticky top-0 z-10 h-px w-full bg-[var(--border-hairline)] shadow-[0_1px_4px_rgba(0,0,0,0.06)]",
        className,
      )}
    />
  );
}

export type ConversationEmptyStateProps = ComponentProps<"div"> & {
  title?: string;
  description?: string;
  icon?: React.ReactNode;
};

export const ConversationEmptyState = ({
  className,
  title = "No messages yet",
  description = "Start a conversation to see messages here",
  icon,
  children,
  ...props
}: ConversationEmptyStateProps) => (
  <div
    className={cn(
      "flex size-full flex-col items-center justify-center gap-3 p-8 text-center",
      className,
    )}
    {...props}
  >
    {children ?? (
      <>
        {icon && <div className="text-muted-foreground">{icon}</div>}
        <div className="space-y-1">
          <h3 className="font-medium text-sm">{title}</h3>
          {description && (
            <p className="text-muted-foreground text-sm">{description}</p>
          )}
        </div>
      </>
    )}
  </div>
);

export interface JumpToLatestPillProps {
  isTurnActive?: boolean;
  className?: string;
  "data-testid"?: string;
}

/**
 * Spring-animated floating "Jump to Latest" glass pill (`var(--backdrop-blur-glass)`).
 * Morphs via `motion.button layout` into an expanded pill with live pulse indicator
 * while a turn is actively streaming and the user has scrolled up.
 */
export function JumpToLatestPill({
  isTurnActive = false,
  className,
  "data-testid": testId = "scroll-to-bottom-btn",
}: JumpToLatestPillProps) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();

  const handleJump = useCallback(() => {
    void scrollToBottom("smooth");
  }, [scrollToBottom]);

  return (
    <AnimatePresence>
      {!isAtBottom && (
        <motion.button
          key="jump-to-latest-pill"
          type="button"
          layout
          data-testid={testId}
          data-streaming={isTurnActive ? "true" : "false"}
          variants={floatingPillVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          whileTap={{ scale: 0.95 }}
          transition={MOTION_SPRING.snappy}
          onClick={handleJump}
          aria-label="跳至最新消息"
          className={cn(
            "navis-scroll-latest absolute bottom-3 left-1/2 z-20 -translate-x-1/2",
            "inline-flex h-8 cursor-pointer select-none items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium",
            "border-[var(--border-subtle,var(--border-machined))] bg-[var(--bg-glass,var(--bg-popover))] text-[var(--ink-primary,var(--text-primary))]",
            "shadow-[var(--shadow-md,var(--shadow-popover))] hover:bg-[var(--bg-surface-1,var(--bg-hover))]",
            className,
          )}
          style={{
            backdropFilter: "var(--backdrop-blur-glass)",
            WebkitBackdropFilter: "var(--backdrop-blur-glass)",
          }}
        >
          {isTurnActive && (
            <span className="relative flex size-2">
              <span className="cds-working-halo absolute inset-0 rounded-full bg-[var(--ws-cowork,var(--accent))]" />
              <span className="relative size-2 rounded-full bg-[var(--ws-cowork,var(--accent))]" />
            </span>
          )}
          {isTurnActive && <span className="pr-0.5">新输出</span>}
          <ArrowDown className="size-3.5" />
        </motion.button>
      )}
    </AnimatePresence>
  );
}

export type ConversationScrollButtonProps = {
  className?: string;
  isTurnActive?: boolean;
  "data-testid"?: string;
};

export const ConversationScrollButton = ({
  className,
  isTurnActive = false,
  "data-testid": testId = "scroll-to-bottom-btn",
}: ConversationScrollButtonProps) => (
  <JumpToLatestPill
    isTurnActive={isTurnActive}
    className={className}
    data-testid={testId}
  />
);

const getMessageText = (message: UIMessage): string =>
  message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");

export type ConversationDownloadProps = Omit<
  ComponentProps<typeof Button>,
  "onClick"
> & {
  messages: UIMessage[];
  filename?: string;
  formatMessage?: (message: UIMessage, index: number) => string;
};

const defaultFormatMessage = (message: UIMessage): string => {
  const roleLabel =
    message.role.charAt(0).toUpperCase() + message.role.slice(1);
  return `**${roleLabel}:** ${getMessageText(message)}`;
};

export const messagesToMarkdown = (
  messages: UIMessage[],
  formatMessage: (
    message: UIMessage,
    index: number,
  ) => string = defaultFormatMessage,
): string => messages.map((msg, i) => formatMessage(msg, i)).join("\n\n");

export const ConversationDownload = ({
  messages,
  filename = "conversation.md",
  formatMessage = defaultFormatMessage,
  className,
  children,
  ...props
}: ConversationDownloadProps) => {
  const handleDownload = useCallback(() => {
    const markdown = messagesToMarkdown(messages, formatMessage);
    const blob = new Blob([markdown], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [messages, filename, formatMessage]);

  return (
    <Button
      className={cn(
        "absolute top-4 right-4 rounded-full dark:bg-background dark:hover:bg-muted",
        className,
      )}
      onClick={handleDownload}
      size="icon"
      type="button"
      variant="outline"
      {...props}
    >
      {children ?? <DownloadIcon className="size-4" />}
    </Button>
  );
};
