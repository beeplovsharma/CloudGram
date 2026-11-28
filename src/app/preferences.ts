import { useEffect, useState } from "react";
import type { Theme, ViewMode } from "@/core/drive/types";
import type { TransferSpeed } from "@/core/ports/storage";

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

export function usePreferences() {
  const [theme, setTheme] = useRemembered<Theme>("cloudgram.theme", ["dark", "light"], "dark");
  const [view, setView] = useRemembered<ViewMode>("cloudgram.view", ["list", "grid"], "list");
  const [uploadSpeed, setUploadSpeed] = useRemembered<TransferSpeed>(
    "cloudgram.uploadSpeed",
    ["standard", "fast", "max"],
    "standard"
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  return { theme, setTheme, view, setView, uploadSpeed, setUploadSpeed };
}
