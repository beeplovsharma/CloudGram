/**
 * One highlight that glides to whichever item is selected, instead of each
 * item drawing its own. Place it first inside a `relative` container; it finds
 * the selected item by `selector` and follows it whenever `watch` changes.
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import * as m from "motion/react-m";
import { GLIDE } from "./motion";

interface SlidingPillProps {
  container: RefObject<HTMLElement | null>;
  /** Finds the selected item inside the container. */
  selector: string;
  /** Anything that can change which item is selected, or where it sits. */
  watch: unknown[];
  className: string;
}

type Box = { x: number; y: number; width: number; height: number };
/** A resize, such as the sidebar collapsing, moves the pill with its item at once. */
const INSTANT = { duration: 0 };

export function SlidingPill({ container, selector, watch, className }: SlidingPillProps) {
  const [box, setBox] = useState<Box | null>(null);
  const [resizing, setResizing] = useState(false);

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const measure = (fromResize: boolean) => {
      const item = root.querySelector<HTMLElement>(selector);
      setResizing(fromResize);
      setBox(item ? { x: item.offsetLeft, y: item.offsetTop, width: item.offsetWidth, height: item.offsetHeight } : null);
    };
    measure(false);
    // The observer also reports once on starting; that isn't a resize.
    let started = false;
    const resize = new ResizeObserver(() => {
      if (started) measure(true);
      started = true;
    });
    resize.observe(root);
    return () => resize.disconnect();
  }, [container, selector, ...watch]);

  if (!box) return null;
  return (
    <m.div
      aria-hidden
      className={`pointer-events-none absolute top-0 left-0 ${className}`}
      initial={false}
      animate={box}
      transition={resizing ? INSTANT : GLIDE}
    />
  );
}
