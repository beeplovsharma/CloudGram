/**
 * The connected drive: loads the catalog from the storage channel and uploads
 * files into it.
 *
 * An upload sends the file's bytes as one or more document messages, then
 * appends one catalog entry naming them. Until that entry exists the parts are
 * not part of the drive, so a failed or cancelled upload leaves nothing behind
 * but the parts, which are deleted.
 */
import { AuthError } from "../ports/telegramAuth";
import type { ByteSource, LocalFile, StorageChannel } from "../ports/storage";
import { describeError } from "../auth/messages";
import { Catalog, encodeEntry, MAX_ENTRY_LENGTH, type AddFileEntry } from "./catalog";
import type { DriveItem, StoredPart } from "./types";

export type UploadStatus = "queued" | "uploading" | "saving" | "done" | "failed" | "cancelled";

export interface UploadTask {
  id: string;
  name: string;
  size: number;
  folder: string;
  sentBytes: number;
  status: UploadStatus;
  error: string | null;
}

export interface DriveState {
  status: "loading" | "ready" | "error";
  error: string | null;
  items: DriveItem[];
  uploads: UploadTask[];
}

export interface DriveOptions {
  newId?: () => string;
  now?: () => number;
}

const INITIAL: DriveState = { status: "loading", error: null, items: [], uploads: [] };

/** Byte ranges of at most `max` bytes covering `size` bytes. */
export function splitIntoParts(size: number, max: number): { offset: number; length: number }[] {
  const ranges = [];
  for (let offset = 0; offset < size; offset += max) {
    ranges.push({ offset, length: Math.min(max, size - offset) });
  }
  return ranges;
}

/** A window onto part of a source. */
export function sliceSource(source: ByteSource, offset: number, length: number): ByteSource {
  return { size: length, read: (at, count) => source.read(offset + at, Math.min(count, length - at)) };
}

/** "video.mp4" becomes "video.mp4.001" and so on when split, like split archives. */
export function partName(name: string, index: number, count: number): string {
  return count === 1 ? name : `${name}.${String(index + 1).padStart(3, "0")}`;
}

function describeUploadError(error: unknown): string {
  if (error instanceof AuthError && error.code === "network") {
    return "Lost the connection to Telegram.";
  }
  if (error instanceof AuthError && error.code === "wait" && error.waitSeconds) {
    return `Telegram asked to slow down. Retry in ${Math.ceil(error.waitSeconds / 60)} min.`;
  }
  return describeError(error);
}

const isTerminal = (status: UploadStatus) =>
  status === "done" || status === "failed" || status === "cancelled";

export class DriveController {
  private state = INITIAL;
  private listeners = new Set<() => void>();
  private readonly catalog = new Catalog();
  private readonly files = new Map<string, LocalFile>();
  private readonly aborts = new Map<string, AbortController>();
  private loading: Promise<void> | null = null;
  private pumping = false;
  private readonly newId: () => string;
  private readonly now: () => number;

  constructor(
    private readonly storage: StorageChannel,
    options: DriveOptions = {}
  ) {
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.now = options.now ?? Date.now;
  }

  getState = (): DriveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads catalog entries not seen yet. Safe to call again to refresh. */
  load = (): Promise<void> => {
    this.loading ??= this.readLog().finally(() => {
      this.loading = null;
    });
    return this.loading;
  };

  /** Queues files for upload into `folder`. */
  upload = (files: LocalFile[], folder: string): void => {
    const tasks = files.map((file) => {
      const id = this.newId();
      this.files.set(id, file);
      return { id, name: file.name, size: file.size, folder, sentBytes: 0, status: "queued", error: null } as const;
    });
    this.set({ uploads: [...this.state.uploads, ...tasks] });
    void this.pump();
  };

  cancel = (id: string): void => {
    const task = this.task(id);
    if (!task || isTerminal(task.status)) return;
    // The entry is being written; stopping now could leave it half-known.
    if (task.status === "saving") return;
    this.aborts.get(id)?.abort();
    if (task.status === "queued") this.update(id, { status: "cancelled" });
  };

