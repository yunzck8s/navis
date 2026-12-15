import { Check, Loader2 } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/utils";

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
  ai: "cds-btn-ai font-medium",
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
 * Shared Cowork semantic button primitive with built-in loading/success states
 * and CDS press/focus-ring tokens.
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
  const leading = loading ? (
    <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
  ) : success ? (
    <Check className="size-3.5 shrink-0" aria-hidden="true" />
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
        "inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap select-none",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    >
      {leading}
      {label}
      {!loading && rightIcon}
    </button>
  );
}

export interface IconButtonProps
  extends Omit<ButtonProps, "children" | "leftIcon" | "rightIcon" | "loadingLabel" | "successLabel"> {
  icon: React.ReactNode;
  "aria-label": string;
  active?: boolean;
}

/**
 * Compact square icon-only button matching CDS toolbar and action density.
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

  return (
    <button
      ref={ref}
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      data-active={active ? "true" : undefined}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center select-none",
        VARIANT_CLASSES[variant],
        ICON_SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      ) : success ? (
        <Check className="size-3.5" aria-hidden="true" />
      ) : (
        icon
      )}
    </button>
  );
}
