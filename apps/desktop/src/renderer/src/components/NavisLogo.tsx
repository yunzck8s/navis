import { cn } from "../lib/utils";

interface NavisLogoProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * Minimalist geometric compass mark for Navis.
 */
export function NavisLogo({ size = "md", className }: NavisLogoProps) {
  const px = size === "sm" ? 18 : size === "lg" ? 28 : 22;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-lg",
        size === "sm" && "size-6",
        size === "md" && "size-7",
        size === "lg" && "size-10 rounded-xl",
        className,
      )}
      style={{
        backgroundColor: "var(--accent-soft)",
        color: "var(--accent)",
      }}
      aria-hidden="true"
    >
      <svg
        width={px}
        height={px}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle
          cx="12"
          cy="12"
          r="9"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeOpacity="0.88"
        />
        <path
          d="M12 5.2L14.55 12L12 18.8L9.45 12L12 5.2Z"
          fill="currentColor"
        />
        <circle cx="12" cy="12" r="1.45" fill="var(--bg-canvas)" />
      </svg>
    </span>
  );
}
