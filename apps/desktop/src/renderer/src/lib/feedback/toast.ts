import { type ExternalToast, toast } from "sonner";

export interface NavisToastAction {
  label: string;
  onClick: () => void;
  /** 默认 true：保证「AI 诊断」等交互按钮即便快速双击也严格仅执行 1 次 */
  once?: boolean;
}

export interface NavisToastOptions {
  /** 单条通知自身 ID：仅用于去重与 loading -> success/error 原地更新（非 Toaster 容器 ID） */
  id?: string;
  description?: string;
  duration?: number;
  action?: NavisToastAction;
  cancel?: NavisToastAction;
  testId?: string;
}

export interface NavisPromiseToastResult {
  title: string;
  description?: string;
  duration?: number;
  action?: NavisToastAction;
  cancel?: NavisToastAction;
  testId?: string;
}

export interface AssertiveAnnouncement {
  seq: number;
  text: string;
}

export const TOAST_DURATION = {
  micro: 2000,
  success: 3200,
  info: 4000,
  actionable: 6000,
  warning: 6000,
  persistent: Number.POSITIVE_INFINITY,
} as const;

let assertiveSeq = 0;
const assertiveListeners = new Set<(a: AssertiveAnnouncement | null) => void>();

export function subscribeAssertiveToast(
  listener: (a: AssertiveAnnouncement | null) => void,
): () => void {
  assertiveListeners.add(listener);
  return () => {
    assertiveListeners.delete(listener);
  };
}

/** R12: 关键错误/告警显式推送至 Navis 独立 aria-live="assertive" 播报区 */
export function announceAssertiveToast(
  title: string,
  description?: string,
): void {
  const text = description ? `${title}：${description}` : title;
  const payload: AssertiveAnnouncement = { seq: ++assertiveSeq, text };
  for (const listener of assertiveListeners) {
    listener(payload);
  }
}

function wrapAction(action?: NavisToastAction): ExternalToast["action"] {
  if (!action) return undefined;
  let invoked = false;
  const singleShot = action.once !== false;
  return {
    label: action.label,
    onClick: () => {
      if (singleShot && invoked) return;
      invoked = true;
      action.onClick();
    },
  };
}

/**
 * 映射为 Sonner ExternalToast。
 * 注意（R12）：Navis 使用单一全局未命名 <NavisToaster />，因此不传递 toasterId；
 * 若未来新增第二个具名 <Toaster id="..." />，须在此处及所有 toast.promise() 入口统一显式传入 toasterId。
 */
function toSonnerOpts(
  opts: NavisToastOptions | undefined,
  defaultDuration: number,
): ExternalToast {
  return {
    id: opts?.id,
    description: opts?.description,
    duration: opts?.duration ?? defaultDuration,
    testId: opts?.testId,
    action: wrapAction(opts?.action),
    cancel: wrapAction(opts?.cancel),
  };
}

function toPromiseBranchToast(
  res: string | NavisPromiseToastResult,
  defaultDuration: number,
  isAssertive: boolean,
): ExternalToast & { message: string } {
  if (typeof res === "string") {
    if (isAssertive) announceAssertiveToast(res);
    return { message: res, duration: defaultDuration };
  }
  if (isAssertive) {
    announceAssertiveToast(res.title, res.description);
  }
  const effectiveDuration =
    res.duration ??
    (res.action && !isAssertive ? TOAST_DURATION.actionable : defaultDuration);
  return {
    message: res.title,
    description: res.description,
    duration: effectiveDuration,
    testId: res.testId,
    action: wrapAction(res.action),
    cancel: wrapAction(res.cancel),
  };
}

export const navisToast = {
  micro: (title: string, opts?: NavisToastOptions) =>
    toast.success(title, toSonnerOpts(opts, TOAST_DURATION.micro)),

  success: (title: string, opts?: NavisToastOptions) =>
    toast.success(title, toSonnerOpts(opts, TOAST_DURATION.success)),

  info: (title: string, opts?: NavisToastOptions) =>
    toast.info(title, toSonnerOpts(opts, TOAST_DURATION.info)),

  warning: (title: string, opts?: NavisToastOptions) => {
    announceAssertiveToast(title, opts?.description);
    return toast.warning(title, toSonnerOpts(opts, TOAST_DURATION.warning));
  },

  error: (title: string, opts?: NavisToastOptions) => {
    announceAssertiveToast(title, opts?.description);
    return toast.error(title, toSonnerOpts(opts, TOAST_DURATION.persistent));
  },

  loading: (title: string, opts?: NavisToastOptions) =>
    toast.loading(title, toSonnerOpts(opts, TOAST_DURATION.persistent)),

  /**
   * 富对象异步 Promise 封装（兼容 Sonner 2.0.8 ExternalToast 扩展返回结构）：
   * 绝不丢弃 description、action、cancel 或 duration；error 分支默认常驻（TOAST_DURATION.persistent）并触发 assertive 播报。
   */
  promise<T>(
    promise: Promise<T> | (() => Promise<T>),
    config: {
      id?: string;
      loading: string;
      success: string | ((data: T) => string | NavisPromiseToastResult);
      error: string | ((err: unknown) => string | NavisPromiseToastResult);
    },
  ) {
    return toast.promise(promise, {
      id: config.id,
      loading: config.loading,
      success: (data) => {
        const res =
          typeof config.success === "string"
            ? config.success
            : config.success(data);
        return toPromiseBranchToast(res, TOAST_DURATION.success, false);
      },
      error: (err) => {
        const res =
          typeof config.error === "string" ? config.error : config.error(err);
        return toPromiseBranchToast(res, TOAST_DURATION.persistent, true);
      },
    });
  },

  /**
   * 富交互异步流主力原语（K8s apply/delete/helm/workload、远程保存、VM 启动等统一采用）：
   * 以固定 per-toast id 实现 loading -> success/error 原地切换，错误默认常驻并完整保留 description 与单次触发「AI 诊断」按钮。
   */
  async runAsync<T>(
    id: string,
    loadingTitle: string,
    task: () => Promise<T>,
    handlers: {
      onSuccess: (data: T) => {
        title: string;
        opts?: Omit<NavisToastOptions, "id">;
      };
      onError: (err: unknown) => {
        title: string;
        opts?: Omit<NavisToastOptions, "id">;
      };
    },
  ): Promise<T> {
    navisToast.loading(loadingTitle, { id });
    try {
      const data = await task();
      const s = handlers.onSuccess(data);
      navisToast.success(s.title, {
        ...s.opts,
        id,
        duration:
          s.opts?.duration ??
          (s.opts?.action ? TOAST_DURATION.actionable : TOAST_DURATION.success),
      });
      return data;
    } catch (err) {
      const e = handlers.onError(err);
      navisToast.error(e.title, {
        ...e.opts,
        id,
        duration: e.opts?.duration ?? TOAST_DURATION.persistent,
      });
      throw err;
    }
  },

  dismiss: (id?: string | number) => {
    if (id === undefined) {
      for (const listener of assertiveListeners) {
        listener(null);
      }
    }
    return toast.dismiss(id);
  },
};
