/**
 * Files shared to CloudGram from other apps, on Android: Share → CloudGram
 * from a file manager, gallery or any app. The app's activity notes each share
 * and the shell reads the files (src-tauri/src/shared.rs); here they become
 * LocalFiles to upload, read a chunk at a time as base64.
 */
import { invoke } from "@tauri-apps/api/core";
import type { LocalFile } from "@/core/ports/storage";
import { isTauri } from "./tauriFileSaver";
import { makeThumbnail } from "./thumbnail";

interface SharedEntry {
  id: number;
  name: string;
  size: number;
  type: string;
}

/** Images up to this size are read whole for a preview; larger ones, and videos, go without. */
const PREVIEW_MAX_BYTES = 24 * 1024 * 1024;

/** Only the Android app receives shares. */
export const receivesShares = isTauri() && typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

function fromBase64(text: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array }).fromBase64;
  if (native) return native(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

function fromShared(entry: SharedEntry): LocalFile {
  const read = async (offset: number, length: number) =>
    fromBase64(await invoke<string>("shared_read", { id: entry.id, offset, length }));
  return {
    name: entry.name,
    type: entry.type,
    size: entry.size,
    read,
    thumbnail:
      entry.type.startsWith("image/") && entry.size <= PREVIEW_MAX_BYTES
        ? async () => {
            const bytes = await read(0, entry.size);
            return makeThumbnail(new File([bytes as Uint8Array<ArrayBuffer>], entry.name, { type: entry.type }));
          }
        : undefined,
  };
}

/** The files shared since the last call, each handed over once, even to calls at the same time. Empty outside the Android app. */
export async function takeSharedFiles(): Promise<LocalFile[]> {
  if (!receivesShares) return [];
  const entries = await invoke<SharedEntry[]>("shared_take");
  return entries.map(fromShared);
}
