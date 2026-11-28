/**
 * The file catalog is an append-only log of text messages in the storage
 * channel. Each message records one change; replaying them in message order
 * gives the drive. Entries are never edited, so one change costs one message
 * however large the library is.
 *
 *   cloudgram/1 {"op":"add","id":"…","name":"a.pdf","size":10,…,"parts":[{"msg":7,"size":10}]}
 *   cloudgram/1 {"op":"rename","id":"…","name":"b.pdf","at":…}
 *   cloudgram/1 {"op":"move","id":"…","folder":"/Work","at":…}
 *   cloudgram/1 {"op":"copy","id":"<new>","name":"a.pdf","folder":"/","at":…} plus the source id
 *   cloudgram/1 {"op":"mkdir","path":"/Work/New","at":…}
 *   cloudgram/1 {"op":"mvdir","path":"/Work/New","to":"/Archive/Old","at":…}
 *   cloudgram/1 {"op":"rmdir","path":"/Work/Old","at":…}
 *   cloudgram/1 {"op":"trash","ids":["…","…"],"at":…} and likewise restore,
 *               archive, unarchive, star, unstar and delete
 *
 * mvdir renames or moves a folder with everything in it, in one entry.
 * A copy names the same messages as its source, so nothing is uploaded again.
 * Trash and archive only flag files; delete removes them from the catalog,
 * and their messages are deleted once no other file (a copy) still uses them.
 * Entries about a file the catalog doesn't have are skipped, and so are
 * unknown operations, so older versions can read newer logs.
 */
import type { LogEntry } from "../ports/channelLog";
import type { DriveItem, StoredPart } from "./types";

export const ENTRY_PREFIX = "cloudgram/1 ";

export interface AddFileEntry {
  op: "add";
  id: string;
  name: string;
  size: number;
  /** MIME type, or "". */
  type: string;
  folder: string;
  /** Epoch milliseconds. */
  at: number;
  parts: StoredPart[];
}

export interface RenameEntry {
  op: "rename";
  id: string;
  name: string;
  at: number;
}

export interface MoveEntry {
  op: "move";
  id: string;
  folder: string;
  at: number;
}

export interface CopyEntry {
  op: "copy";
  /** The new file's id. */
  id: string;
  from: string;
  name: string;
  folder: string;
  at: number;
}

export interface MakeFolderEntry {
  op: "mkdir";
  path: string;
  at: number;
}

/** Renames or moves a folder: every path at or under `path` moves to `to`. */
export interface MoveFolderEntry {
  op: "mvdir";
  path: string;
  to: string;
  at: number;
}

/**
 * Forgets folders made with mkdir, at or under `path`. Files are untouched: a
 * folder still shows while a file in it is neither trashed nor archived.
 */
export interface RemoveFolderEntry {
  op: "rmdir";
  path: string;
  at: number;
}

export type BulkOp = "trash" | "restore" | "archive" | "unarchive" | "star" | "unstar" | "delete";

/** Changes several files at once. */
export interface BulkEntry {
  op: BulkOp;
  ids: string[];
  at: number;
}

const BULK_OPS: readonly string[] = ["trash", "restore", "archive", "unarchive", "star", "unstar", "delete"];
/** Files named in one bulk entry, which keeps it well inside a message. */
export const MAX_BULK_IDS = 60;

export type CatalogEntry =
  | AddFileEntry
  | RenameEntry
  | MoveEntry
  | CopyEntry
  | MakeFolderEntry
  | MoveFolderEntry
  | RemoveFolderEntry
  | BulkEntry;

/** Whether `path` is `folder` or inside it. */
export function isWithin(path: string, folder: string): boolean {
  return path === folder || (folder === "/" ? path.startsWith("/") : path.startsWith(`${folder}/`));
}

/** `path` with its `from` prefix replaced by `to`. */
function rebase(path: string, from: string, to: string): string {
  return to + path.slice(from.length);
}

/** Longest file name accepted, in characters. */
export const MAX_NAME_LENGTH = 255;

/** Telegram allows 4096 characters in a message. */
export const MAX_ENTRY_LENGTH = 4096;

