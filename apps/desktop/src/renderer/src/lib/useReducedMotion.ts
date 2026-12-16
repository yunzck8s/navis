import { useEffect, useState } from "react";
import { useAppStore } from "../store/useAppStore";

/**
 * Returns true when reduced motion is active via either the in-app
 * `appSettings.reducedMotion === "reduced"` preference or OS `prefers-reduced-motion`.
 */
export function useReducedMotion(): boolean {
  const pref = useAppStore((s) => s.appSettings.reducedMotion);
  const [osReduced, setOsReduced] = useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setOsReduced(mql.matches);
    update();
    mql.addEventListener?.("change", update);
    return () => mql.removeEventListener?.("change", update);
  }, []);

  if (pref === "reduced") return true;
  return osReduced;
}
