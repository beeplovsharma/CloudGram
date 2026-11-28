/**
 * Small JPEG previews of picked images and videos, sent with the upload so
 * the drive can show them. Anything the browser can't read gets none.
 */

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
