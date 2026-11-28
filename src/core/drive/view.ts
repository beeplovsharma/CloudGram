import type { DriveItem, FolderSummary, ListingRequest } from "./types";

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
    if (item.trashed) continue;
    const child = childContaining(parent, item.folderPath);
    if (child) counts.set(child, (counts.get(child) ?? 0) + 1);
  }
  return [...counts].map(([path, fileCount]) => ({ path, name: folderName(path), fileCount }));
}

const newestFirst = (a: DriveItem, b: DriveItem) => b.modifiedAt - a.modifiedAt;

/**
 * The files to show, newest first. A search covers the whole drive, or only the
 * trash while the trash is open.
 */
export function listFiles(
  items: readonly DriveItem[],
  { section, folder, query }: ListingRequest
): DriveItem[] {
  const inTrash = section === "trash";
  const candidates = items.filter((item) => Boolean(item.trashed) === inTrash);
  const needle = query.trim().toLocaleLowerCase();
  if (needle) {
    return candidates
      .filter((item) => item.name.toLocaleLowerCase().includes(needle))
      .sort(newestFirst);
  }
  switch (section) {
    case "my-files":
      return candidates.filter((item) => item.folderPath === folder).sort(newestFirst);
    case "starred":
      return candidates.filter((item) => item.starred).sort(newestFirst);
    case "recent":
      return candidates.sort(newestFirst).slice(0, RECENT_LIMIT);
    case "trash":
      return candidates.sort(newestFirst);
    case "shared":
      return [];
  }
}

/** Everything stored, including trash, which still occupies the channel. */
export function totalBytes(items: readonly DriveItem[]): number {
  return items.reduce((sum, item) => sum + item.size, 0);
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
