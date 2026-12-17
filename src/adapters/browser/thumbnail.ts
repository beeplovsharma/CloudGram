/**
 * Small JPEG previews of picked images and videos, sent with the upload so
 * the drive can show them. Anything the browser can't read gets none.
 */
import { SEEK_STRIP_COLUMNS } from "@/core/ports/storage";

/** Telegram's document previews are at most 320 px a side and 200 KB. */
const MAX_SIDE = 320;
const MAX_BYTES = 200 * 1024;
/** Larger images take too long to decode just for a preview. */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const VIDEO_TIMEOUT_MS = 10_000;

export async function makeThumbnail(file: File): Promise<Uint8Array | null> {
  try {
    const svg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
    if (svg && file.size <= MAX_IMAGE_BYTES) return await viaImage(file);
    if (file.type.startsWith("image/") && file.size <= MAX_IMAGE_BYTES) {
      const bitmap = await createImageBitmap(file);
      try {
        return await encode(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close();
      }
    }
    if (file.type.startsWith("video/")) return await videoFrame(file);
  } catch {
    // Formats the browser can't decode, such as HEIC in most of them.
  }
  return null;
}

/**
 * Decodes through an <img>, which handles SVG where createImageBitmap can't.
 * Scripts in an SVG never run in an <img>. One with only a viewBox has no
 * size, so it is drawn at the largest preview size.
 */
function viaImage(file: File): Promise<Uint8Array | null> {
  const url = URL.createObjectURL(file.type ? file : new Blob([file], { type: "image/svg+xml" }));
  const image = new Image();
  return new Promise<Uint8Array | null>((resolve) => {
    image.onload = () => {
      const width = image.naturalWidth || MAX_SIDE;
      const height = image.naturalHeight || MAX_SIDE;
      encode(image, width, height).then(resolve, () => resolve(null));
    };
    image.onerror = () => resolve(null);
    image.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}

/** Scales to fit 320 px and encodes as JPEG, lowering quality until it fits. */
async function encode(source: CanvasImageSource, width: number, height: number): Promise<Uint8Array | null> {
  if (!width || !height) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  // JPEG has no transparency; white reads better than black behind it.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.82, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_BYTES) return new Uint8Array(await blob.arrayBuffer());
  }
  return null;
}

/** A frame from a second in (or a tenth of the way, for short clips). */
function videoFrame(file: File): Promise<Uint8Array | null> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  return new Promise<Uint8Array | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), VIDEO_TIMEOUT_MS);
    const finish = (result: Promise<Uint8Array | null> | null) => {
      clearTimeout(timer);
      void Promise.resolve(result).then(resolve, () => resolve(null));
    };
    video.onerror = () => finish(null);
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(1, (video.duration || 0) / 10);
    };
    video.onseeked = () => finish(encode(video, video.videoWidth, video.videoHeight));
    video.src = url;
  }).finally(() => {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  });
}

/** A file read in ranges rather than held as a File: one picked by path, or shared from another app. */
export interface RangedFile {
  name: string;
  type: string;
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * A preview for a file read in ranges. Images are read whole, up to the usual
 * limit; a video's frame is decoded from the few ranges it needs, so even a
 * large one is never read in full.
 */
export async function makeRangedThumbnail(file: RangedFile): Promise<Uint8Array | null> {
  try {
    if (file.type.startsWith("image/")) {
      if (file.size > MAX_IMAGE_BYTES) return null;
      const bytes = await file.read(0, file.size);
      return await makeThumbnail(new File([bytes as Uint8Array<ArrayBuffer>], file.name, { type: file.type }));
    }
    if (file.type.startsWith("video/")) return await rangedVideoFrame(file);
  } catch {
    // Formats this platform can't decode.
  }
  return null;
}

async function rangedVideoFrame(file: RangedFile): Promise<Uint8Array | null> {
  const mb = await import("mediabunny");
  const input = new mb.Input({
    formats: mb.ALL_FORMATS,
    source: new mb.CustomSource({
      getSize: () => file.size,
      read: (start, end) => file.read(start, end - start),
      maxCacheSize: 8 * 1024 * 1024,
    }),
  });
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), VIDEO_TIMEOUT_MS));
  try {
    return await Promise.race([
      timeout,
      (async () => {
        const track = await input.getPrimaryVideoTrack();
        if (!track || !(await track.canDecode())) return null;
        const duration = await track.computeDuration().catch(() => 0);
        const scale = Math.min(1, MAX_SIDE / Math.max(track.displayWidth, track.displayHeight, 1));
        const sink = new mb.CanvasSink(track, {
          width: Math.max(1, Math.round(track.displayWidth * scale)),
          height: Math.max(1, Math.round(track.displayHeight * scale)),
          fit: "fill",
        });
        const frame = await sink.getCanvas(Math.min(1, duration / 10));
        if (!frame) return null;
        const canvas = frame.canvas;
        return encode(canvas as CanvasImageSource, canvas.width, canvas.height);
      })(),
    ]);
  } finally {
    input.dispose();
  }
}

/** One frame of a seek strip, in CSS pixels as the player shows it. */
const STRIP_TILE = { width: 160, height: 90 };
/** Shorter videos are quick to scrub without previews. */
const STRIP_MIN_SECONDS = 30;
/** Long enough for a feature-length film; the upload waits for it at most this long. */
const STRIP_TIMEOUT_MS = 90_000;

/**
 * Seek-bar previews for a video (LocalFile.seekStrip), decoded from the
 * ranges they need, so a large file is never read whole. Null when it's
 * short or can't be decoded here.
 */
export async function makeSeekStrip(file: RangedFile): Promise<Uint8Array | null> {
  if (!file.type.startsWith("video/")) return null;
  const mb = await import("mediabunny");
  const input = new mb.Input({
    formats: mb.ALL_FORMATS,
    source: new mb.CustomSource({
      getSize: () => file.size,
      read: (start, end) => file.read(start, end - start),
      maxCacheSize: 8 * 1024 * 1024,
    }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), STRIP_TIMEOUT_MS)));
  try {
    return await Promise.race([
      timeout,
      (async () => {
        const track = await input.getPrimaryVideoTrack();
        if (!track || !(await track.canDecode())) return null;
        const duration = await track.computeDuration();
        if (!(duration >= STRIP_MIN_SECONDS)) return null;
        const grid = document.createElement("canvas");
        grid.width = STRIP_TILE.width * SEEK_STRIP_COLUMNS;
        grid.height = STRIP_TILE.height * SEEK_STRIP_COLUMNS;
        const context = grid.getContext("2d");
        if (!context) return null;
        context.fillStyle = "#000";
        context.fillRect(0, 0, grid.width, grid.height);
        const count = SEEK_STRIP_COLUMNS ** 2;
        const times = Array.from({ length: count }, (_, index) => ((index + 0.5) / count) * duration);
        const sink = new mb.CanvasSink(track, { ...STRIP_TILE, fit: "contain", poolSize: 2 });
        let index = 0;
        for await (const frame of sink.canvasesAtTimestamps(times)) {
          const x = (index % SEEK_STRIP_COLUMNS) * STRIP_TILE.width;
          const y = Math.floor(index / SEEK_STRIP_COLUMNS) * STRIP_TILE.height;
          if (frame) context.drawImage(frame.canvas as CanvasImageSource, x, y);
          index++;
        }
        const blob = await new Promise<Blob | null>((resolve) => grid.toBlob(resolve, "image/jpeg", 0.6));
        return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      })(),
    ]);
  } catch {
    // Formats this platform can't decode.
    return null;
  } finally {
    clearTimeout(timer);
    input.dispose();
  }
}
