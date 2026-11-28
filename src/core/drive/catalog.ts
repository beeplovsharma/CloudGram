/**
 * The file catalog is an append-only log of text messages in the storage
 * channel. Each message records one change; replaying them in message order
 * gives the drive. Entries are never edited, so one change costs one message
 * however large the library is.
 *
 *   cloudgram/1 {"op":"add","id":"…","name":"a.pdf","size":10,…,"parts":[{"msg":7,"size":10}]}
 *
 * Unknown operations are skipped, so older versions can read newer logs.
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

export type CatalogEntry = AddFileEntry;

/** Telegram allows 4096 characters in a message. */
export const MAX_ENTRY_LENGTH = 4096;

export function encodeEntry(entry: CatalogEntry): string {
  const { op, id, name, size, type, folder, at, parts } = entry;
  const wire = { op, id, name, size, type, folder, at, parts: parts.map((p) => ({ msg: p.messageId, size: p.size })) };
  return ENTRY_PREFIX + JSON.stringify(wire);
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isText = (value: unknown, max = 1024): value is string =>
  typeof value === "string" && value.length <= max;
const isFolder = (value: unknown): value is string =>
  isText(value) && (value === "/" || /^(\/[^/]+)+$/.test(value));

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
  if (raw?.op !== "add") return null;
  const { id, name, size, type, folder, at } = raw;
  if (!isText(id, 64) || !id || !isText(name, 255) || !name.trim() || !isCount(size)) return null;
  if (!isText(type, 255) || !isFolder(folder) || !isCount(at)) return null;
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
    parts: entry.parts,
  };
}

/** The catalog after the given entries, applied in order. */
export class Catalog {
  private readonly byId = new Map<string, DriveItem>();
  /** Newest log message applied, to read only what follows next time. */
  lastMessageId = 0;

  apply(entry: CatalogEntry): void {
    // An id is added once. A repeat, say from a retried send, changes nothing.
    if (entry.op === "add" && !this.byId.has(entry.id)) this.byId.set(entry.id, itemFromEntry(entry));
  }

  applyLog(log: LogEntry): void {
    if (log.messageId <= this.lastMessageId) return;
    this.lastMessageId = log.messageId;
    const entry = decodeEntry(log.text);
    if (entry) this.apply(entry);
  }

  get items(): DriveItem[] {
    return [...this.byId.values()];
  }
}
