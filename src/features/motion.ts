/**
 * Shared motion presets, so every animation has the same feel: short, soft
 * springs that settle without wobbling for long. Components animate with `m.*`
 * from "motion/react-m"; the root loads only the core features (see main.tsx).
 */
import type { Transition } from "motion/react";

/** Small things: digits, icons, menu items. Quick with a hint of bounce. */
export const POP: Transition = { type: "spring", stiffness: 520, damping: 30, mass: 0.6 };

/** Panels, cards and screens moving into place. */
export const GLIDE: Transition = { type: "spring", stiffness: 380, damping: 36, mass: 0.8 };

/** Bars and sizes that follow a value, like upload progress. */
export const FOLLOW: Transition = { type: "spring", stiffness: 140, damping: 26 };

/** Enter from slightly below, leave slightly upward. */
export const RISE = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
} as const;