export function encodeEntry(entry: CatalogEntry): string {
  if (entry.op !== "add") return ENTRY_PREFIX + JSON.stringify(entry);
  const { op, id, name, size, type, folder, at, parts } = entry;
  const wire = { op, id, name, size, type, folder, at, parts: parts.map((p) => ({ msg: p.messageId, size: p.size })) };
  return ENTRY_PREFIX + JSON.stringify(wire);
}

/** A trimmed name, or null if it can't be a file name. */
export function cleanName(input: string): string | null {
  const name = input.trim();
  return name && name.length <= MAX_NAME_LENGTH ? name : null;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isText = (value: unknown, max = 1024): value is string =>
  typeof value === "string" && value.length <= max;
const isFolder = (value: unknown): value is string =>
  isText(value) && (value === "/" || /^(\/[^/]+)+$/.test(value));
const isId = (value: unknown): value is string => isText(value, 64) && value !== "";
const isName = (value: unknown): value is string => isText(value, MAX_NAME_LENGTH) && value.trim() !== "";

function decodeParts(value: unknown, size: number): StoredPart[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const parts: StoredPart[] = [];
  for (const part of value) {
    if (!isCount(part?.msg) || part.msg === 0 || !isCount(part?.size) || part.size === 0) return null;
    parts.push({ messageId: part.msg, size: part.size });
  }
  return parts.reduce((sum, p) => sum + p.size, 0) === size ? parts : null;
}

/** The entry in a log message, or null for any other message. */
export function decodeEntry(text: string): CatalogEntry | null {
  if (!text.startsWith(ENTRY_PREFIX)) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.slice(ENTRY_PREFIX.length));
  } catch {
    return null;
  }
  const { op, id, name, size, type, folder, at } = raw ?? {};
  if (op === "mkdir") return isFolder(raw.path) && raw.path !== "/" && isCount(at) ? { op, path: raw.path, at } : null;
  if (op === "rmdir") return isFolder(raw.path) && raw.path !== "/" && isCount(at) ? { op, path: raw.path, at } : null;
  if (op === "mvdir") {
    const { path, to } = raw;
    if (!isFolder(path) || !isFolder(to) || path === "/" || to === "/" || !isCount(at)) return null;
    return isWithin(to, path) ? null : { op, path, to, at };
  }
  if (typeof op === "string" && BULK_OPS.includes(op)) {
    const ids = raw.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BULK_IDS || !ids.every(isId) || !isCount(at)) return null;
    return { op: op as BulkOp, ids, at };
  }
  if (!isId(id) || !isCount(at)) return null;
  switch (op) {
    case "rename":
      return isName(name) ? { op, id, name, at } : null;
    case "move":
      return isFolder(folder) ? { op, id, folder, at } : null;
    case "copy":
      return isId(raw.from) && isName(name) && isFolder(folder) ? { op, id, from: raw.from, name, folder, at } : null;
    case "add":
      break;
    default:
      return null;
  }
  if (!isName(name) || !isCount(size)) return null;
  if (!isText(type, 255) || !isFolder(folder)) return null;
  const parts = decodeParts(raw.parts, size);
  if (!parts) return null;
  return { op: "add", id, name, size, type, folder, at, parts };
}

export function itemFromEntry(entry: AddFileEntry): DriveItem {
  return {
    id: entry.id,
    name: entry.name,
    size: entry.size,
    type: entry.type,
    folderPath: entry.folder,
    modifiedAt: entry.at,
    storedName: entry.name,
    parts: entry.parts,
  };
}

/** The catalog after the given entries, applied in order. */
export class Catalog {
  private readonly byId = new Map<string, DriveItem>();
  private readonly folderSet = new Set<string>();
  /**
   * Log messages this device applied as it wrote them. Reading the log again
   * skips them: not every entry gives the same result applied twice.
   */
  private readonly own = new Set<number>();
  /** Newest log message read, to read only what follows next time. */
  lastMessageId = 0;

