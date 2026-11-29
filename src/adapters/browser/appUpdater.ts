/**
 * Updates for the desktop app (Tauri's updater): the app asks the latest
 * GitHub release whether there's a newer version, downloads it, checks its
 * signature against the public key built into the app (tauri.conf.json), and
 * restarts into it. On the web and on phones there is nothing to update here.
 */
import { isTauri } from "./tauriFileSaver";

export interface AvailableUpdate {
  version: string;
  /** The release notes, if any. */
  notes: string | null;
  /** Downloads and installs it, then restarts the app. `onProgress` gets 0–1, or null when the size is unknown. */
  install(onProgress: (fraction: number | null) => void): Promise<void>;
}

/** The running app's version, or null outside the desktop app. */
export async function appVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return null;
  }
}

/** Whether this build can update itself: the desktop app, not the web or phones. */
export function canUpdate(): boolean {
  return isTauri() && !/Android|iPhone|iPad/i.test(navigator.userAgent);
}

/** A newer version, or null when this one is the latest. Rejects when the check fails (offline, say). */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body?.trim() || null,
    async install(onProgress) {
      let total = 0;
      let received = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
          onProgress(total ? 0 : null);
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          onProgress(total ? Math.min(received / total, 1) : null);
        } else {
          onProgress(1);
        }
      });
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    },
  };
}
