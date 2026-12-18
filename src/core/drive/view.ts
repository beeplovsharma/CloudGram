import type { DriveItem, FileKind, FolderSummary, ListingRequest } from "./types";

export const ROOT = "/";
export const RECENT_LIMIT = 50;

export function folderName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The direct child of `parent` that is, or contains, `path`. */
function childContaining(parent: string, path: string): string | null {
  const prefix = parent === ROOT ? ROOT : `${parent}/`;
  if (path === parent || !path.startsWith(prefix)) return null;
  const segment = path.slice(prefix.length).split("/", 1)[0];
  return segment ? prefix + segment : null;
}

/**
 * Direct subfolders of `parent`. Folders listed in `known` come first, in that
 * order, which keeps empty folders visible. Folders only implied by a file's
 * path follow in the order they appear.
 */
export function childFolders(
  items: readonly DriveItem[],
  known: readonly string[],
  parent: string
): FolderSummary[] {
  const counts = new Map<string, number>();
  for (const path of known) {
    const child = childContaining(parent, path);
    if (child && !counts.has(child)) counts.set(child, 0);
  }
  for (const item of items) {
    if (item.trashed || item.archived || item.shared || item.vault) continue;
    const child = childContaining(parent, item.folderPath);
    if (child) counts.set(child, (counts.get(child) ?? 0) + 1);
  }
  return [...counts].map(([path, fileCount]) => ({ path, name: folderName(path), fileCount }));
}

/** Where a file shared with the user sits in what was sent: "/Trip/Day 1", or the top. */
const sharedPath = (item: DriveItem) => (item.sharedFolder ? `/${item.sharedFolder}` : ROOT);

/**
 * Direct subfolders of `parent` in what was shared with the user, from the
 * folders files were sent in. Folders of the same name from different people
 * show as one.
 */
export function sharedFolders(items: readonly DriveItem[], parent: string): FolderSummary[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.shared) continue;
    const child = childContaining(parent, sharedPath(item));
    if (child) counts.set(child, (counts.get(child) ?? 0) + 1);
  }
  return [...counts].map(([path, fileCount]) => ({ path, name: folderName(path), fileCount }));
}

const newestFirst = (a: DriveItem, b: DriveItem) => b.modifiedAt - a.modifiedAt;
const newestTrashedFirst = (a: DriveItem, b: DriveItem) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0);

/**
 * The files to show, newest first. Trashed files show only in the trash, and
 * archived ones only in the archive. A search covers the section's files: the
 * whole drive, the archive or the trash.
 */
export function listFiles(
  items: readonly DriveItem[],
  { section, folder, query, trashedDir }: ListingRequest
): DriveItem[] {
  const inTrash = section === "trash";
  const inArchive = section === "archive";
  const inShared = section === "shared";
  const inVault = section === "vault";
  const candidates = items.filter(
    (item) =>
      Boolean(item.vault) === inVault &&
      Boolean(item.shared) === inShared &&
      Boolean(item.trashed) === inTrash &&
      (inTrash || Boolean(item.archived) === inArchive)
  );
  const needle = query.trim().toLocaleLowerCase();
  if (needle) {
    return candidates
      .filter((item) => item.name.toLocaleLowerCase().includes(needle))
      .sort(inTrash ? newestTrashedFirst : newestFirst);
  }
  switch (section) {
    case "my-files":
      return candidates.filter((item) => item.folderPath === folder).sort(newestFirst);
    case "starred":
      return candidates.filter((item) => item.starred).sort(newestFirst);
    case "recent":
      return candidates.sort(newestFirst).slice(0, RECENT_LIMIT);
    case "archive":
    case "vault":
      return candidates.sort(newestFirst);
    case "trash":
      return candidates.filter((item) => item.trashedDir === trashedDir).sort(newestTrashedFirst);
    case "shared":
      return candidates.filter((item) => sharedPath(item) === folder).sort(newestFirst);
  }
}

/** Everything stored, including trash, which still occupies the channel. */
export function totalBytes(items: readonly DriveItem[]): number {
  // Files shared with the user live in other people's chats.
  // Shared files live in other people's chats; the vault keeps even its size private.
  return items.reduce((sum, item) => sum + (item.shared || item.vault ? 0 : item.size), 0);
}

/** In the order they're shown, which never changes, so each keeps its colour. */
export const FILE_KINDS: readonly FileKind[] = ["videos", "images", "documents", "audio", "archives", "other"];

const KIND_EXTENSIONS: Record<Exclude<FileKind, "other">, string[]> = {
  videos: ["mp4", "mkv", "mov", "avi", "webm", "m4v", "wmv", "flv", "3gp", "mpg", "mpeg", "ts"],
  images: ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "svg", "tif", "tiff", "avif", "raw", "arw", "cr2", "nef", "dng", "psd"],
  documents: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "rtf", "odt", "ods", "odp", "csv", "epub", "pages", "numbers", "key"],
  audio: ["mp3", "m4a", "wav", "flac", "aac", "ogg", "opus", "wma", "aiff"],
  archives: ["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "iso", "dmg"],
};