  retry = (id: string): void => {
    const task = this.task(id);
    if (!task || (task.status !== "failed" && task.status !== "cancelled") || !this.files.has(id)) return;
    this.update(id, { status: "queued", sentBytes: 0, error: null });
    void this.pump();
  };

  /** Cancels every upload, for example when the user signs out. */
  cancelAll = (): void => {
    for (const task of this.state.uploads) this.cancel(task.id);
  };


  /** Removes finished uploads from the list. */
  clearFinished = (): void => {
    const kept = this.state.uploads.filter((task) => {
      const done = isTerminal(task.status);
      if (done) this.files.delete(task.id);
      return !done;
    });
    this.set({ uploads: kept });
  };

  private async readLog(): Promise<void> {
    this.set({ error: null, status: this.state.status === "ready" ? "ready" : "loading" });
    try {
      for await (const entry of this.storage.log.readAfter(this.catalog.lastMessageId)) {
        this.catalog.applyLog(entry);
      }
      this.set({ status: "ready", items: this.catalog.items });
    } catch (error) {
      this.set({ status: "error", error: describeError(error) });
    }
  }

  /** Uploads queued files one at a time, in the order they were added. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      // Entries appended while the log is read could be mistaken for ones already seen.
      await this.loading;
      let next: UploadTask | undefined;
      while ((next = this.state.uploads.find((task) => task.status === "queued"))) {
        await this.uploadOne(next);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async uploadOne(task: UploadTask): Promise<void> {
    const file = this.files.get(task.id);
    if (!file) return this.update(task.id, { status: "failed", error: "The file is no longer available." });
    if (file.size === 0) {
      return this.update(task.id, { status: "failed", error: "Telegram can’t store empty files." });
    }

    const abort = new AbortController();
    this.aborts.set(task.id, abort);
    this.update(task.id, { status: "uploading", sentBytes: 0, error: null });
    const ranges = splitIntoParts(file.size, this.storage.files.maxPartBytes);
    const parts: StoredPart[] = [];
    try {
      let done = 0;
      for (const [index, range] of ranges.entries()) {
        abort.signal.throwIfAborted();
        const messageId = await this.storage.files.uploadPart({
          name: partName(file.name, index, ranges.length),
          type: file.type,
          source: sliceSource(file, range.offset, range.length),
          signal: abort.signal,
          onProgress: (sent) => {
            if (!abort.signal.aborted) this.update(task.id, { sentBytes: done + Math.min(sent, range.length) });
          },
        });
        parts.push({ messageId, size: range.length });
        done += range.length;
        this.update(task.id, { sentBytes: done });
      }
      abort.signal.throwIfAborted();

      const entry: AddFileEntry = {
        op: "add",
        id: task.id,
        name: file.name,
        size: file.size,
        type: file.type,
        folder: task.folder,
        at: this.now(),
        parts,
      };
      const text = encodeEntry(entry);
      if (text.length > MAX_ENTRY_LENGTH) throw new UploadError("The file name is too long to store.");
      this.update(task.id, { status: "saving" });
      const messageId = await this.storage.log.append(text);
      this.catalog.applyLog({ messageId, text });
      this.set({ items: this.catalog.items });
      this.files.delete(task.id);
      this.update(task.id, { status: "done" });
    } catch (error) {
      const cancelled = abort.signal.aborted;
      this.update(task.id, {
        status: cancelled ? "cancelled" : "failed",
        error: cancelled ? null : error instanceof UploadError ? error.message : describeUploadError(error),
      });
      if (parts.length) {
        await this.storage.files.deleteMessages(parts.map((p) => p.messageId)).catch(() => {});
      }
    } finally {
      this.aborts.delete(task.id);
    }
  }

  private task(id: string): UploadTask | undefined {
    return this.state.uploads.find((task) => task.id === id);
  }

  private update(id: string, patch: Partial<UploadTask>): void {
    this.set({ uploads: this.state.uploads.map((task) => (task.id === id ? { ...task, ...patch } : task)) });
  }

  private set(patch: Partial<DriveState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}

class UploadError extends Error {}
