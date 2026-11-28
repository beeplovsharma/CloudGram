import type { LocalFile } from "@/core/ports/storage";
import { makeThumbnail } from "./thumbnail";

/** A picked file, read one slice at a time. */
export function fromBrowserFile(file: File): LocalFile {
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    thumbnail: () => makeThumbnail(file),
    read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
  };
}
