import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Toaster, type ToasterProps } from "sonner";
import {
  type AssertiveAnnouncement,
  navisToast,
  subscribeAssertiveToast,
} from "../../lib/feedback/toast";
import { useAppStore } from "../../store/useAppStore";

/** 稳定引用，避免 NavisToaster 重渲染时导致 Sonner 反复重绑 document keydown 监听器 */
const TOASTER_HOTKEY: string[] = ["altKey", "KeyT"];

export function NavisToaster() {
  const theme = useAppStore((s) => s.theme);
  const resolvedTheme: ToasterProps["theme"] =
    theme === "dark" ? "dark" : theme === "light" ? "light" : "system";
  // R12: 独立 Navis assertive 实时播报区（Sonner 2.0.8 dist/index.mjs:1116-1147 默认仅使用 aria-live="polite"）
  const [assertiveAnnouncement, setAssertiveAnnouncement] =
    useState<AssertiveAnnouncement | null>(null);
  // R12: 记录焦点进入 [data-sonner-toaster] 前的活动元素，收起列表或关闭单卡后精准归还焦点
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => subscribeAssertiveToast(setAssertiveAnnouncement), []);

  useEffect(() => {
    const isInsideToaster = (node: EventTarget | null): boolean =>
      node instanceof Element && Boolean(node.closest("[data-sonner-toaster]"));

    // 当键盘焦点从页面切入通知栈（如 Alt+T 或 Tab）时，记录切入前的焦点宿主
    const handleFocusIn = (e: FocusEvent) => {
      if (isInsideToaster(e.target) && !isInsideToaster(e.relatedTarget)) {
        if (e.relatedTarget instanceof HTMLElement) {
          previousActiveElementRef.current = e.relatedTarget;
        }
      }
    };

    // R12: 严格区分「<ol> 列表聚焦」与「单张 [data-sonner-toast] 卡片聚焦」两种 Escape 行为，且彻底禁止按 DOM 顺序反查活跃数组：
    // - Case 1（焦点在 <ol data-sonner-toaster> 容器本身，未落入具体卡片）：仅由 Sonner 收起展开堆栈并归还焦点，绝不调用无参 navisToast.dismiss() 清空通知；
    // - Case 2（焦点在具体 [data-sonner-toast] 卡片内）：
    //   1) 若卡片存在显式稳定属性 data-toast-id，则按该稳定 ID 精准关闭；
    //   2) 否则若卡片内存在显式关闭按钮 [data-close-button]，则触发该按钮仅关闭当前卡片；
    //   3) 否则（例如无关闭按钮且无稳定 data-toast-id 的 loading 卡片，期间 DOM 可能正残留另一张卡片的退出动画节点）：
    //      严禁通过 DOM 索引反查活跃集合，仅放行 Sonner 收起通知栈并归还焦点至 previousActiveElementRef，保留常驻错误卡片与其余通知完好无损！
    // 监听挂于 document 冒泡阶段并仅调用 stopPropagation()（而非 stopImmediatePropagation()），
    // 确保 Sonner 2.0.8 自身挂在 document 上的 setExpanded(false) 照常执行，同时阻止 Esc 冒泡至 window 级全局处理器。
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && e.code !== "Escape") return;
      const activeEl = document.activeElement;
      if (!isInsideToaster(activeEl)) return;

      // 阻断向 window 级 App.tsx 全局 Esc / ApprovalShortcutArbiter / 底层 Modal 冒泡
      e.preventDefault();
      e.stopPropagation();

      const focusedToast = (activeEl as Element).closest("[data-sonner-toast]");
      if (focusedToast) {
        // Case 2: 仅按稳定 ID 或卡片内显式关闭按钮操作；无法唯一定位时绝不按索引猜测，仅收起堆栈并还焦
        const explicitToastId = focusedToast.getAttribute("data-toast-id");
        if (explicitToastId) {
          navisToast.dismiss(explicitToastId);
        } else {
          const closeBtn = focusedToast.querySelector<HTMLButtonElement>(
            "[data-close-button]",
          );
          if (closeBtn) {
            closeBtn.click();
          }
          // 无稳定 data-toast-id 且无关闭按钮（如 loading 卡片）时不做任何 dismiss，避免退出动画重叠期误删其他常驻卡片
        }
      }
      // Case 1 (focusedToast === null): 焦点在 <ol> 列表本身 -> 仅收起列表并归还焦点，保留全部常驻通知

      const prev = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (prev && prev.isConnected) {
        queueMicrotask(() => prev.focus());
      } else if (activeEl instanceof HTMLElement) {
        queueMicrotask(() => activeEl.blur());
      }
    };

    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  return (
    <>
      {/* R12: 关键错误/告警专用 assertive 屏幕阅读器区域（由 Navis 显式拥有，不虚构为 Sonner 默认能力） */}
      <div
        data-testid="navis-toast-assertive-live"
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      >
        {assertiveAnnouncement ? assertiveAnnouncement.text : ""}
      </div>

      {/* R12: 单一全局容器严禁设置 id="..."；Sonner 2.0.8 的具名容器会过滤所有未携带对应 toasterId 的通知 */}
      <Toaster
        theme={resolvedTheme}
        position="bottom-right"
        expand={false}
        visibleToasts={3}
        gap={8}
        closeButton
        richColors={false}
        swipeDirections={["right", "bottom"]}
        hotkey={TOASTER_HOTKEY}
        containerAriaLabel="Navis 通知中心"
        offset={{
          bottom: "var(--navis-toast-bottom, 20px)",
          right: "var(--navis-toast-right, 20px)",
        }}
        icons={{
          success: (
            <CheckCircle2
              className="size-4 shrink-0 text-[var(--sem-success)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          info: (
            <Info
              className="size-4 shrink-0 text-[var(--accent)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          warning: (
            <AlertTriangle
              className="size-4 shrink-0 text-[var(--sem-warning)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          error: (
            <XCircle
              className="size-4 shrink-0 text-[var(--sem-danger)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
          loading: (
            <Loader2
              className="size-4 shrink-0 animate-spin text-[var(--accent)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          ),
        }}
        toastOptions={{
          duration: 3500,
          classNames: {
            toast: "navis-sonner-toast group",
            title: "navis-sonner-title",
            description: "navis-sonner-desc",
            actionButton: "navis-sonner-action",
            cancelButton: "navis-sonner-cancel",
            closeButton: "navis-sonner-close",
            icon: "navis-sonner-icon",
          },
        }}
      />
    </>
  );
}
