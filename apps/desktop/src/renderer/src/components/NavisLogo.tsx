import { cn } from "../lib/utils";

interface NavisLogoProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

const logoUrl = new URL("../../navis.svg", import.meta.url).href;

export function NavisLogo({ size = "md", className }: NavisLogoProps) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0",
        size === "sm" && "size-6",
        size === "md" && "size-7",
        size === "lg" && "size-10",
        className,
      )}
      aria-hidden="true"
    >
      <img src={logoUrl} alt="" className="size-full" draggable={false} />
    </span>
  );
}
