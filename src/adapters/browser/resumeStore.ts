/**
 * Upload progress kept in this browser (or app), so a reload carries on where
 * it was. Records left behind by uploads never picked up again are dropped
 * after a week: by then Telegram has long let go of the chunks they point to.
 */
import type { ResumeStore } from "@/core/ports/resumeStore";

const PREFIX = "cloudgram.resume.";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface Record {
  at: number;
  value: unknown;
}

function keys(): string[] {
  const found: string[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key?.startsWith(PREFIX)) found.push(key);
  }
  return found;
}

export function createLocalResumeStore(now: () => number = Date.now): ResumeStore {
  // Storage blocked (some private windows): nothing is kept, uploads just start over.
  try {
    for (const key of keys()) {
      const record = JSON.parse(localStorage.getItem(key) ?? "null") as Record | null;
      if (!record || typeof record.at !== "number" || now() - record.at > MAX_AGE_MS) localStorage.removeItem(key);
    }
  } catch {
    // Unreadable records are simply not used.
  }
  return {
    get<T>(key: string) {
      try {
        const record = JSON.parse(localStorage.getItem(PREFIX + key) ?? "null") as Record | null;
        return (record?.value ?? undefined) as T | undefined;
      } catch {
        return undefined;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify({ at: now(), value } satisfies Record));
      } catch {
        // Full or blocked: this upload won't carry on after a restart.
      }
    },
    delete(key) {
      try {
        localStorage.removeItem(PREFIX + key);
      } catch {
        // Blocked: nothing was kept anyway.
      }
    },
    clear() {
      try {
        for (const key of keys()) localStorage.removeItem(key);
      } catch {
        // Blocked: nothing was kept anyway.
      }
    },
  };
}
