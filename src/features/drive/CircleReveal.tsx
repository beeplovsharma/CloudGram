/**
 * Shows its content in a circle growing out of `origin`, and hides it by
 * shrinking back there: the phone sidebar opening from the menu button.
 *
 * Done with transforms only, so phones run it on the GPU without repainting
 * each frame (an animated clip-path is repainted every frame, which stutters
 * on Android). A round container scales up from the origin and clips what's
 * inside; the content inside scales down by the same amount about the same
 * point, so it stays put while the circle uncovers it.
 */
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { animate, useMotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";

const OPEN_S = 0.42;
const CLOSE_S = 0.32;
const EASE = [0.25, 0.8, 0.25, 1] as const;
/** Scale can't be 0: the content's counter-scale divides by it. */
const NEAR_ZERO = 0.001;

export function CircleReveal(props: { open: boolean; origin: { x: number; y: number }; children: ReactNode; className?: string }) {
  const { open, origin, children, className = "" } = props;
  const [shown, setShown] = useState(open);
  const scale = useMotionValue(NEAR_ZERO);
  const inverse = useTransform(scale, (value) => 1 / Math.max(value, NEAR_ZERO));

  useLayoutEffect(() => {
    if (open) setShown(true);
  }, [open]);

  useEffect(() => {
    if (!shown) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (open) {
      const run = animate(scale, 1, { duration: reduced ? 0 : OPEN_S, ease: EASE });
      return () => run.stop();
    }
    const run = animate(scale, NEAR_ZERO, { duration: reduced ? 0 : CLOSE_S, ease: EASE, onComplete: () => setShown(false) });
    return () => run.stop();
  }, [open, shown, scale]);

  if (!shown) return null;
  const radius = Math.hypot(Math.max(origin.x, innerWidth - origin.x), Math.max(origin.y, innerHeight - origin.y));
  return (
    <m.div
      aria-hidden={!open}
      className="pointer-events-none fixed z-40 overflow-hidden rounded-full will-change-transform"
      style={{ left: origin.x - radius, top: origin.y - radius, width: radius * 2, height: radius * 2, scale }}
    >
      <m.div
        className={`pointer-events-auto absolute h-dvh w-screen will-change-transform ${className}`}
        // The viewport's corner, inside the circle, and scaled about the origin.
        style={{ left: radius - origin.x, top: radius - origin.y, scale: inverse, transformOrigin: `${origin.x}px ${origin.y}px` }}
      >
        {children}
      </m.div>
    </m.div>
  );
}
