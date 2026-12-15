import { create } from "zustand";

export type ToastTone = "loading" | "success" | "info" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
  variant?: "default" | "ai";
}

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
  meta?: string;
  actions?: ToastAction[];
  durationMs: number;
  createdAt: number;
}

export interface ToastPushInput {
  id?: string;
  tone: ToastTone;
  title: string;
  description?: string;
  meta?: string;
  actions?: ToastAction[];
  durationMs?: number;
}

export type ToastUpdatePatch = Partial<Omit<ToastItem, "id">>;

const DEFAULT_DURATION_MS: Record<ToastTone, number> = {
  loading: Number.POSITIVE_INFINITY,
  error: Number.POSITIVE_INFINITY,
  success: 3500,
  info: 4000,
  warning: 6000,
};

const MAX_VISIBLE_TOASTS = 4;
let toastSeq = 0;

function trimToasts(items: ToastItem[]): ToastItem[] {
  const next = [...items];
  while (next.length > MAX_VISIBLE_TOASTS) {
    const dropIdx = next.findIndex((item) => item.tone !== "loading");
    if (dropIdx >= 0) {
      next.splice(dropIdx, 1);
    } else {
      next.shift();
    }
  }
  return next;
}

interface ToastState {
  toasts: ToastItem[];
  push(input: ToastPushInput): string;
  update(id: string, patch: ToastUpdatePatch): void;
  dismiss(id: string): void;
  clear(): void;
}

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],

  push(input) {
    const id = input.id ?? `toast-${++toastSeq}-${Date.now()}`;
    const item: ToastItem = {
      id,
      tone: input.tone,
      title: input.title,
      description: input.description,
      meta: input.meta,
      actions: input.actions,
      durationMs: input.durationMs ?? DEFAULT_DURATION_MS[input.tone],
      createdAt: Date.now(),
    };
    set((state) => {
      const existingIdx = state.toasts.findIndex((t) => t.id === id);
      if (existingIdx >= 0) {
        const next = [...state.toasts];
        next[existingIdx] = item;
        return { toasts: next };
      }
      return { toasts: trimToasts([...state.toasts, item]) };
    });
    return id;
  },

  update(id, patch) {
    set((state) => ({
      toasts: state.toasts.map((item) => {
        if (item.id !== id) return item;
        const nextTone = patch.tone ?? item.tone;
        const durationMs =
          patch.durationMs !== undefined
            ? patch.durationMs
            : patch.tone && patch.tone !== item.tone
              ? DEFAULT_DURATION_MS[nextTone]
              : item.durationMs;
        const createdAt =
          patch.createdAt ??
          (patch.tone && patch.tone !== item.tone
            ? Date.now()
            : item.createdAt);
        return {
          ...item,
          ...patch,
          tone: nextTone,
          durationMs,
          createdAt,
        };
      }),
    }));
  },

  dismiss(id) {
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },

  clear() {
    set({ toasts: [] });
  },
}));
