import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Slot } from "radix-ui";
import type * as React from "react";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 outline-none active:not-disabled:scale-[0.97] focus-visible:border-[var(--border-focus)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]/40 disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-[var(--sem-danger)] aria-invalid:ring-[var(--sem-danger-border)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--accent-solid)] text-[var(--ink-on-accent)] hover:bg-[var(--accent-solid-hover)]",
        destructive:
          "bg-[var(--sem-danger-solid)] text-[var(--ink-on-accent)] hover:bg-[var(--sem-danger-solid-hover)] focus-visible:ring-[var(--sem-danger-border)]",
        outline:
          "border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] shadow-[var(--specular-top)] hover:bg-[var(--bg-surface-1)]",
        secondary:
          "bg-[var(--bg-surface-2)] text-[var(--ink-primary)] hover:bg-[var(--bg-surface-3)]",
        ghost:
          "text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]",
        link: "text-[var(--accent)] hover:text-[var(--accent-hover)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 px-3.5 text-[13px] has-[>svg]:px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-[11px] has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 rounded-lg px-2.5 text-[12px] has-[>svg]:px-2",
        lg: "h-9 rounded-lg px-4 text-[13.5px] has-[>svg]:px-3.5",
        icon: "size-8",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-lg",
        "icon-lg": "size-9 rounded-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