  apply(entry: CatalogEntry): void {
    if ("ids" in entry) return this.applyBulk(entry);
    const item = "id" in entry ? this.byId.get(entry.id) : undefined;
    switch (entry.op) {
      case "add":
        // An id is added once. A repeat, say from a retried send, changes nothing.
        if (!item) this.byId.set(entry.id, itemFromEntry(entry));
        return;
      case "rename":
        if (item) this.byId.set(entry.id, { ...item, name: entry.name });
        return;
      case "move":
        if (item) this.byId.set(entry.id, { ...item, folderPath: entry.folder });
        return;
      case "copy": {
        const source = this.byId.get(entry.from);
        if (item || !source) return;
        const { starred: _starred, owner: _owner, ...rest } = source;
        this.byId.set(entry.id, { ...rest, id: entry.id, name: entry.name, folderPath: entry.folder, modifiedAt: entry.at });
        return;
      }
      case "mkdir":
        this.folderSet.add(entry.path);
        return;
      case "rmdir":
        for (const folder of [...this.folderSet]) if (isWithin(folder, entry.path)) this.folderSet.delete(folder);
        return;
      case "mvdir": {
        const { path, to } = entry;
        if (isWithin(to, path)) return;
        for (const [id, file] of this.byId) {
          if (isWithin(file.folderPath, path)) this.byId.set(id, { ...file, folderPath: rebase(file.folderPath, path, to) });
        }
        for (const folder of [...this.folderSet]) {
          if (!isWithin(folder, path)) continue;
          this.folderSet.delete(folder);
          this.folderSet.add(rebase(folder, path, to));
        }
        // Keeps the folder visible even if it was only implied by its files.
        this.folderSet.add(to);
        return;
      }
    }
  }

  private applyBulk({ op, ids, at }: BulkEntry): void {
    for (const id of ids) {
      const item = this.byId.get(id);
      if (!item) continue;
      switch (op) {
        case "trash":
          this.byId.set(id, { ...item, trashed: true, trashedAt: at });
          break;
        case "restore": {
          const { trashed: _trashed, trashedAt: _at, ...rest } = item;
          this.byId.set(id, rest);
          break;
        }
        case "archive":
          this.byId.set(id, { ...item, archived: true });
          break;
        case "unarchive": {
          const { archived: _archived, ...rest } = item;
          this.byId.set(id, rest);
          break;
        }
        case "star":
          this.byId.set(id, { ...item, starred: true });
          break;
        case "unstar": {
          const { starred: _starred, ...rest } = item;
          this.byId.set(id, rest);
          break;
        }
        case "delete":
          this.byId.delete(id);
          break;
      }
    }
  }

  /** Applies an entry this device just wrote as log message `messageId`. */
  applyOwn(messageId: number, entry: CatalogEntry): void {
    this.apply(entry);
    if (messageId > this.lastMessageId) this.own.add(messageId);
  }

  /** Files and folders that exist without log entries, such as demo samples. */
  seed(items: readonly DriveItem[], folders: readonly string[] = []): void {
    for (const item of items) if (!this.byId.has(item.id)) this.byId.set(item.id, item);
    for (const folder of folders) this.folderSet.add(folder);
  }

  /** Folders made explicitly, which keeps empty ones visible. */
  get folders(): string[] {
    return [...this.folderSet];
  }

  /**
   * Whether a folder exists: made explicitly, or implied by a file in it that
   * is neither trashed nor archived, as the drive shows it.
   */
  hasFolder(path: string): boolean {
    if (path === "/" || this.folderSet.has(path)) return true;
    for (const folder of this.folderSet) if (isWithin(folder, path)) return true;
    for (const item of this.byId.values()) {
      if (!item.trashed && !item.archived && isWithin(item.folderPath, path)) return true;
    }
    return false;
  }

  applyLog(log: LogEntry): void {
    if (log.messageId <= this.lastMessageId) return;
    this.lastMessageId = log.messageId;
    if (this.own.delete(log.messageId)) return;
    const entry = decodeEntry(log.text);
    if (entry) this.apply(entry);
  }

  get items(): DriveItem[] {
    return [...this.byId.values()];
  }
}
