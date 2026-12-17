/**
 * Files picked to upload in the desktop app: through the system's dialog, by
 * path (src-tauri/src/picks.rs), so an upload the app closed in the middle of
 * carries on after a restart without the file being picked again.
 */
import { invoke } from "@tauri-apps/api/core";
import type { LocalFile } from "@/core/ports/storage";
import { mediaType } from "@/core/drive/view";
import { isTauri } from "./tauriFileSaver";
import { makeRangedThumbnail, makeSeekStrip } from "./thumbnail";

interface Picked {
  path: string;
  name: string;
  size: number;
}

/** The desktop app picks by path; phones and browsers can't. */
export const picksByPath =
  isTauri() && typeof navigator !== "undefined" && !/Android|iPhone|iPad/i.test(navigator.userAgent);

const PREFIX = "path:";

function fromPicked({ path, name, size }: Picked): LocalFile {
  const stored = mediaType({ name, type: "" });
  const type = stored === "application/octet-stream" ? "" : stored;
  const read = async (offset: number, length: number) =>
    new Uint8Array(await invoke<ArrayBuffer>("picked_read", { path, offset, length }));
  const file = { name, type, size, read };
  return { ...file, origin: PREFIX + path, thumbnail: () => makeRangedThumbnail(file), seekStrip: () => makeSeekStrip(file) };
}

/** Asks for files to upload. Empty when the user closes the dialog. */
export async function pickFilesByPath(): Promise<LocalFile[]> {
  return (await invoke<Picked[]>("pick_files")).map(fromPicked);
}

/** Whether this origin names a picked path. */
export const isPathOrigin = (origin: string) => origin.startsWith(PREFIX);

/** A picked file, opened again; null when it was moved, deleted, or never picked here. */
export async function reopenPath(origin: string): Promise<LocalFile | null> {
  if (!picksByPath || !isPathOrigin(origin)) return null;
  const picked = await invoke<Picked | null>("picked_reopen", { path: origin.slice(PREFIX.length) });
  return picked ? fromPicked(picked) : null;
}

/** Forgets every picked path but those of these origins. */
export async function keepOnlyPaths(origins: string[]): Promise<void> {
  if (!picksByPath) return;
  const paths = origins.filter(isPathOrigin).map((origin) => origin.slice(PREFIX.length));
  await invoke("picked_keep_only", { paths });
}
