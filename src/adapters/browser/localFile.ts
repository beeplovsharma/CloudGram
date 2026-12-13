import type { LocalFile } from "@/core/ports/storage";
import { handleOriginOf } from "./fileHandles";
import { makeThumbnail } from "./thumbnail";

/** A picked file, read one slice at a time. `origin`: where it was opened again from, after a restart. */
export function fromBrowserFile(file: File, origin = handleOriginOf(file)): LocalFile {
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    thumbnail: () => makeThumbnail(file),
    read: async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
    ...(origin && { origin }),
  };
}
