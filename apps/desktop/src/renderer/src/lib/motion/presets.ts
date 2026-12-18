import type { Transition } from "motion/react";

/**
 * 强力 CSS 缓动曲线（源自 Emil Kowalski / Apple Fluid Interfaces）。
 * 严禁在 UI 入场中使用 ease-in。
 */
export const MOTION_EASE = {
  /** 入场 / 退场主力强减速曲线 (Emil --ease-out) */
  outQuint: [0.23, 1, 0.32, 1] as const,
  /** 高阻尼精密位移曲线（视图变形、高度切换） */
  outExpo: [0.19, 1, 0.22, 1] as const,
  /** iOS / macOS 抽屉与表单滑行曲线 */
  drawer: [0.32, 0.72, 0, 1] as const,
  /** 屏幕内元素平滑变形（非入退场） */
  inOutQuart: [0.77, 0, 0.175, 1] as const,
} as const;

export const MOTION_DURATION = {
  instant: 0,
  micro: 0.09, // 90ms: 退场 Popover / Hover 显隐
  exitFast: 0.11, // 110ms: 标准退场
  exitPanel: 0.14, // 140ms: 大面板 / 模态框退场
  crossFade: 0.15, // 150ms: 工作区切换 / 减动效淡入淡出
  base: 0.2, // 200ms: 标准 CSS 过渡上限
} as const;

/**
 * 供非 Motion 场景（如自定义物理模拟或测试审计）参考的等价刚度/阻尼表，
 * 由 motion-dom@15.0.3 getSpringOptions() 精确求解（mass = 1）。
 */
export const SPRING_PHYSICS_REF = {
  snappy: { stiffness: 846.2, damping: 58.2, mass: 1 },
  tactile: { stiffness: 685.4, damping: 46.1, mass: 1 },
  popover: { stiffness: 846.2, damping: 58.2, mass: 1 },
  sheet: { stiffness: 476.0, damping: 43.6, mass: 1 },
  drawer: { stiffness: 349.7, damping: 37.4, mass: 1 },
  listItem: { stiffness: 566.4, damping: 47.6, mass: 1 },
  gentle: { stiffness: 398.1, damping: 46.9, mass: 1 },
  reorder: { stiffness: 566.4, damping: 44.7, mass: 1 },
  detent: { stiffness: 685.4, damping: 44.5, mass: 1 },
} as const;

/**
 * 强制配对 visualDuration 与 bounce，规避 motion-dom@15.0.3 中
 * 省略 bounce 时 isTimeDefined=false 静默回退到 stiffness:100/damping:10 的缺陷。
 */
function defineSpring(visualDuration: number, bounce: number): Transition {
  return {
    type: "spring",
    visualDuration,
    bounce,
  };
}

export const MOTION_SPRING = {
  /** 极速无过冲：layoutId 指示器、悬浮胶囊、状态切换 */
  snappy: defineSpring(0.18, 0),
  /** 轻盈触觉：开关拨片、完成徽标、图标微弹 */
  tactile: defineSpring(0.2, 0.12),
  /** 浮层展开：Popover、DropdownMenu、Slash 菜单 */
  popover: defineSpring(0.18, 0),
  /** 模态与审批卡：Dialog、ApprovalCard、ElicitationCard */
  sheet: defineSpring(0.24, 0),
  /** 侧边抽屉与大结构：Sidebar、InspectorDrawer、ResourceDetailDrawer、Composer FLIP */
  drawer: defineSpring(0.28, 0),
  /** 列表项入场与补位：Subagent 分支、Follow-Up 队列 */
  listItem: defineSpring(0.22, 0),
  /** 过阻尼沉稳过渡：欢迎页、工作区微位移（bounce < 0 在 Motion v15 为精确过阻尼） */
  gentle: defineSpring(0.34, -0.15),
  /** 拖拽重排归位：Pi Follow-Up Queue Reorder */
  reorder: defineSpring(0.22, 0.06),
  /** 物理磁吸档位：CodexPowerSlider 5 档卡位 */
  detent: defineSpring(0.2, 0.15),
} as const satisfies Record<string, Transition>;

export const MOTION_TRANSITION = {
  ...MOTION_SPRING,
  /** 通用快速退场（比入场快 35–40%） */
  exitFast: {
    type: "tween",
    duration: MOTION_DURATION.exitFast,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 小型浮层退场 */
  exitPopover: {
    type: "tween",
    duration: MOTION_DURATION.micro,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 模态框 / 抽屉退场 */
  exitPanel: {
    type: "tween",
    duration: MOTION_DURATION.exitPanel,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 工作区切换 / 减动效淡入淡出 */
  crossFade: {
    type: "tween",
    duration: MOTION_DURATION.crossFade,
    ease: MOTION_EASE.outQuint,
  } satisfies Transition,
  /** 布局投影专用配置（大面板自动按尺寸加权质量） */
  layoutAutoMass: {
    type: "spring",
    visualDuration: 0.26,
    bounce: 0,
    mass: "auto",
  } satisfies Transition,
} as const;

/**
 * Popover / Menu 锚点原点计算（严格锚定触发器边缘）
 */
export function resolveTransformOrigin(
  side: "top" | "bottom" | "left" | "right",
  align: "start" | "center" | "end" = "start",
): string {
  const alignMap = { start: "left", center: "center", end: "right" } as const;
  const vAlignMap = { start: "top", center: "center", end: "bottom" } as const;
  switch (side) {
    case "bottom":
      return `top ${alignMap[align]}`;
    case "top":
      return `bottom ${alignMap[align]}`;
    case "right":
      return `${vAlignMap[align]} left`;
    case "left":
      return `${vAlignMap[align]} right`;
  }
}
