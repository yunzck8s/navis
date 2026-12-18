import { LazyMotion, MotionConfig, domMax } from "motion/react";
import type { ReactNode } from "react";
import { useAppStore } from "../../store/useAppStore";
import { MOTION_SPRING } from "./presets";

export function NavisMotionProvider({ children }: { children: ReactNode }) {
  const pref = useAppStore((s) => s.appSettings.reducedMotion);

  return (
    <LazyMotion features={domMax}>
      <MotionConfig
        reducedMotion={pref === "reduced" ? "always" : "user"}
        transition={MOTION_SPRING.snappy}
      >
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
