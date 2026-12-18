import type { LucideIcon, LucideProps } from "lucide-react";

export const NAVIS_ICON_PRESETS = {
  xs: { size: 12, strokeWidth: 1.75, absoluteStrokeWidth: false },
  sm: { size: 14, strokeWidth: 1.75, absoluteStrokeWidth: false },
  md: { size: 16, strokeWidth: 1.5, absoluteStrokeWidth: false },
  lg: { size: 18, strokeWidth: 1.5, absoluteStrokeWidth: false },
  xl: { size: 22, strokeWidth: 1.5, absoluteStrokeWidth: true },
} as const;

export type NavisIconSize = keyof typeof NAVIS_ICON_PRESETS;

export interface NavisIconProps
  extends Omit<LucideProps, "size" | "strokeWidth"> {
  icon: LucideIcon;
  scale?: NavisIconSize;
}

export function NavisIcon({
  icon: Icon,
  scale = "md",
  className,
  ...rest
}: NavisIconProps) {
  const preset = NAVIS_ICON_PRESETS[scale];
  return (
    <Icon
      aria-hidden="true"
      size={preset.size}
      strokeWidth={preset.strokeWidth}
      absoluteStrokeWidth={preset.absoluteStrokeWidth}
      className={className ? `shrink-0 ${className}` : "shrink-0"}
      {...rest}
    />
  );
}