/** The underlying file of "movie.mkv.003" is "movie.mkv". */
const SPLIT_SUFFIX = /\.\d{3}$/;

/** What sort of file this is, from its MIME type or else its extension. */
export function fileKind(item: Pick<DriveItem, "name" | "type">): FileKind {
  const type = item.type ?? "";
  if (type.startsWith("video/")) return "videos";
  if (type.startsWith("image/")) return "images";
  if (type.startsWith("audio/")) return "audio";
  const name = item.name.replace(SPLIT_SUFFIX, "");
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  for (const kind of FILE_KINDS) {
    if (kind !== "other" && KIND_EXTENSIONS[kind].includes(extension)) return kind;
  }
  if (type.startsWith("text/") || type === "application/pdf") return "documents";
  return "other";
}

/** Images and videos can have a preview picture. */
export function hasPreview(item: Pick<DriveItem, "name" | "type">): boolean {
  const kind = fileKind(item);
  return kind === "images" || kind === "videos";
}

const MEDIA_TYPES: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/opus",
};

/**
 * The MIME type to serve a file as. Stored types can be missing or generic,
 * and browsers never guess that a file is SVG, so the extension fills in.
 */
export function mediaType(item: Pick<DriveItem, "name" | "type">): string {
  const stored = item.type ?? "";
  if (stored && stored !== "application/octet-stream") return stored;
  const name = item.name.replace(SPLIT_SUFFIX, "");
  const dot = name.lastIndexOf(".");
  return (dot > 0 && MEDIA_TYPES[name.slice(dot + 1).toLowerCase()]) || stored || "application/octet-stream";
}

/** Images, videos and audio open in the viewer; other files are downloaded. */
export function canOpen(item: Pick<DriveItem, "name" | "type" | "parts">): boolean {
  const kind = fileKind(item);
  return Boolean(item.parts?.length) && (kind === "images" || kind === "videos" || kind === "audio");
}

/** Bytes stored per kind of file, trash included, in FILE_KINDS order; kinds with none left out. */
export function storageByKind(items: readonly DriveItem[]): { kind: FileKind; bytes: number }[] {
  const totals = new Map<FileKind, number>();
  for (const item of items) {
    if (!item.shared && !item.vault) totals.set(fileKind(item), (totals.get(fileKind(item)) ?? 0) + item.size);
  }
  return FILE_KINDS.filter((kind) => (totals.get(kind) ?? 0) > 0).map((kind) => ({ kind, bytes: totals.get(kind)! }));
}

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatSize(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  // 1023.5 and up would round to "1024", so move to the next unit.
  while (value >= 1023.5 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const decimals = unit >= 2 && value < 10 ? 1 : 0;
  return `${value.toFixed(decimals)} ${UNITS[unit]}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Whole calendar days from `then` to `now` in local time, unaffected by DST. */
function calendarDaysBetween(then: Date, now: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(now) - day(then)) / 86_400_000);
}

/** "Today, 10:42", "Yesterday", "Mon", "Nov 20" or "Nov 20, 2025". */
export function formatModified(modifiedAt: number, now: Date = new Date()): string {
  const then = new Date(modifiedAt);
  const days = calendarDaysBetween(then, now);
  if (days === 0) {
    const two = (n: number) => String(n).padStart(2, "0");
    return `Today, ${two(then.getHours())}:${two(then.getMinutes())}`;
  }
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return WEEKDAYS[then.getDay()];
  const date = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
  return then.getFullYear() === now.getFullYear() ? date : `${date}, ${then.getFullYear()}`;
}

const BADGE_ALIASES: Record<string, string> = {
  docx: "DOC",
  jpeg: "JPG",
  pptx: "PPT",
  xlsx: "XLS",
};

/** Short type label for a file, such as "PDF" or "XLS". */
export function extensionBadge(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "FILE";
  const extension = name.slice(dot + 1).toLowerCase();
  return BADGE_ALIASES[extension] ?? extension.slice(0, 4).toUpperCase();
}

/** "2.4 MB/s". */
export function formatSpeed(bytesPerSecond: number): string {
  return `${formatSize(bytesPerSecond)}/s`;
}

/** Time left at the current speed: "12 s left", "4 min left", "1 h 5 min left". */
export function formatTimeLeft(remainingBytes: number, bytesPerSecond: number): string | null {
  if (bytesPerSecond <= 0 || !Number.isFinite(bytesPerSecond)) return null;
  const seconds = Math.ceil(Math.max(0, remainingBytes) / bytesPerSecond);
  if (seconds < 60) return `${seconds} s left`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min left` : `${hours} h left`;
}
