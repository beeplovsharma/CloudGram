/**
 * Picking files to upload so they can be opened again after a restart, and
 * opening them again: by path in the desktop app (pickedFiles.ts), by file
 * handle in Chrome and Edge (fileHandles.ts). Elsewhere files are picked the
 * usual way, and picked again to finish an upload.
 */
import type { LocalFile } from "@/core/ports/storage";
import { keepOnlyHandles, keepsHandles, pickFilesWithHandles, reopenHandle } from "./fileHandles";
import { fromBrowserFile } from "./localFile";
import { keepOnlyPaths, pickFilesByPath, picksByPath, reopenPath } from "./pickedFiles";

/** This platform has a picker of its own whose files can be opened again. */
export const reopensFiles = picksByPath || keepsHandles;

/** Asks for files to upload, with this platform's own picker. Empty when the user closes it. */
export async function pickFilesToUpload(): Promise<LocalFile[]> {
  if (picksByPath) return pickFilesByPath();
  if (keepsHandles) return (await pickFilesWithHandles()).map((file) => fromBrowserFile(file));
  return [];
}

/**
 * A file picked before, opened again: the file, "ask" when the browser must
 * first be allowed (`ask` only from a click, which lets it ask), or null when
 * it can't be found.
 */
export async function reopenFile(origin: string, ask: boolean): Promise<LocalFile | "ask" | null> {
  if (picksByPath) return reopenPath(origin);
  const file = await reopenHandle(origin, ask);
  return file instanceof File ? fromBrowserFile(file, origin) : file;
}

/** Lets go of every picked file but these, the files of uploads that didn't finish. */
export function keepOnlyOrigins(origins: string[]): void {
  void keepOnlyPaths(origins).catch(() => {});
  void keepOnlyHandles(origins).catch(() => {});
}
