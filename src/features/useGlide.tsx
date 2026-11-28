/**
 * A hover highlight that glides between the options of a list or menu, rather
 * than each option lighting up on its own. It follows the pointer and keyboard
 * focus (menus move focus with the arrow keys), fades out when the pointer
 * leaves, and on coming back appears in place instead of sliding from afar.
 *
 *   const glide = useGlide("[role=menuitem]", "rounded-xl cg-glass");
 *   <div ref={glide.ref} className="relative">{glide.pill}{options}</div>
 *
 * Options must be `relative` so they draw above the pill. Disabled ones are skipped.
 */
import { useEffect, useState } from "react";
import type { Transition } from "motion/react";
import * as m from "motion/react-m";
import { GLIDE } from "./motion";

type Box = { x: number; y: number; width: number; height: number };

const INSTANT: Transition = { duration: 0 };

export function useGlide(itemSelector: string, className: string) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [state, setState] = useState<{ box: Box; visible: boolean; jump: boolean } | null>(null);

  useEffect(() => {
    if (!root) return;
    const follow = (event: Event) => {
      const item = (event.target as Element | null)?.closest?.(itemSelector) as HTMLElement | null;
      if (!item || !root.contains(item) || item.matches("[data-disabled], :disabled, [aria-disabled='true']")) return;
      // Offsets ignore transforms, such as a menu's opening pop or a pressed button.
      let x = item.offsetLeft;
      let y = item.offsetTop;
      for (let parent = item.offsetParent as HTMLElement | null; parent && parent !== root; parent = parent.offsetParent as HTMLElement | null) {
        x += parent.offsetLeft;
        y += parent.offsetTop;
      }
      const box = { x, y, width: item.offsetWidth, height: item.offsetHeight };
      setState((previous) => ({ box, visible: true, jump: !previous?.visible }));
    };
    const hide = () => setState((previous) => previous && { ...previous, visible: false });
    root.addEventListener("pointerover", follow);
    root.addEventListener("focusin", follow);
    root.addEventListener("pointerleave", hide);
    return () => {
      root.removeEventListener("pointerover", follow);
      root.removeEventListener("focusin", follow);
      root.removeEventListener("pointerleave", hide);
    };
  }, [root, itemSelector]);

  const pill = state && (
    <m.div
      aria-hidden
      className={`pointer-events-none absolute top-0 left-0 ${className}`}
      initial={false}
      animate={{ ...state.box, opacity: state.visible ? 1 : 0 }}
      transition={
        state.jump
          ? { ...GLIDE, x: INSTANT, y: INSTANT, width: INSTANT, height: INSTANT, opacity: { duration: 0.12 } }
          : { ...GLIDE, opacity: { duration: 0.15 } }
      }
    />
  );

  return { ref: setRoot, pill };
}
