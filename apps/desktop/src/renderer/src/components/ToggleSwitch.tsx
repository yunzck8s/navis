import { motion } from "motion/react";
import { MOTION_SPRING } from "../lib/motion/presets";
import { cn } from "../lib/utils";

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  testId?: string;
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  size = "md",
  testId,
}: ToggleSwitchProps) {
  const isSm = size === "sm";

  return (
    <motion.button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      whileTap={disabled ? undefined : "pressed"}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-[background-color] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45",
        checked ? "justify-end" : "justify-start",
        isSm ? "h-[18px] w-[32px]" : "h-[20px] w-[36px]",
      )}
      style={{
        backgroundColor: checked
          ? "var(--accent-solid)"
          : "var(--border-strong)",
      }}
    >
      <motion.span
        layout
        transition={MOTION_SPRING.tactile}
        variants={{
          pressed: { scaleX: 1.18, scaleY: 0.94 },
        }}
        style={{ originX: checked ? 1 : 0 }}
        className={cn(
          "pointer-events-none block rounded-full bg-[var(--ink-on-accent)] shadow-xs",
          isSm ? "size-3.5" : "size-4",
        )}
      />
    </motion.button>
  );
}
