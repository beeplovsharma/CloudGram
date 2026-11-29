import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { Theme, ViewMode } from "@/core/drive/types";
import type { SpeedChoice } from "@/core/drive/autoSpeed";

/** A choice remembered in this browser. Falls back when storage is blocked. */
function useRemembered<T extends string>(key: string, choices: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key) as T | null;
      return saved && choices.includes(saved) ? saved : fallback;
    } catch {
      return fallback;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private browsing: the choice lasts for this visit only.
    }
  }, [key, value]);

  return [value, setValue] as const;
}


/**
 * A circle of `color` growing from `origin` until it covers the screen; then
 * `swap` runs beneath it and it fades out. Transform and opacity only, so it
 * runs on the GPU.
 */
function spreadCircle(origin: { x: number; y: number }, color: string, swap: () => void): void {
  const { x, y } = origin;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const circle = document.createElement("div");
  Object.assign(circle.style, {
    position: "fixed",
    left: `${x - radius}px`,
    top: `${y - radius}px`,
    width: `${radius * 2}px`,
    height: `${radius * 2}px`,
    borderRadius: "50%",
    background: color,
    zIndex: "2147483647",
    pointerEvents: "none",
    transform: "scale(0)",
    willChange: "transform, opacity",
  });
  document.body.append(circle);
  const grow = circle.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], {
    duration: 420,
    easing: "cubic-bezier(0.25, 0.8, 0.25, 1)",
    fill: "forwards",
  });
  void grow.finished.then(() => {
    swap();
    const fade = circle.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease-out", fill: "forwards" });
    void fade.finished.finally(() => circle.remove());
  });
}

/** The colour behind the app in each theme, for the browser's own bars. */
const THEME_COLORS = { dark: "#010205", light: "#f4f7fd" } as const;

export function usePreferences() {
  const [theme, setTheme] = useRemembered<Theme>("cloudgram.theme", ["dark", "light"], "dark");
  const [view, setView] = useRemembered<ViewMode>("cloudgram.view", ["list", "grid"], "list");
  // A new key: the first speed setting saved "standard" for everyone, which would hide Auto.
  const [uploadSpeed, setUploadSpeed] = useRemembered<SpeedChoice>(
    "cloudgram.uploadSpeedChoice",
    ["auto", "standard", "fast", "max"],
    "auto"
  );

  const [sidebar, setSidebar] = useRemembered<"expanded" | "collapsed">(
    "cloudgram.sidebar",
    ["expanded", "collapsed"],
    "expanded"
  );
  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => setSidebar(collapsed ? "collapsed" : "expanded"),
    [setSidebar]
  );

  // A layout effect, so the class is in place by the time `flushSync` returns below.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    // Safari's toolbar and the iPhone status bar take the page's colour.
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  }, [theme]);

  /**
   * Switches theme. Given the point clicked, the new theme spreads from it in
   * a circle, as Telegram's night mode does. Instant where the browser can't,
   * or the system asks for reduced motion.
   */
  const changeTheme = useCallback(
    (next: Theme, origin?: { x: number; y: number }) => {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!origin || reduced) {
        setTheme(next);
        return;
      }
      // Touch screens: a circle in the new theme's colour grows from the button, by
      // scaling (smooth on phones, unlike the page-wide clip below), then the page
      // switches under it and it fades away.
      if (window.matchMedia("(pointer: coarse)").matches || !("startViewTransition" in document)) {
        spreadCircle(origin, THEME_COLORS[next], () => flushSync(() => setTheme(next)));
        return;
      }
      const transition = document.startViewTransition(() => flushSync(() => setTheme(next)));
      void transition.ready.then(() => {
        const { x, y } = origin;
        const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: 480, easing: "cubic-bezier(0.25, 0.8, 0.25, 1)", pseudoElement: "::view-transition-new(root)" }
        );
      });
    },
    [setTheme]
  );

  return {
    theme,
    setTheme: changeTheme,
    view,
    setView,
    uploadSpeed,
    setUploadSpeed,
    sidebarCollapsed: sidebar === "collapsed",
    setSidebarCollapsed,
  };
}
