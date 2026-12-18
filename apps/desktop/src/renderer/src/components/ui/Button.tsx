import { Check, Loader2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type * as React from "react";
import { MOTION_SPRING, MOTION_TRANSITION } from "../../lib/motion/presets";
import { cn } from "../../lib/utils";
import { NavisIcon } from "./NavisIcon";

export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "danger-ghost"
  | "ai";

export type ButtonSize = "xs" | "sm" | "md";

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: "navis-accent-btn font-medium",
  secondary: "cds-btn-secondary font-medium",
  ghost: "cds-ghost-btn",
  danger: "cds-btn-danger font-medium",
  "danger-ghost": "cds-btn-danger-ghost",
  ai: "font-medium border border-[var(--ws-cowork-border)] bg-[var(--ws-cowork-soft)] text-[var(--ws-cowork)] hover:brightness-105 transition-[background-color,border-color,color,filter,transform] duration-120",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 text-[11px] gap-1 rounded-md",
  sm: "h-7 px-2.5 text-[12px] gap-1.5 rounded-lg",
  md: "h-8 px-3.5 text-[13px] gap-2 rounded-lg",
};

const ICON_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 w-6 rounded-md",
  sm: "h-7 w-7 rounded-lg",
  md: "h-8 w-8 rounded-lg",
};

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  loadingLabel?: string;
  success?: boolean;
  successLabel?: string;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  ref?: React.Ref<HTMLButtonElement>;
}

/**
 * Shared Navis semantic button primitive with tactile press detent,
 * R16 high-contrast solid surfaces, and fixed-slot animated state icons.
 */
export function Button({
  variant = "secondary",
  size = "sm",
  loading = false,
  loadingLabel,
  success = false,
  successLabel,
  leftIcon,
  rightIcon,
  disabled,
  type = "button",
  className,
  children,
  ref,
  ...rest
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  const hasLeading = Boolean(loading || success || leftIcon);
  const leadingKey = loading ? "loading" : success ? "success" : "idle";
  const leadingNode = loading ? (
    <NavisIcon icon={Loader2} scale="sm" className="animate-spin" />
  ) : success ? (
    <NavisIcon icon={Check} scale="sm" />
  ) : (
    leftIcon
  );

  const label =
    loading && loadingLabel
      ? loadingLabel
      : success && successLabel
        ? successLabel
        : children;

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap select-none active:not-disabled:scale-[0.97]",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    >
      {hasLeading && (
        <span className="relative inline-flex size-3.5 shrink-0 items-center justify-center">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={leadingKey}
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{
                opacity: 0,
                scale: 0.75,
                transition: MOTION_TRANSITION.exitPopover,
              }}
              transition={MOTION_SPRING.tactile}
              className="inline-flex items-center justify-center"
            >
              {leadingNode}
            </motion.span>
          </AnimatePresence>
        </span>
      )}
      {label}
      {!loading && rightIcon}
    </button>
  );
}

export interface IconButtonProps
  extends Omit<
    ButtonProps,
    "children" | "leftIcon" | "rightIcon" | "loadingLabel" | "successLabel"
  > {
  icon: React.ReactNode;
  "aria-label": string;
  active?: boolean;
}

/**
 * Compact square icon-only button matching Navis toolbar density & tactile detent.
 */
export function IconButton({
  icon,
  variant = "ghost",
  size = "sm",
  loading = false,
  success = false,
  active,
  disabled,
  type = "button",
  className,
  ref,
  ...rest
}: IconButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  const iconKey = loading ? "loading" : success ? "success" : "idle";
  const iconNode = loading ? (
    <NavisIcon icon={Loader2} scale="sm" className="animate-spin" />
  ) : success ? (
    <NavisIcon icon={Check} scale="sm" />
  ) : (
    icon
  );

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      data-active={active ? "true" : undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center select-none active:not-disabled:scale-[0.96]",
        VARIANT_CLASSES[variant],
        ICON_SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={iconKey}
          initial={{ opacity: 0, scale: 0.7 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{
            opacity: 0,
            scale: 0.75,
            transition: MOTION_TRANSITION.exitPopover,
          }}
          transition={MOTION_SPRING.tactile}
          className="inline-flex items-center justify-center"
        >
          {iconNode}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}
