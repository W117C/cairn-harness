import type { MutableRefObject } from "react";
import { useLayoutEffect } from "react";
import { appMotionReduced } from "./motion-pref";

interface EmptySurfaceEffectsDeps {
  showEmpty: boolean;
  composerZoneRef: MutableRefObject<HTMLDivElement | null>;
  prevEmptyRect: MutableRefObject<DOMRect | null>;
}

/** Empty-home geometry only: remember the composer rect and animate its move into a conversation. */
export function useEmptySurfaceEffects(deps: EmptySurfaceEffectsDeps): void {
  const { showEmpty, composerZoneRef, prevEmptyRect } = deps;

  useLayoutEffect(() => {
    if (!showEmpty) return;
    const el = composerZoneRef.current;
    if (el !== null) prevEmptyRect.current = el.getBoundingClientRect();
  });

  useLayoutEffect(() => {
    if (showEmpty) return;
    const el = composerZoneRef.current;
    const prev = prevEmptyRect.current;
    if (el === null || prev === null) return;
    prevEmptyRect.current = null;
    const next = el.getBoundingClientRect();
    const dy = prev.top - next.top;
    if (Math.abs(dy) < 8) return;
    if (appMotionReduced()) return;
    el.animate(
      [
        { transform: `translateY(${String(dy)}px)`, opacity: 0.6 },
        { transform: "translateY(0px)", opacity: 1 },
      ],
      { duration: 200, easing: "ease-out" },
    );
  }, [showEmpty]);
}
