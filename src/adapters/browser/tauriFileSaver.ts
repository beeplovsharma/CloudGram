/**
 * Downloads in the desktop and mobile apps (Tauri): the system's own save
 * dialog, then the file written to disk chunk by chunk as it arrives, so any
 * size saves with flat memory, as Chrome's save picker does on the web.
 */
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { open, remove } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import { SaveCancelled, type FileSaver, type FileSink } from "@/core/ports/fileSaver";

/** Running inside the Tauri app rather than a browser. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** A name that stays one file inside the chosen folder. */
function safeName(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, "_").replace(/^\.+$/, "_") || "download";
}

async function sinkAt(path: string): Promise<FileSink> {
  const file = await open(path, { write: true, create: true, truncate: true });
  return {
    async write(chunk) {
      let at = 0;
      while (at < chunk.length) at += await file.write(chunk.subarray(at));
    },
    close: () => file.close(),
    async abort() {
      await file.close().catch(() => {});
      await remove(path).catch(() => {});
    },
  };
}

export function createTauriFileSaver(): FileSaver {
  return {
    maxBytes: null,
    async create(fileName) {
      const path = await save({ defaultPath: safeName(fileName) });
      if (!path) throw new SaveCancelled();
      return sinkAt(path);
    },
    async chooseFolder() {
      const folder = await openDialog({ directory: true, recursive: true });
      if (!folder || Array.isArray(folder)) throw new SaveCancelled();
      return { create: async (fileName) => sinkAt(await join(folder, safeName(fileName))) };
    },
  };
}
