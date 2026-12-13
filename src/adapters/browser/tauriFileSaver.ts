/**
 * Downloads in the desktop and mobile apps (Tauri): the system's own save
 * dialog, then the file written to disk chunk by chunk as it arrives, so any
 * size saves with flat memory, as Chrome's save picker does on the web.
 */
import { open as openDialog, save } from "@tauri-apps/plugin-dialog";
import { open, remove } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { SaveCancelled, type FileSaver, type FileSink } from "@/core/ports/fileSaver";

/** Running inside the Tauri app rather than a browser. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** A name that stays one file inside the chosen folder. */
function safeName(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, "_").replace(/^\.+$/, "_") || "download";
}

/**
 * Android's webview can only hand the app text, so bytes sent through the fs
 * plugin go as a JSON array of numbers: slow enough to cap downloads near
 * 1 MB/s. There, chunks go as base64 to the app's own save commands
 * (src-tauri/src/saves.rs).
 */
const ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** Bytes as base64, in slices: one String.fromCharCode call can't take 512 KB of arguments. */
function toBase64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (native) return native.call(bytes);
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

async function androidSinkAt(path: string): Promise<FileSink> {
  const id = await invoke<number>("save_open", { path });
  return {
    write: (chunk) => invoke("save_write", { id, data: toBase64(chunk) }),
    close: () => invoke("save_close", { id }),
    async abort() {
      await invoke("save_close", { id }).catch(() => {});
      await remove(path).catch(() => {});
    },
  };
}

async function sinkAt(path: string): Promise<FileSink> {
  if (ANDROID) return androidSinkAt(path);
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
