/**
 * The JPEG preview inside a camera's RAW photo, which browsers can't show
 * themselves. Sony ARW, Canon CR2, Nikon NEF and Adobe DNG are TIFF files: a
 * chain of directories (IFDs) of tagged values, and each format keeps a
 * full-size or screen-size JPEG in one of them, beside the sensor data. Only
 * the directories and that JPEG are read, never the sensor data.
 */

/** Reads `length` bytes from `offset` (fewer at the end of the file). */
export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

export interface RawPreview {
  offset: number;
  length: number;
  /** EXIF orientation of the photo, 1 (upright) to 8. */
  orientation: number;
}

const RAW_PHOTO = /\.(arw|cr2|nef|dng)$/i;

/** The directories sit near the start; this covers them in one read for every camera tried. */
const HEAD_BYTES = 256 * 1024;
/** Enough of a JPEG to reach its frame header, past any EXIF and thumbnail before it. */
const JPEG_HEAD_BYTES = 64 * 1024;
const MAX_DIRECTORIES = 32;

const TAG = {
  Compression: 0x0103,
  StripOffsets: 0x0111,
  Orientation: 0x0112,
  StripByteCounts: 0x0117,
  SubIFDs: 0x014a,
  JpegOffset: 0x0201,
  JpegLength: 0x0202,
};
const SHORT = 3;

export function isRawPhoto(name: string): boolean {
  return RAW_PHOTO.test(name);
}

/** Where the largest JPEG a browser can decode sits in the RAW file, or null when it has none. */
export async function findRawPreview(read: ReadAt, size: number): Promise<RawPreview | null> {
  const head = await read(0, Math.min(size, HEAD_BYTES));
  if (head.length < 8) return null;
  const little = head[0] === 0x49 && head[1] === 0x49; // "II"; "MM" is big-endian
  if (!little && !(head[0] === 0x4d && head[1] === 0x4d)) return null;
  const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (bytes: Uint8Array, at: number) => view(bytes).getUint16(at, little);
  const u32 = (bytes: Uint8Array, at: number) => view(bytes).getUint32(at, little);
  const bytesAt = (offset: number, length: number) =>
    offset + length <= head.length ? Promise.resolve(head.subarray(offset, offset + length)) : read(offset, length);
  if (u16(head, 2) !== 42) return null;

  const found = new Map<number, number>();
  let orientation = 1;
  const queue = [u32(head, 4)];
  const seen = new Set<number>();
  while (queue.length && seen.size < MAX_DIRECTORIES) {
    const at = queue.shift()!;
    if (!at || seen.has(at) || at + 2 > size) continue;
    const first = seen.size === 0;
    seen.add(at);
    const countBytes = await bytesAt(at, 2);
    if (countBytes.length < 2) continue;
    const count = u16(countBytes, 0);
    const table = await bytesAt(at + 2, count * 12 + 4);
    if (table.length < count * 12 + 4) continue;
    const entries = new Map<number, { type: number; count: number; at: number }>();
    for (let i = 0; i < count; i++) {
      const entry = i * 12;
      entries.set(u16(table, entry), { type: u16(table, entry + 2), count: u32(table, entry + 4), at: entry + 8 });
    }
    // A single value sits in the entry itself; a SHORT in its first two bytes.
    const value = (tag: number) => {
      const entry = entries.get(tag);
      if (!entry) return 0;
      return entry.type === SHORT ? u16(table, entry.at) : u32(table, entry.at);
    };

    if (first) orientation = value(TAG.Orientation) || 1;
    if (value(TAG.JpegOffset) && value(TAG.JpegLength)) found.set(value(TAG.JpegOffset), value(TAG.JpegLength));
    // A whole JPEG as the directory's one strip (old-style 6, or 7); the frame check below drops lossless sensor data.
    const compression = value(TAG.Compression);
    if ((compression === 6 || compression === 7) && entries.get(TAG.StripOffsets)?.count === 1 && value(TAG.StripByteCounts)) {
      found.set(value(TAG.StripOffsets), value(TAG.StripByteCounts));
    }
    const subs = entries.get(TAG.SubIFDs);
    if (subs) {
      const n = Math.min(subs.count, 8);
      const list = n === 1 ? table.subarray(subs.at, subs.at + 4) : await bytesAt(u32(table, subs.at), n * 4);
      for (let i = 0; i + 4 <= list.length; i += 4) queue.push(u32(list, i));
    }
    queue.push(u32(table, count * 12));
  }

  const largestFirst = [...found].filter(([offset, length]) => offset + length <= size).sort((a, b) => b[1] - a[1]);
  for (const [offset, length] of largestFirst) {
    if (isViewableJpeg(await read(offset, Math.min(length, JPEG_HEAD_BYTES)))) return { offset, length, orientation };
  }
  return null;
}

/** The RAW photo's preview as JPEG bytes, turned upright, or null when it has none. */
export async function readRawPreview(read: ReadAt, size: number): Promise<Uint8Array | null> {
  const preview = await findRawPreview(read, size);
  return preview && withOrientation(await read(preview.offset, preview.length), preview.orientation);
}

/** A JPEG whose frame is baseline, extended or progressive: what browsers decode. Lossless (SOF3) and the rest aren't. */
export function isViewableJpeg(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return marker <= 0xc2;
    if (marker === 0xd9 || marker === 0xda) return false;
    at += 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
  }
  return false;
}

/**
 * The JPEG with an EXIF orientation segment straight after its start, so
 * browsers turn it upright: previews are stored as the sensor saw them, with
 * the camera's orientation only in the RAW file's own directory.
 */
export function withOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  if (orientation < 2 || orientation > 8 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  // APP1, 34 bytes: "Exif\0\0", a big-endian TIFF header, one directory with one SHORT (Orientation), no next.
  const exif = [
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ];
  const out = new Uint8Array(jpeg.length + exif.length);
  out.set(jpeg.subarray(0, 2));
  out.set(exif, 2);
  out.set(jpeg.subarray(2), 2 + exif.length);
  return out;
}
