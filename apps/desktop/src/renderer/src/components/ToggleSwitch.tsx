import { cn } from "../lib/utils";

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  size?: "sm" | "md";
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  size = "md",
}: ToggleSwitchProps) {
  const isSm = size === "sm";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-45",
        isSm ? "h-[18px] w-[32px]" : "h-[20px] w-[36px]",
      )}
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--border-strong)",
      }}
    >
      <span
        className={cn(
          "pointer-events-none inline-block rounded-full bg-white shadow-xs transition-transform duration-150",
          isSm ? "size-3.5" : "size-4",
          checked
            ? isSm
              ? "translate-x-[16px]"
              : "translate-x-[18px]"
            : "translate-x-[2px]",
        )}
      />
    </button>
  );
}
