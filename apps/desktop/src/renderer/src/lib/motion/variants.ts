import type { Variants } from "motion/react";
import { MOTION_EASE, MOTION_TRANSITION } from "./presets";

/** 模态框背景遮罩 */
export const backdropVariants: Variants = {
  initial: { opacity: 0 },
  animate: {
    opacity: 1,
    transition: { duration: 0.16, ease: MOTION_EASE.outQuint },
  },
  exit: {
    opacity: 0,
    transition: MOTION_TRANSITION.exitFast,
  },
};

/** 居中对话框（SettingsModal / ConfirmDialog / FormDialog） */
export const dialogPanelVariants: Variants = {
  initial: { opacity: 0, scale: 0.96, y: 6 },
  animate: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: MOTION_TRANSITION.sheet,
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 4,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 原点对齐浮层（Popover / DropdownMenu / SlashCommandMenu） */
export function createPopoverVariants(side: "top" | "bottom"): Variants {
  const offsetY = side === "top" ? 4 : -4;
  return {
    initial: { opacity: 0, scale: 0.96, y: offsetY, filter: "blur(1.5px)" },
    animate: {
      opacity: 1,
      scale: 1,
      y: 0,
      filter: "blur(0px)",
      transition: {
        ...MOTION_TRANSITION.popover,
        filter: { duration: 0.12, ease: MOTION_EASE.outQuint },
      },
    },
    exit: {
      opacity: 0,
      scale: 0.97,
      y: offsetY * 0.5,
      filter: "blur(0px)",
      transition: MOTION_TRANSITION.exitPopover,
    },
  };
}

/** 右侧滑出抽屉（InspectorDrawer / K8s ResourceDetailDrawer） */
export const rightDrawerVariants: Variants = {
  initial: { opacity: 0, x: 24 },
  animate: {
    opacity: 1,
    x: 0,
    transition: MOTION_TRANSITION.drawer,
  },
  exit: {
    opacity: 0,
    x: 16,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 审批与交互卡片（ApprovalCard / ElicitationCard） */
export const approvalCardVariants: Variants = {
  initial: { opacity: 0, y: 12, scale: 0.97 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: MOTION_TRANSITION.sheet,
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.98,
    transition: MOTION_TRANSITION.exitPanel,
  },
};

/** 悬浮回底胶囊（Jump-to-Latest Pill） */
export const floatingPillVariants: Variants = {
  initial: { opacity: 0, y: 10, scale: 0.94 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: MOTION_TRANSITION.snappy,
  },
  exit: {
    opacity: 0,
    y: 6,
    scale: 0.95,
    transition: MOTION_TRANSITION.exitPopover,
  },
};

/** 子智能体分支错峰涌现（最多封顶 4 项延迟，避免长列表等待） */
export const staggerBranchContainerVariants: Variants = {
  initial: {},
  animate: {
    transition: {
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
};

export const staggerBranchItemVariants: Variants = {
  initial: { opacity: 0, x: -6 },
  animate: {
    opacity: 1,
    x: 0,
    transition: MOTION_TRANSITION.listItem,
  },
  exit: {
    opacity: 0,
    x: -4,
    transition: MOTION_TRANSITION.exitFast,
  },
};
