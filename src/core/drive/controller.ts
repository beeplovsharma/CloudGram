/**
 * The connected drive: loads the catalog from the storage channel and uploads
 * files into it.
 *
 * An upload sends the file's bytes as one or more document messages, then
 * appends one catalog entry naming them. Until that entry exists the parts are
 * not part of the drive.
 *
 * Paused and failed uploads keep the parts they sent, and pick up from there.
 * Cancelling, or clearing a failed upload from the list, deletes them.
 *
 * A download reads the file's parts in order and writes them, one after the
 * other, into a single file, so a file split on upload comes back whole.
 */
import { AuthError } from "../ports/telegramAuth";
import { SaveCancelled, type FileSaver, type FileSink, type FolderTarget } from "../ports/fileSaver";
import { forgetfulResumeStore, type ResumeStore } from "../ports/resumeStore";
import type { ByteSource, ChatTarget, LocalFile, SendPart, StorageChannel, TransferSpeed, TransferStats } from "../ports/storage";
import { describeError } from "../auth/messages";
import { AutoSpeed, type SpeedChoice } from "./autoSpeed";
import {
  Catalog,
  cleanName,
  isWithin,
  encodeEntry,
  MAX_BULK_IDS,
  MAX_ENTRY_LENGTH,
  type BulkOp,
  type CatalogEntry,
} from "./catalog";
import { hasPreview } from "./view";
import {
  CHUNK,
  PLAIN_CHUNK,
  chunkCount,
  createVault,
  decryptChunk,
  encryptedSize,
  encryptingSource,
  fileKey,
  newFileKey,
  rewrapVault,
  seal,
  unlockVault,
  unseal,
  WrongPassword,
  type Sealed,
  type VaultDetails,
} from "./vaultCrypto";
import type { DriveItem, StoredPart, TrashedFolder } from "./types";

export type UploadStatus =
  | "queued"
  | "uploading"
  | "paused"
  | "saving"
  | "done"
  | "failed"
  | "cancelled";

export interface UploadTask {
  id: string;
  name: string;
  size: number;
  folder: string;
  sentBytes: number;
  /** Recent speed while uploading, or null until there is enough to tell. */
  bytesPerSecond: number | null;
  status: UploadStatus;
  error: string | null;
  /** Encrypting into, or decrypting out of, the vault: its name hides when the vault locks. */
  vault?: boolean;
  /** Where the file can be opened again after a restart (LocalFile.origin); never for the vault. */
  origin?: string;
}

export type DownloadStatus = "queued" | "downloading" | "paused" | "done" | "failed" | "cancelled";

export interface DownloadTask {
  id: string;
  /** The drive file being saved. */
  fileId: string;
  name: string;
  size: number;
  receivedBytes: number;
  /** Recent speed, or null until there is enough to tell. */
  bytesPerSecond: number | null;
  status: DownloadStatus;
  error: string | null;
  /** Saving a vault file: its name hides when the vault locks. */
  vault?: boolean;
}

export interface DriveState {
  status: "loading" | "ready" | "error";
  error: string | null;
  items: DriveItem[];
  /** Folders made explicitly, so empty ones show. Others are implied by files. */
  folders: string[];
  /** Folders in the trash, newest first; their files are listed inside them. */
  trashedFolders: TrashedFolder[];
  /** Files the user sent from CloudGram that are still in their chats, newest first. Not in `items`. */
  sent: DriveItem[];
  uploads: UploadTask[];
  downloads: DownloadTask[];
  /** Whether there is a vault, and whether it's open. */
  vault: { status: "none" | "locked" | "unlocked" };
  /** Files others sent from their CloudGram: loading, or why it failed. */
  shared: { status: "idle" | "loading" | "ready" | "error"; error: string | null };
  /** What the transfers are doing, while any upload runs. */
  transfer: TransferStats | null;
  /** The chosen speed setting, and the level in use: Auto picks it. */
  speed: { choice: SpeedChoice; active: TransferSpeed };
}

export interface DriveOptions {
  newId?: () => string;
  now?: () => number;
  /** Files uploaded at the same time. */
  parallelUploads?: number;
  /** Files present without catalog entries, such as demo samples. */
  seed?: DriveItem[];
  seedFolders?: string[];
  /** Where downloads are written. Leave out and downloads are unavailable. */
  saver?: FileSaver;
  /** PBKDF2 rounds for a new vault; fewer only to keep tests quick. */
  vaultRounds?: number;
  /** Where upload progress is kept, so a file picked again after a restart carries on. */
  resume?: ResumeStore;
}

/** What trashing or archiving a folder changed, so it can be undone. */
export interface FolderRemoval {
  op: "trash" | "archive";
  path: string;
  /** The files it trashed or archived. */
  ids: string[];
  /** The folders made with mkdir that it removed. */
  folders: string[];
  /** The folder's id in the trash, when it was trashed. */
  dir?: string;
}

/** A change the user asked for could not be saved. The message is for them. */
export class DriveActionError extends Error {}

/**
 * A few files at once keep the connections busy between one file's last chunk
 * and the next file's first, which matters most for many small files.
 */
export const PARALLEL_UPLOADS = 3;

/** Speed is averaged over this much recent time, so it doesn't jump with every part. */
export const SPEED_WINDOW_MS = 5000;
/** Less than this and a speed would be mostly noise. */
const MIN_SPEED_SPAN_MS = 1000;

/** Bytes per second over a sliding window of progress samples. */
export class SpeedMeter {
  private samples: { at: number; bytes: number }[] = [];

  add(at: number, bytes: number): void {
    this.samples.push({ at, bytes });
    while (this.samples.length > 2 && at - this.samples[1].at >= SPEED_WINDOW_MS) this.samples.shift();
  }

  get bytesPerSecond(): number | null {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last || last.at - first.at < MIN_SPEED_SPAN_MS) return null;
    return ((last.bytes - first.bytes) * 1000) / (last.at - first.at);
  }
}

const INITIAL: DriveState = {
  status: "loading",
  error: null,
  items: [],
  folders: [],
  trashedFolders: [],
  sent: [],
  uploads: [],
  downloads: [],
  shared: { status: "idle", error: null },
  vault: { status: "none" },
  transfer: null,
  speed: { choice: "auto", active: "standard" },
};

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

function describeTransferError(error: unknown): string {
  if (error instanceof AuthError && error.code === "network") {
    return "Lost the connection to Telegram.";
  }
  if (error instanceof AuthError && error.code === "wait" && error.waitSeconds) {
    return `Telegram asked to slow down. Retry in ${Math.ceil(error.waitSeconds / 60)} min.`;
  }
  return describeError(error);
}

/** "/A" and "b" make "/A/b"; the root and "b" make "/b". */
export function joinPath(parent: string, name: string): string {
  return parent === "/" ? `/${name}` : `${parent}/${name}`;
}

export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}

/**
 * The folders in a relative path such as "Trip/Day 1/a.jpg" (the last segment
 * is the file): ["Trip", "Day 1"]. Null when a segment can't be a folder name.
 */
export function relativeFolders(path: string, includesFile = true): string[] | null {
  const segments = path.split("/").map((segment) => segment.trim()).filter(Boolean);
  if (includesFile) segments.pop();
  return segments.every((name) => cleanName(name) !== null && name !== "." && name !== "..") ? segments : null;
}

/** A file picked along with its place in a picked or dropped folder. */
export interface TreeFile {
  file: LocalFile;
  /** Relative to the upload target, file name last: "Trip/Day 1/a.jpg". */
  path: string;
}

/** A usable folder name: trimmed, not empty, no slashes, not "." or "..". */
function folderNameOrThrow(input: string): string {
  const name = cleanName(input);
  if (!name) throw new DriveActionError("Enter a name of up to 255 characters.");
  if (name.includes("/")) throw new DriveActionError("Folder names can’t contain “/”.");
  if (name === "." || name === "..") throw new DriveActionError("Choose another name.");
  return name;
}

/** "report.pdf" becomes "report (copy).pdf". */
export function copyName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (copy)${name.slice(dot)}` : `${name} (copy)`;
}

const isTerminal = (status: UploadStatus) =>
  status === "done" || status === "failed" || status === "cancelled";

const sizeOf = (parts: readonly StoredPart[]) => parts.reduce((sum, part) => sum + part.size, 0);
/** Every message a file uses: its parts and its seek strip. */
const messagesOf = (item: { parts?: StoredPart[]; strip?: StoredPart }): number[] =>
  [...(item.parts ?? []), ...(item.strip ? [item.strip] : [])].map((part) => part.messageId);

export class DriveController {
  private state = INITIAL;
  private listeners = new Set<() => void>();
  private readonly catalog = new Catalog();
  private readonly files = new Map<string, LocalFile>();
  /** What an upload does beyond storing the file: encrypt it into the vault, or replace another. */
  private readonly plans = new Map<string, UploadPlan>();
  /** The vault key while unlocked; forgotten on locking. */
  private vaultKey: CryptoKey | null = null;
  /** Unlocked vault files' keys and details, by id. */
  private readonly vaultFiles = new Map<string, { key: CryptoKey; details: VaultDetails; sealed: Sealed }>();
  private vaultItems: DriveItem[] = [];
  private readonly aborts = new Map<string, AbortController>();
  private readonly downloadAborts = new Map<string, AbortController>();
  /**
   * Unfinished downloads: the file being written and how far it got. A paused
   * one keeps its file open and carries on from there.
   */
  private readonly downloadJobs = new Map<string, DownloadJob>();
  /** Previews by the message holding a file's first part; stored files never change. */
  private readonly thumbnails = new Map<number, Promise<Uint8Array | null>>();
  /** Seek strips by their message, kept like previews. */
  private readonly strips = new Map<number, Promise<Uint8Array | null>>();
  /** Seek strips being made for unfinished uploads, so a pause doesn't start one again. */
  private readonly making = new Map<string, Promise<Uint8Array | null>>();
  /** Parts already stored for unfinished uploads, kept to resume from. */
  private readonly stored = new Map<string, StoredPart[]>();
  /**
   * Each upload's key in the resume store, from what the file holds, so the
   * same file picked again after a restart finds its progress. "" for one
   * that isn't kept: vault files, and a file already uploading in another task.
   */
  private readonly resumeKeys = new Map<string, string>();
  private readonly progressStore: ResumeStore;
  private loading: Promise<void> | null = null;
  private running = 0;
  private auto = new AutoSpeed();
  /** Bytes sent by all uploads in this session, for Auto's measurements. */
  private bytesSent = 0;
  private readonly parallel: number;
  private readonly newId: () => string;
  private readonly now: () => number;
  private readonly saver: FileSaver | null;
  private readonly vaultRounds: number | undefined;

  constructor(
    private readonly storage: StorageChannel,
    options: DriveOptions = {}
  ) {
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.now = options.now ?? Date.now;
    this.progressStore = options.resume ?? forgetfulResumeStore;
    this.parallel = Math.max(1, options.parallelUploads ?? PARALLEL_UPLOADS);
    this.saver = options.saver ?? null;
    this.vaultRounds = options.vaultRounds;
    if (options.seed || options.seedFolders) {
      this.catalog.seed(options.seed ?? [], options.seedFolders);
      this.state = { ...this.state, items: this.catalog.items, folders: this.catalog.folders };
    }
  }

  getState = (): DriveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads catalog entries not seen yet, and files shared with the user. Safe to call again to refresh. */
  load = (): Promise<void> => {
    void this.loadShared();
    this.loading ??= this.readLog().finally(() => {
      this.loading = null;
    });
    return this.loading;
  };

  /** Queues files for upload into `folder`. */
  upload = (files: LocalFile[], folder: string): void => {
    for (const file of files) this.enqueue(file, folder);
    void this.pump();
  };

  /**
   * Uploads a folder picked or dropped from the device into `folder`, keeping
   * its folders: each is made first, so the tree shows at once, empty folders
   * included (`emptyFolders`, relative like the files' paths). A folder that
   * already exists is added to. Rejects with a DriveActionError.
   */
  uploadTree = async (files: TreeFile[], folder: string, emptyFolders: string[] = []): Promise<void> => {
    await this.loading;
    const wanted: string[] = [];
    const place = (segments: string[]) => {
      let path = folder;
      for (const name of segments) {
        path = joinPath(path, name);
        if (!wanted.includes(path)) wanted.push(path);
      }
      return path;
    };
    const targets = files.map(({ file, path }) => {
      const segments = relativeFolders(path);
      if (!segments) throw new DriveActionError(`“${path}” has a folder name that can’t be used.`);
      return { file, target: place(segments) };
    });
    for (const path of emptyFolders) {
      const segments = relativeFolders(path, false);
      if (segments) place(segments);
    }
    const missing = wanted.filter((path) => !this.catalog.hasFolder(path));
    await this.record(missing.map((path): CatalogEntry => ({ op: "mkdir", path, at: this.now() })));
    for (const { file, target } of targets) this.enqueue(file, target);
    void this.pump();
  };

  /** Adds one upload to the queue; `plan` says if it goes to the vault or replaces another file. */
  private enqueue(file: LocalFile, folder: string, plan?: UploadPlan, id = this.newId()): void {
    this.files.set(id, file);
    if (plan) this.plans.set(id, plan);
    const size = plan?.vault ? encryptedSize(file.size) : file.size;
    const vault = Boolean(plan?.vault) || Boolean(plan?.replaces && this.vaultFiles.has(plan.replaces.id));
    const task: UploadTask = {
      id,
      name: file.name,
      size,
      folder,
      sentBytes: 0,
      bytesPerSecond: null,
      status: "queued",
      error: null,
      ...(vault && { vault }),
      ...(!vault && file.origin && { origin: file.origin }),
    };
    this.set({ uploads: [...this.state.uploads, task] });
  }

  /** Stops an upload, keeping what was sent. The next queued file starts meanwhile. */
  pause = (id: string): void => {
    const status = this.task(id)?.status;
    if (status !== "queued" && status !== "uploading") return;
    this.update(id, { status: "paused", bytesPerSecond: null });
    this.aborts.get(id)?.abort();
  };

  /** Continues a paused upload from where it stopped, after any upload ahead of it. */
  resume = (id: string): void => {
    if (this.task(id)?.status !== "paused") return;
    this.update(id, { status: "queued" });
    void this.pump();
  };

  /** Pauses every upload and download. */
  pauseAll = (): void => {
    for (const task of this.state.uploads) this.pause(task.id);
    for (const task of this.state.downloads) this.pauseDownload(task.id);
  };

  resumeAll = (): void => {
    for (const task of this.state.uploads) this.resume(task.id);
    for (const task of this.state.downloads) this.resumeDownload(task.id);
  };

  /** Stops an upload and deletes what it sent. */
  cancel = (id: string): void => {
    const status = this.task(id)?.status;
    // While saving, the entry is being written; stopping could leave it half-known.
    if (!status || status === "saving" || status === "done" || status === "cancelled") return;
    this.update(id, { status: "cancelled", bytesPerSecond: null, error: null });
    const running = this.aborts.get(id);
    // A running upload deletes its parts once it has stopped.
    if (running) running.abort();
    else void this.discardParts(id);
  };

  /** Tries again: a failed upload resumes, a cancelled one starts over. */
  retry = (id: string): void => {
    const task = this.task(id);
    if (!task || (task.status !== "failed" && task.status !== "cancelled") || !this.files.has(id)) return;
    this.update(id, { status: "queued", sentBytes: sizeOf(this.stored.get(id) ?? []), error: null });
    void this.pump();
  };

  /**
   * A file's preview as JPEG bytes, or null when it has none. Fetched once per
   * file and kept; a failed fetch is tried again next time.
   */
  thumbnail = (item: DriveItem): Promise<Uint8Array | null> => {
    const first = item.parts?.[0];
    const fetch = this.storage.files.thumbnail?.bind(this.storage.files);
    // Vault files have none: Telegram holds only their ciphertext.
    if (!first || !fetch || !hasPreview(item) || item.vault) return Promise.resolve(null);
    let preview = this.thumbnails.get(first.messageId);
    if (!preview) {
      preview = fetch(first.messageId).catch(() => {
        this.thumbnails.delete(first.messageId);
        return null;
      });
      this.thumbnails.set(first.messageId, preview);
    }
    return preview;
  };

  /** A video's seek strip as JPEG bytes, or null when it has none. Fetched once per file, like previews. */
  seekStrip = (item: DriveItem): Promise<Uint8Array | null> => {
    const strip = item.strip;
    if (!strip) return Promise.resolve(null);
    let bytes = this.strips.get(strip.messageId);
    if (!bytes) {
      bytes = (async () => {
        const out = new Uint8Array(strip.size);
        let at = 0;
        // More bytes than the catalog says throw here.
        for await (const chunk of this.storage.files.downloadPart(strip.messageId)) {
          out.set(chunk, at);
          at += chunk.length;
        }
        if (at !== strip.size) throw new Error("The seek strip ended early.");
        return out;
      })().catch(() => {
        this.strips.delete(strip.messageId);
        return null;
      });
      this.strips.set(strip.messageId, bytes);
    }
    return bytes;
  };

  /**
   * Reads bytes `start` up to `end` (exclusive) of a stored file, across its
   * parts, for streaming. Only what is asked for is fetched.
   */
  readRange = (item: DriveItem, start: number, end: number, signal?: AbortSignal): AsyncIterable<Uint8Array> => {
    if (item.vault) return this.readVaultRange(item, start, end, signal);
    return this.readStored(item.parts ?? [], start, end, signal);
  };

  /** Stored bytes `start` up to `end` across `parts`, as they are in Telegram. */
  private readStored(parts: readonly StoredPart[], start: number, end: number, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    const storage = this.storage;
    return {
      async *[Symbol.asyncIterator]() {
        let partStart = 0;
        for (const part of parts) {
          const partEnd = partStart + part.size;
          const from = Math.max(start, partStart);
          const to = Math.min(end, partEnd);
          if (from < to) {
            yield* storage.files.downloadPart(part.messageId, signal, { offset: from - partStart, length: to - from });
          }
          partStart = partEnd;
          if (partStart >= end) return;
        }
      },
    };
  }

  /**
   * Plain bytes of a vault file: reads the whole encrypted chunks around the
   * range in one go, and decrypts each as it completes.
   */
  private readVaultRange(item: DriveItem, start: number, end: number, signal?: AbortSignal): AsyncIterable<Uint8Array> {
    const unlocked = this.vaultFiles.get(item.id);
    if (!unlocked) throw new DriveActionError("The vault is locked.");
    const { key } = unlocked;
    const total = encryptedSize(item.size);
    const count = chunkCount(item.size);
    const first = Math.floor(start / PLAIN_CHUNK);
    const last = Math.floor((Math.max(end, start + 1) - 1) / PLAIN_CHUNK);
    const encrypted = this.readStored(item.parts ?? [], first * CHUNK, Math.min(total, (last + 1) * CHUNK), signal);
    return {
      async *[Symbol.asyncIterator]() {
        if (end <= start) return;
        let index = first;
        let buffer = new Uint8Array(0);
        const chunkLength = (i: number) => Math.min(CHUNK, total - i * CHUNK);
        const emit = async (sealed: Uint8Array) => {
          const plain = await decryptChunk(key, index, sealed, index === count - 1);
          const plainStart = index * PLAIN_CHUNK;
          index++;
          return plain.subarray(Math.max(0, start - plainStart), Math.min(plain.length, end - plainStart));
        };
        for await (const piece of encrypted) {
          const joined = new Uint8Array(buffer.length + piece.length);
          joined.set(buffer);
          joined.set(piece, buffer.length);
          buffer = joined;
          while (index <= last && buffer.length >= chunkLength(index)) {
            const length = chunkLength(index);
            const out = await emit(buffer.subarray(0, length));
            buffer = buffer.slice(length);
            if (out.length) yield out;
          }
        }
        if (index <= last) throw new DownloadError("Telegram returned an incomplete file. Try again.");
      },
    };
  }

  /** Whether files can be sent to Telegram chats from here. */
  get canShare(): boolean {
    return Boolean(this.storage.chats);
  }

  /** Saved Messages and recent chats, to send files to. */
  recentChats = (): Promise<ChatTarget[]> => this.chats().recent();

  searchChats = (query: string): Promise<ChatTarget[]> => this.chats().search(query.trim());

  /**
   * Sends files to a Telegram chat, as they are stored: instant whatever the
   * size. If the recipient uses CloudGram, the files appear under Shared
   * there. Rejects with a DriveActionError.
   */
  sendToChat = async (ids: string[], to: ChatTarget): Promise<void> => {
    const parts: SendPart[] = [];
    for (const item of ids.map((id) => this.item(id))) {
      if (!item.parts?.length) throw new DriveActionError(`“${item.name}” is a sample file with no contents.`);
      // A file received in a folder goes on in it, so the next person sees the folder too.
      parts.push(...this.partsToSend(item, item.sharedFolder));
    }
    await this.send(to, parts);
  };

  /**
   * Sends a folder to a Telegram chat: every file in it and in its folders,
   * each labelled with where it sits, so the recipient's CloudGram can put the
   * folder back together. Archived and trashed files stay behind, as they're
   * hidden in the folder. Rejects with a DriveActionError.
   */
  sendFolderToChat = async (path: string, to: ChatTarget): Promise<void> => {
    const base = parentOf(path);
    const files = this.state.items
      .filter((item) => !item.shared && !item.vault && !item.trashed && !item.archived && item.parts?.length)
      .filter((item) => isWithin(item.folderPath, path))
      // Folder by folder, so the recipient sees them in order.
      .sort((a, b) => a.folderPath.localeCompare(b.folderPath) || a.name.localeCompare(b.name));
    if (files.length === 0) throw new DriveActionError("There are no files in this folder to send.");
    const parts = files.flatMap((item) => this.partsToSend(item, item.folderPath.slice(base === "/" ? 1 : base.length + 1)));
    await this.send(to, parts);
  };

  private partsToSend(item: DriveItem, folder?: string): SendPart[] {
    const stored = item.parts ?? [];
    const renamed = item.shared || (item.storedName !== undefined && item.storedName !== item.name);
    return stored.map((part, index) => ({
      messageId: part.messageId,
      name: item.name,
      renamed,
      index,
      count: stored.length,
      ...(folder && { folder }),
    }));
  }

  private async send(to: ChatTarget, parts: SendPart[]): Promise<void> {
    try {
      await this.chats().send(to, parts);
    } catch (error) {
      throw new DriveActionError(describeTransferError(error));
    }
    // So it shows under Shared by me.
    void this.loadShared();
  }

  private chats() {
    if (!this.storage.chats) throw new DriveActionError("Sending to chats isn’t available here.");
    return this.storage.chats;
  }

  /** Whether `item` can be saved here, or why not: for disabling the menu option. */
  canDownload = (item: DriveItem): string | null => {
    if (!this.saver) return "Downloads aren’t available here.";
    if (!item.parts?.length) return "This sample file has no contents.";
    const max = this.saver.maxBytes;
    if (max !== null && item.size > max) return "Too large for this browser. Use Chrome or Edge to download it.";
    return null;
  };

  /**
   * Saves a file to the device. Call it straight from the user's click: the
   * browser may first ask where to save. Rejects with a DriveActionError when
   * the file can't be downloaded at all; failures later show on the task.
   */
  download = (fileId: string): void => {
    const item = this.item(fileId);
    const reason = this.canDownload(item);
    if (reason) throw new DriveActionError(reason);
    const task = this.newDownloadTask(item, "downloading");
    this.set({ downloads: [...this.state.downloads, task] });
    this.downloadJobs.set(task.id, { item, sink: null, received: 0 });
    void this.downloadOne(task.id);
  };

  /**
   * Saves several files. Where the platform can, it asks once for a folder and
   * saves them all into it, one after another. Call it straight from the
   * user's click. Rejects with a DriveActionError if none can be downloaded.
   */
  downloadMany = async (fileIds: string[]): Promise<void> => {
    const items = fileIds.map((id) => this.item(id));
    const ready = items.filter((item) => this.canDownload(item) === null);
    if (ready.length === 0) throw new DriveActionError(this.canDownload(items[0]) ?? "Nothing to download.");
    if (ready.length === 1) return this.download(ready[0].id);
    let folder: FolderTarget | null = null;
    if (this.saver?.chooseFolder) {
      try {
        folder = await this.saver.chooseFolder();
      } catch (error) {
        if (error instanceof SaveCancelled) return;
        throw new DriveActionError(describeTransferError(error));
      }
    }
    const names = new UniqueNames();
    const queued = ready.map((item) => ({ item, name: names.take(item.name), task: this.newDownloadTask(item, "queued") }));
    this.set({ downloads: [...this.state.downloads, ...queued.map((q) => q.task)] });
    const target = folder;
    for (const { item, name, task } of queued) {
      this.downloadJobs.set(task.id, {
        item,
        sink: null,
        received: 0,
        create: target ? () => target.create(name, item.size, item.type ?? "") : undefined,
      });
    }
    for (const { task } of queued) {
      // Cancelled or paused while it waited; a paused one runs when resumed.
      if (this.downloadTask(task.id)?.status !== "queued") continue;
      this.updateDownload(task.id, { status: "downloading" });
      await this.downloadOne(task.id);
    }
  };

  private newDownloadTask(item: DriveItem, status: DownloadStatus): DownloadTask {
    return {
      id: this.newId(),
      fileId: item.id,
      name: item.name,
      size: item.size,
      receivedBytes: 0,
      bytesPerSecond: null,
      status,
      error: null,
      ...(item.vault && { vault: true }),
    };
  }

  /** Stops a download, keeping what was written; resuming carries on from there. */
  pauseDownload = (id: string): void => {
    const status = this.downloadTask(id)?.status;
    if (status !== "downloading" && status !== "queued") return;
    this.updateDownload(id, { status: "paused", bytesPerSecond: null });
    this.downloadAborts.get(id)?.abort();
  };

  /** Carries on with a paused download from the byte it stopped at. */
  resumeDownload = (id: string): void => {
    if (this.downloadTask(id)?.status !== "paused" || !this.downloadJobs.has(id)) return;
    // Still stopping: it picks up the new status once it has.
    if (this.downloadAborts.has(id)) {
      this.updateDownload(id, { status: "downloading" });
      return;
    }
    this.updateDownload(id, { status: "downloading", error: null });
    void this.downloadOne(id);
  };

  /** Stops a download, running, queued or paused, and discards what was written. */
  cancelDownload = (id: string): void => {
    const status = this.downloadTask(id)?.status;
    if (status !== "downloading" && status !== "queued" && status !== "paused") return;
    this.updateDownload(id, { status: "cancelled", bytesPerSecond: null });
    const running = this.downloadAborts.get(id);
    // A running one discards its file once it has stopped.
    if (running) running.abort();
    else void this.discardDownload(id);
  };

  private async discardDownload(id: string): Promise<void> {
    const job = this.downloadJobs.get(id);
    this.downloadJobs.delete(id);
    await job?.sink?.abort();
  }

  /** Starts a failed or cancelled download again, from the start. Call it from a click. */
  retryDownload = (id: string): void => {
    const task = this.downloadTask(id);
    if (!task || (task.status !== "failed" && task.status !== "cancelled")) return;
    const item = this.state.items.find((candidate) => candidate.id === task.fileId);
    if (!item) return this.updateDownload(id, { status: "failed", error: "That file is no longer in the drive." });
    this.updateDownload(id, { status: "downloading", name: item.name, receivedBytes: 0, bytesPerSecond: null, error: null });
    this.downloadJobs.set(id, { item, sink: null, received: 0 });
    void this.downloadOne(id);
  };

  /**
   * Writes a download's file, from where it last stopped. The file is created
   * on the first run: from the job's `create`, or else the saver's own.
   */
  private async downloadOne(id: string): Promise<void> {
    const job = this.downloadJobs.get(id);
    if (!job) return;
    const { item } = job;
    const abort = new AbortController();
    this.downloadAborts.set(id, abort);
    try {
      // First, while the click that started it still counts.
      job.sink ??= await (job.create ? job.create() : this.saver!.create(item.name, item.size, item.type ?? ""));
      // Measured afresh each run: time spent paused says nothing about speed.
      const meter = new SpeedMeter();
      meter.add(this.now(), job.received);
      this.updateDownload(id, { receivedBytes: job.received, bytesPerSecond: null });
      for await (const chunk of this.readRange(item, job.received, item.size, abort.signal)) {
        abort.signal.throwIfAborted();
        await job.sink.write(chunk);
        job.received += chunk.length;
        meter.add(this.now(), job.received);
        this.updateDownload(id, { receivedBytes: job.received, bytesPerSecond: meter.bytesPerSecond });
      }
      abort.signal.throwIfAborted();
      if (job.received !== item.size) throw new DownloadError("Telegram returned an incomplete file. Try again.");
      await job.sink.close();
      this.downloadJobs.delete(id);
      this.updateDownload(id, { status: "done", bytesPerSecond: null });
    } catch (error) {
      const status = this.downloadTask(id)?.status;
      if (status === "paused") {
        // Keeps the file open, and how far it got, for resuming.
      } else if (status === "downloading" && abort.signal.aborted) {
        // Resumed before it had finished stopping: carry on.
        this.downloadAborts.delete(id);
        return this.downloadOne(id);
      } else {
        await this.discardDownload(id);
        if (error instanceof SaveCancelled) {
          // The user closed the save dialog: nothing to show.
          this.set({ downloads: this.state.downloads.filter((task) => task.id !== id) });
        } else if (status !== "cancelled") {
          this.updateDownload(id, {
            status: "failed",
            bytesPerSecond: null,
            error: error instanceof DownloadError ? error.message : describeTransferError(error),
          });
        }
      }
    } finally {
      if (this.downloadAborts.get(id) === abort) this.downloadAborts.delete(id);
    }
  }

  private downloadTask(id: string): DownloadTask | undefined {
    return this.state.downloads.find((task) => task.id === id);
  }

  private updateDownload(id: string, patch: Partial<DownloadTask>): void {
    this.set({ downloads: this.state.downloads.map((task) => (task.id === id ? { ...task, ...patch } : task)) });
  }

  /** Gives a file a new name. Rejects with a DriveActionError. */
  rename = async (id: string, input: string): Promise<void> => {
    const item = this.item(id);
    const name = cleanName(input);
    if (!name) throw new DriveActionError("Enter a name of up to 255 characters.");
    if (name === item.name) return;
    if (item.vault) {
      // The new name is sealed like the old one; Telegram never sees it.
      const unlocked = this.vaultFiles.get(id);
      if (!unlocked || !this.vaultKey) throw new DriveActionError("The vault is locked.");
      await this.record([{ op: "vset", id, sealed: await seal(this.vaultKey, { ...unlocked.details, name }), at: this.now() }]);
      await this.refreshVault();
      return;
    }
    await this.record([{ op: "rename", id, name, at: this.now() }]);
  };

  /** Moves files into `folder`. Rejects with a DriveActionError. */
  move = async (ids: string[], folder: string): Promise<void> => {
    const entries: CatalogEntry[] = ids
      .filter((id) => this.item(id).folderPath !== folder)
      .map((id) => ({ op: "move", id, folder, at: this.now() }));
    await this.record(entries);
  };

  /**
   * Copies files into `folder`. The copies share the stored messages, so this
   * is instant whatever the size. Rejects with a DriveActionError.
   */
  copy = async (ids: string[], folder: string): Promise<void> => {
    const entries: CatalogEntry[] = ids.map((from) => {
      const source = this.item(from);
      // A copy beside the original needs another name; a too-long one keeps the original's.
      const name = source.folderPath === folder ? (cleanName(copyName(source.name)) ?? source.name) : source.name;
      return { op: "copy", id: this.newId(), from, name, folder, at: this.now() };
    });
    await this.record(entries);
  };

  /** Moves files to the trash, where they can be restored. Rejects with a DriveActionError. */
  trash = (ids: string[]): Promise<void> => this.bulk("trash", ids, (item) => !item.trashed);

  /** Brings files back from the trash, to the folders they were in. */
  restore = (ids: string[]): Promise<void> => this.bulk("restore", ids, (item) => Boolean(item.trashed));

  /** Keeps files out of My Drive, Recent and search, without deleting them. */
  archive = (ids: string[]): Promise<void> => this.bulk("archive", ids, (item) => !item.archived);

  unarchive = (ids: string[]): Promise<void> => this.bulk("unarchive", ids, (item) => Boolean(item.archived));

  /** Marks files to find again under Starred. Rejects with a DriveActionError. */
  star = (ids: string[]): Promise<void> => this.bulk("star", ids, (item) => !item.starred);

  unstar = (ids: string[]): Promise<void> => this.bulk("unstar", ids, (item) => Boolean(item.starred));

  /**
   * Removes files for good. Their messages are deleted too, except those a
   * copy still uses. Rejects with a DriveActionError.
   */
  deleteForever = async (ids: string[]): Promise<void> => {
    const gone = ids.map((id) => this.item(id));
    // The entry goes first: a file whose messages vanished but which still
    // listed would be broken, while unlisted messages only waste space.
    await this.bulk("delete", ids, () => true);
    await this.deleteOrphans(gone);
  };

  /** Deletes the messages of removed files, except those a copy still uses. */
  private async deleteOrphans(gone: DriveItem[]): Promise<void> {
    const inUse = new Set(this.catalog.items.flatMap(messagesOf));
    const orphans = [...new Set(gone.flatMap(messagesOf))].filter((m) => !inUse.has(m));
    if (orphans.length) await this.storage.files.deleteMessages(orphans).catch(() => {});
  }

  /** Deletes everything in the trash for good, folders included. */
  emptyTrash = async (): Promise<void> => {
    const dirs = this.catalog.trashedFolders.map((dir) => dir.id);
    await this.deleteForever(this.state.items.filter((item) => item.trashed && !item.vault).map((item) => item.id));
    // Their files are gone already; this takes the folders themselves out.
    await this.record(dirs.map((dir): CatalogEntry => ({ op: "delete", ids: [], dir, at: this.now() })));
  };

  /** Brings a trashed folder back where it was, with its files and folders. */
  restoreFolder = async (dir: string): Promise<void> => {
    await this.record(this.dirEntries("restore", dir, this.filesInTrashedFolder(dir)));
  };

  /** Removes a trashed folder and its files for good. Rejects with a DriveActionError. */
  deleteFolderForever = async (dir: string): Promise<void> => {
    const ids = this.filesInTrashedFolder(dir);
    const gone = ids.map((id) => this.item(id));
    await this.record(this.dirEntries("delete", dir, ids));
    await this.deleteOrphans(gone);
  };

  /** Files still in the trash because their folder was trashed. */
  private filesInTrashedFolder(dir: string): string[] {
    return this.state.items.filter((item) => item.trashed && item.trashedDir === dir).map((item) => item.id);
  }

  /** `op` for a trashed folder's files, tagged with it; one entry with no ids when it has none. */
  private dirEntries(op: BulkOp, dir: string, ids: string[]): CatalogEntry[] {
    const entries = this.bulkEntries(op, ids, dir);
    return entries.length ? entries : [{ op, ids: [], dir, at: this.now() }];
  }

  /**
   * Moves a folder to the trash: every file in it, at any depth, and the
   * folder itself. Restoring the files brings their folders back. Resolves to
   * what undoFolder needs to put it all back.
   */
  trashFolder = (path: string): Promise<FolderRemoval> =>
    this.removeFolder(path, "trash", (item) => !item.trashed);

  /** Archives every file in a folder, at any depth, and removes the folder from My Drive. */
  archiveFolder = (path: string): Promise<FolderRemoval> =>
    this.removeFolder(path, "archive", (item) => !item.trashed && !item.archived);

  /** Puts back a folder that was trashed or archived. */
  undoFolder = async ({ op, ids, folders, dir }: FolderRemoval): Promise<void> => {
    const present = ids.filter((id) => this.state.items.some((item) => item.id === id));
    // A trashed folder comes back whole, its folders made again with it.
    if (dir) return this.record(this.dirEntries("restore", dir, present));
    await this.record([
      ...this.bulkEntries(op === "trash" ? "restore" : "unarchive", present),
      ...folders.map((path): CatalogEntry => ({ op: "mkdir", path, at: this.now() })),
    ]);
  };

  private async removeFolder(path: string, op: "trash" | "archive", applies: (item: DriveItem) => boolean): Promise<FolderRemoval> {
    if (path === "/") throw new DriveActionError("My Drive itself can’t be removed.");
    const ids = this.state.items.filter((item) => isWithin(item.folderPath, path) && applies(item)).map((item) => item.id);
    const folders = this.catalog.folders.filter((folder) => isWithin(folder, path));
    const dir = op === "trash" ? this.newId() : undefined;
    await this.record([...this.bulkEntries(op, ids, dir), { op: "rmdir", path, at: this.now(), ...(dir && { trash: dir }) }]);
    return { op, path, ids, folders, ...(dir && { dir }) };
  }

  /** Records `op` for the files it would change, a batch of ids per entry. */
  private async bulk(op: BulkOp, ids: string[], applies: (item: DriveItem) => boolean): Promise<void> {
    await this.record(this.bulkEntries(op, ids.filter((id) => applies(this.item(id)))));
  }

  private bulkEntries(op: BulkOp, ids: string[], dir?: string): CatalogEntry[] {
    const entries: CatalogEntry[] = [];
    for (let i = 0; i < ids.length; i += MAX_BULK_IDS) {
      entries.push({ op, ids: ids.slice(i, i + MAX_BULK_IDS), at: this.now(), ...(dir && { dir }) });
    }
    return entries;
  }

  /** Makes an empty folder in `parent`. Resolves to its path. */
  createFolder = async (parent: string, input: string): Promise<string> => {
    const path = joinPath(parent, folderNameOrThrow(input));
    if (this.catalog.hasFolder(path)) throw new DriveActionError("A folder with that name is already here.");
    await this.record([{ op: "mkdir", path, at: this.now() }]);
    return path;
  };

  /** Renames a folder, keeping everything in it. Resolves to the new path. */
  renameFolder = async (path: string, input: string): Promise<string> => {
    const name = folderNameOrThrow(input);
    const to = joinPath(parentOf(path), name);
    if (to === path) return path;
    // Only the case changes: the same folder, so no clash.
    if (to.toLowerCase() !== path.toLowerCase() && this.catalog.hasFolder(to)) {
      throw new DriveActionError("A folder with that name is already here.");
    }
    await this.record([{ op: "mvdir", path, to, at: this.now() }]);
    return to;
  };

  /** Moves a folder, and everything in it, into `parent`. Resolves to the new path. */
  moveFolder = async (path: string, parent: string): Promise<string> => {
    const to = joinPath(parent, path.slice(path.lastIndexOf("/") + 1));
    if (to === path) return path;
    if (isWithin(parent, path)) throw new DriveActionError("A folder can’t go inside itself.");
    if (this.catalog.hasFolder(to)) throw new DriveActionError("A folder with that name is already there.");
    await this.record([{ op: "mvdir", path, to, at: this.now() }]);
    return to;
  };

  private item(id: string): DriveItem {
    const item = this.state.items.find((candidate) => candidate.id === id) ?? this.state.sent.find((candidate) => candidate.id === id);
    if (!item) throw new DriveActionError("That file is no longer in the drive.");
    return item;
  }

  /** Appends entries in order and applies each once it is stored. */
  private async record(entries: CatalogEntry[]): Promise<void> {
    // Entries appended while the log is read could be mistaken for ones already seen.
    await this.loading;
    for (const entry of entries) {
      const text = encodeEntry(entry);
      if (text.length > MAX_ENTRY_LENGTH) throw new DriveActionError("That name is too long to store.");
      let messageId: number;
      try {
        messageId = await this.storage.log.append(text);
      } catch (error) {
        throw new DriveActionError(describeTransferError(error));
      }
      this.catalog.applyOwn(messageId, entry);
      this.publishCatalog();
    }
  }

  private publishCatalog(): void {
    // Vault files deleted meanwhile, here or elsewhere, drop out at once.
    const present = new Set(this.catalog.vaultRecords.map((record) => record.id));
    this.vaultItems = this.vaultItems.filter((item) => present.has(item.id));
    const status = !this.catalog.vault ? "none" : this.vaultKey ? "unlocked" : "locked";
    // A file whose folder isn't in the trash (its rmdir never got written) shows on its own.
    const dirs = new Set(this.catalog.trashedFolders.map((dir) => dir.id));
    const items = this.catalog.items.map((item): DriveItem => {
      if (!item.trashedDir || dirs.has(item.trashedDir)) return item;
      const { trashedDir: _dir, ...rest } = item;
      return rest;
    });
    const trashedFolders = this.catalog.trashedFolders
      .map(({ id, path, at }): TrashedFolder => {
        const inside = items.filter((item) => item.trashed && item.trashedDir === id);
        const size = inside.reduce((sum, item) => sum + item.size, 0);
        return { id, path, name: path.slice(path.lastIndexOf("/") + 1), trashedAt: at, fileCount: inside.length, size };
      })
      .sort((a, b) => b.trashedAt - a.trashedAt);
    this.set({
      items: [...items, ...this.sharedItems, ...this.vaultItems],
      folders: this.catalog.folders,
      trashedFolders,
      vault: { status },
    });
  }

  /** Makes a new vault with this password. Rejects with a DriveActionError. */
  setUpVault = async (password: string): Promise<void> => {
    await this.loading;
    if (this.catalog.vault) throw new DriveActionError("There’s already a vault.");
    if (password.length < VAULT_PASSWORD_MIN) throw new DriveActionError(`Use at least ${VAULT_PASSWORD_MIN} characters.`);
    const { setup, key } = await createVault(password, this.vaultRounds);
    await this.record([{ op: "vault", ...setup, at: this.now() }]);
    this.vaultKey = key;
    await this.refreshVault();
  };

  /** Opens the vault. Rejects with a DriveActionError when the password is wrong. */
  unlockVault = async (password: string): Promise<void> => {
    await this.loading;
    const setup = this.catalog.vault;
    if (!setup) throw new DriveActionError("There’s no vault yet.");
    try {
      this.vaultKey = await unlockVault(password, setup);
    } catch (error) {
      throw new DriveActionError(error instanceof WrongPassword ? error.message : describeError(error));
    }
    await this.refreshVault();
  };

  /**
   * Closes the vault, forgetting its keys. Transfers already under way keep
   * the keys they started with and finish.
   */
  lockVault = (): void => {
    this.vaultKey = null;
    this.vaultFiles.clear();
    this.vaultItems = [];
    // Vault file names leave the screen too: finished transfers go, running ones go nameless.
    const hide = <T extends { vault?: boolean; name: string; status: string }>(tasks: T[], over: string[]) =>
      tasks
        .filter((task) => !task.vault || !over.includes(task.status))
        .map((task) => (task.vault ? { ...task, name: VAULT_FILE_LABEL } : task));
    this.set({
      uploads: hide(this.state.uploads, ["done", "failed", "cancelled"]),
      downloads: hide(this.state.downloads, ["done", "failed", "cancelled"]),
    });
    this.publishCatalog();
  };

  /** Re-wraps the vault key: no file is encrypted again. Rejects with a DriveActionError. */
  changeVaultPassword = async (oldPassword: string, newPassword: string): Promise<void> => {
    const setup = this.catalog.vault;
    if (!setup) throw new DriveActionError("There’s no vault yet.");
    if (newPassword.length < VAULT_PASSWORD_MIN) throw new DriveActionError(`Use at least ${VAULT_PASSWORD_MIN} characters.`);
    try {
      const next = await rewrapVault(oldPassword, newPassword, setup);
      await this.record([{ op: "vault", ...next, at: this.now() }]);
    } catch (error) {
      throw new DriveActionError(error instanceof WrongPassword ? "The current password is wrong." : describeError(error));
    }
  };

  /**
   * Removes the vault's password, turning the vault off. Only an empty vault:
   * its files can't be read without the password, so they're moved out or
   * deleted first. A new vault can be set up after. Rejects with a DriveActionError.
   */
  removeVaultPassword = async (password: string): Promise<void> => {
    await this.loading;
    const setup = this.catalog.vault;
    if (!setup) throw new DriveActionError("There’s no vault yet.");
    try {
      await unlockVault(password, setup);
    } catch (error) {
      throw new DriveActionError(error instanceof WrongPassword ? "The password is wrong." : describeError(error));
    }
    const busy = [...this.state.uploads, ...this.state.downloads].some(
      (task) => task.vault && !["done", "failed", "cancelled"].includes(task.status),
    );
    if (this.catalog.vaultRecords.length > 0 || busy) {
      throw new DriveActionError("Move or delete the files in the Vault first, and let its transfers finish.");
    }
    await this.record([{ op: "unvault", at: this.now() }]);
    this.lockVault();
  };

  /** Encrypts files from the device straight into the vault. */
  uploadToVault = async (files: LocalFile[]): Promise<void> => {
    const vaultKey = this.requireVault();
    for (const file of files) {
      const id = this.newId();
      this.enqueue(file, "/", await this.vaultPlan(vaultKey, file.name, file.type, file.size), id);
    }
    void this.pump();
  };

  /**
   * Moves drive files into the vault: each is read, encrypted and stored
   * again, and the original is deleted once the encrypted copy is saved.
   */
  moveToVault = async (ids: string[]): Promise<void> => {
    const vaultKey = this.requireVault();
    for (const item of ids.map((id) => this.item(id))) {
      if (item.vault || item.shared || !item.parts?.length) continue;
      const plan = await this.vaultPlan(vaultKey, item.name, item.type ?? "", item.size);
      const parts = item.strip ? [...item.parts, item.strip] : item.parts;
      this.enqueue(this.sourceOf(item), "/", { ...plan, replaces: { id: item.id, parts } });
    }
    void this.pump();
  };

  /** Decrypts vault files back into the drive, in `folder`, deleting the encrypted copies after. */
  moveOutOfVault = async (ids: string[], folder = "/"): Promise<void> => {
    this.requireVault();
    for (const item of ids.map((id) => this.item(id))) {
      if (!item.vault || !item.parts?.length) continue;
      this.enqueue(this.sourceOf(item), folder, { replaces: { id: item.id, parts: item.parts } });
    }
    void this.pump();
  };

  private requireVault(): CryptoKey {
    if (!this.vaultKey) throw new DriveActionError(this.catalog.vault ? "The vault is locked." : "Set up the vault first.");
    return this.vaultKey;
  }

  /** A new file key, and the file's details sealed with the vault key, ready for its entry. */
  private async vaultPlan(vaultKey: CryptoKey, name: string, type: string, size: number): Promise<UploadPlan> {
    const raw = newFileKey();
    const details: VaultDetails = { name, type, size, key: raw, at: this.now() };
    return { vault: { key: await fileKey(raw), sealed: await seal(vaultKey, details) } };
  }

  /** A stored file read as a local one, for storing again: encrypted, or decrypted. */
  private sourceOf(item: DriveItem): LocalFile {
    const read = async (offset: number, length: number) => {
      const out = new Uint8Array(length);
      let filled = 0;
      for await (const chunk of this.readRange(item, offset, offset + length)) {
        out.set(chunk, filled);
        filled += chunk.length;
      }
      return filled === length ? out : out.subarray(0, filled);
    };
    return { name: item.name, type: item.type ?? "", size: item.size, read };
  }

  /** Decrypts the details of vault files not seen yet, while unlocked. */
  private async refreshVault(): Promise<void> {
    const key = this.vaultKey;
    if (!key) return this.publishCatalog();
    const records = this.catalog.vaultRecords;
    for (const record of records) {
      const known = this.vaultFiles.get(record.id);
      if (known && known.sealed === record.sealed) continue;
      const details = await unseal(key, record.sealed);
      // Locked meanwhile, or sealed by another vault: leave it.
      if (!details || this.vaultKey !== key) continue;
      this.vaultFiles.set(record.id, { key: await fileKey(details.key), details, sealed: record.sealed });
    }
    if (this.vaultKey !== key) return;
    this.vaultItems = records.flatMap((record) => {
      const file = this.vaultFiles.get(record.id);
      if (!file) return [];
      const { name, type, size, at } = file.details;
      // Parts must add up to the encrypted size; otherwise the details don't belong to them.
      if (record.parts.reduce((sum, part) => sum + part.size, 0) !== encryptedSize(size)) return [];
      return [{ id: record.id, name, type, size, folderPath: "/", modifiedAt: at, vault: true, parts: record.parts }];
    });
    this.publishCatalog();
  }

  /** Files others sent, shown under Shared. */
  private sharedItems: DriveItem[] = [];

  /** Finds files other CloudGram users sent to this account. */
  loadShared = async (): Promise<void> => {
    const chats = this.storage.chats;
    if (!chats || this.state.shared.status === "loading") return;
    this.set({ shared: { status: "loading", error: null } });
    try {
      const [received, sent] = await Promise.all([chats.received(), chats.sent()]);
      this.sentMessages.clear();
      const sentItems = sent.map((file): DriveItem => {
        const id = `sent:${file.chat}:${file.key}`;
        this.sentMessages.set(id, { chat: file.chat, messageIds: file.messageIds });
        return {
          id,
          name: file.name,
          size: file.size,
          type: file.type,
          folderPath: "/",
          modifiedAt: file.sentAt,
          owner: file.to,
          sentTo: { chat: file.chat, title: file.to },
          ...(file.folder && { sharedFolder: file.folder }),
          parts: file.parts,
        };
      });
      this.set({ sent: sentItems });
      this.sharedItems = received.map((file) => ({
        id: `shared:${file.key}`,
        name: file.name,
        size: file.size,
        type: file.type,
        folderPath: "/",
        modifiedAt: file.sentAt,
        owner: file.from,
        shared: true,
        ...(file.folder && { sharedFolder: file.folder }),
        parts: file.parts,
      }));
      this.set({ shared: { status: "ready", error: null } });
      this.publishCatalog();
    } catch (error) {
      this.set({ shared: { status: "error", error: describeTransferError(error) } });
    }
  };

  /** Where each sent file's messages are, by item id, for unsharing. */
  private readonly sentMessages = new Map<string, { chat: string; messageIds: number[] }>();

  /**
   * Unshares files the user sent: deletes their messages from the chats they
   * went to, for everyone there. A copy the recipient already added to their
   * own drive stays theirs. Rejects with a DriveActionError.
   */
  unshare = async (ids: string[]): Promise<void> => {
    const chats = this.chats();
    const byChat = new Map<string, number[]>();
    for (const id of ids) {
      const where = this.sentMessages.get(id);
      if (!where) continue;
      byChat.set(where.chat, [...(byChat.get(where.chat) ?? []), ...where.messageIds]);
    }
    const done = new Set<string>();
    try {
      for (const [chat, messageIds] of byChat) {
        await chats.unsend(chat, messageIds);
        done.add(chat);
      }
    } catch (error) {
      throw new DriveActionError(describeTransferError(error));
    } finally {
      // What was unshared leaves the list, even if a later chat failed.
      const gone = ids.filter((id) => done.has(this.sentMessages.get(id)?.chat ?? ""));
      for (const id of gone) this.sentMessages.delete(id);
      this.set({ sent: this.state.sent.filter((item) => !gone.includes(item.id)) });
    }
  };

  /** Unshares everything sent to one chat. */
  unshareChat = (chat: string): Promise<void> =>
    this.unshare(this.state.sent.filter((item) => item.sentTo?.chat === chat).map((item) => item.id));

  /**
   * Copies files shared with the user into their own drive, in `folder`;
   * files sent as part of a folder go into that folder there, rebuilt.
   * Instant whatever the size. Rejects with a DriveActionError.
   */
  keepShared = async (ids: string[], folder: string): Promise<void> => {
    const chats = this.chats();
    await this.loading;
    for (const item of ids.map((id) => this.item(id)).filter((item) => item.shared)) {
      const parts = item.parts ?? [];
      let messageIds: number[];
      try {
        messageIds = await chats.keep(parts.map((part) => part.messageId));
      } catch (error) {
        throw new DriveActionError(describeTransferError(error));
      }
      await this.record([
        {
          op: "add",
          id: this.newId(),
          name: item.name,
          size: item.size,
          type: item.type ?? "",
          folder: (relativeFolders(item.sharedFolder ?? "", false) ?? []).reduce(joinPath, folder),
          at: this.now(),
          parts: parts.map((part, index) => ({ messageId: messageIds[index], size: part.size })),
        },
      ]);
    }
  };

  /** Applies at once, including to uploads under way. */
  setSpeed = (choice: SpeedChoice): void => {
    if (choice === "auto") {
      // Start from the safe level and measure upwards.
      this.auto = new AutoSpeed();
      this.applyLevel(this.auto.level);
    } else {
      this.applyLevel(choice);
    }
    this.set({ speed: { choice, active: this.state.speed.active } });
  };

  private applyLevel(level: TransferSpeed): void {
    this.storage.files.setSpeed?.(level);
    this.set({ speed: { ...this.state.speed, active: level } });
    this.refreshTransfer();
  }

  /** Cancels every upload and download, for example when the user signs out. */
  cancelAll = (): void => {
    for (const task of this.state.uploads) this.cancel(task.id);
    for (const task of this.state.downloads) this.cancelDownload(task.id);
  };

  /** Removes finished transfers from the list, deleting what failed uploads sent. */
  clearFinished = (): void => {
    const kept = this.state.uploads.filter((task) => {
      const done = isTerminal(task.status);
      if (done) {
        this.files.delete(task.id);
        void this.discardParts(task.id);
      }
      return !done;
    });
    this.set({
      uploads: kept,
      downloads: this.state.downloads.filter((task) => ["downloading", "queued", "paused"].includes(task.status)),
    });
  };

  private async readLog(): Promise<void> {
    this.set({ error: null, status: this.state.status === "ready" ? "ready" : "loading" });
    try {
      for await (const entry of this.storage.log.readAfter(this.catalog.lastMessageId)) {
        this.catalog.applyLog(entry);
      }
      this.set({ status: "ready" });
      this.publishCatalog();
      // Vault files added elsewhere, while it's open here.
      void this.refreshVault();
    } catch (error) {
      this.set({ status: "error", error: describeError(error) });
    }
  }

  /** Starts queued files, in the order they were added, up to the parallel limit. */
  private async pump(): Promise<void> {
    // Entries appended while the log is read could be mistaken for ones already seen.
    await this.loading;
    while (this.running < this.parallel) {
      const next = this.state.uploads.find((task) => task.status === "queued");
      if (!next) return;
      this.running++;
      // Claimed now, so the next pass doesn't pick it again.
      this.update(next.id, { status: "uploading" });
      void this.uploadOne(next).finally(() => {
        this.running--;
        // Idle time would read as a slow connection.
        if (this.running === 0) this.auto.pause();
        this.refreshTransfer();
        void this.pump();
      });
    }
  }

  private refreshTransfer(): void {
    const busy = this.state.uploads.some((task) => task.status === "uploading");
    this.set({ transfer: busy ? (this.storage.files.stats?.() ?? null) : null });
  }

  private async uploadOne(task: UploadTask): Promise<void> {
    const file = this.files.get(task.id);
    if (!file) return this.update(task.id, { status: "failed", error: "The file is no longer available." });
    if (file.size === 0) {
      return this.update(task.id, { status: "failed", error: "Telegram can’t store empty files." });
    }

    const abort = new AbortController();
    this.aborts.set(task.id, abort);
    const plan = this.plans.get(task.id);
    // A vault file is stored encrypted, under a name that says nothing about it.
    const source: ByteSource = plan?.vault ? encryptingSource(file, plan.vault.key) : file;
    const storedName = plan?.vault ? `vault-${task.id}.bin` : file.name;
    const storedType = plan?.vault ? "application/octet-stream" : file.type;
    const ranges = splitIntoParts(source.size, this.storage.files.maxPartBytes);
    const key = plan?.vault ? "" : await this.resumeKeyFor(task.id, file);
    if (abort.signal.aborted) {
      // Stopped while the file was read for its key.
      this.aborts.delete(task.id);
      if (this.task(task.id)?.status === "cancelled") await this.discardParts(task.id);
      return;
    }
    const parts = this.stored.get(task.id) ?? this.keptParts(key, ranges);
    this.stored.set(task.id, parts);
    let done = sizeOf(parts);
    // Measured afresh each run: bytes sent before a pause say nothing about now.
    const meter = new SpeedMeter();
    let reported = done;
    const progress = (sentBytes: number) => {
      const at = this.now();
      meter.add(at, sentBytes);
      this.bytesSent += Math.max(0, sentBytes - reported);
      reported = sentBytes;
      this.update(task.id, { sentBytes, bytesPerSecond: meter.bytesPerSecond });
      this.refreshTransfer();
      if (this.state.speed.choice === "auto") {
        const level = this.auto.sample(at, this.bytesSent, this.state.transfer?.chunkMs ?? null);
        if (level) this.applyLevel(level);
      }
    };
    this.update(task.id, { status: "uploading", sentBytes: done, bytesPerSecond: null, error: null });
    try {
      // Only the first part carries the preview; a missing one is no reason to fail.
      // Never for the vault: a preview would show what's inside.
      let making = this.making.get(task.id);
      if (!making && !plan?.vault && file.seekStrip) {
        // Made while the parts are sent, from the file on this device.
        making = file.seekStrip().catch(() => null);
        this.making.set(task.id, making);
      }
      const thumbnail = parts.length === 0 && !plan?.vault && file.thumbnail ? await file.thumbnail().catch(() => null) : null;
      for (let index = parts.length; index < ranges.length; index++) {
        const range = ranges[index];
        abort.signal.throwIfAborted();
        const messageId = await this.storage.files.uploadPart({
          name: partName(storedName, index, ranges.length),
          type: storedType,
          source: sliceSource(source, range.offset, range.length),
          resumeKey: `${key || task.id}/${index}`,
          thumbnail: index === 0 ? (thumbnail ?? undefined) : undefined,
          signal: abort.signal,
          onProgress: (sent) => {
            if (!abort.signal.aborted) progress(done + Math.min(sent, range.length));
          },
        });
        // Kept even if stopped meanwhile: a resume skips it, a cancel deletes it.
        parts.push({ messageId, size: range.length });
        if (key) this.progressStore.set(`parts:${key}`, parts);
        done += range.length;
        if (!abort.signal.aborted) progress(done);
      }
      abort.signal.throwIfAborted();
      // shortcut: a strip stored before a failed log write is left behind, and a retry stores another; fine while they're ~200 KB.
      const strip = making ? await this.storeStrip(file.name, making, abort.signal) : undefined;
      abort.signal.throwIfAborted();

      const entry: CatalogEntry = plan?.vault
        ? { op: "vadd", id: task.id, sealed: plan.vault.sealed, at: this.now(), parts }
        : {
            op: "add",
            id: task.id,
            name: file.name,
            size: file.size,
            type: file.type,
            folder: task.folder,
            at: this.now(),
            parts,
            ...(strip && { strip }),
          };
      const text = encodeEntry(entry);
      if (text.length > MAX_ENTRY_LENGTH) throw new UploadError("The file name is too long to store.");
      this.update(task.id, { status: "saving", bytesPerSecond: null });
      const messageId = await this.storage.log.append(text);
      // With uploads in parallel, entries can be stored out of order, so the
      // catalog notes each one as its own rather than as the newest read.
      this.catalog.applyOwn(messageId, entry);
      this.publishCatalog();
      if (plan?.vault) await this.refreshVault();
      // Moved: the copy is saved, so the original goes.
      if (plan?.replaces) await this.removeReplaced(plan.replaces);
      this.files.delete(task.id);
      this.stored.delete(task.id);
      this.making.delete(task.id);
      this.plans.delete(task.id);
      this.forgetResume(task.id);
      this.update(task.id, { status: "done" });
    } catch (error) {
      if (this.task(task.id)?.status === "cancelled") {
        await this.discardParts(task.id);
      } else if (!abort.signal.aborted) {
        // The parts stay, so a retry carries on from here.
        this.update(task.id, {
          status: "failed",
          bytesPerSecond: null,
          error: error instanceof UploadError ? error.message : describeTransferError(error),
        });
      }
      // Otherwise it was paused, and may already have been resumed.
    } finally {
      this.aborts.delete(task.id);
    }
  }

  /** Deletes a file that was stored again elsewhere, keeping messages a copy still uses. */
  private async removeReplaced({ id, parts }: { id: string; parts: StoredPart[] }): Promise<void> {
    try {
      await this.record([{ op: "delete", ids: [id], at: this.now() }]);
    } catch {
      // The copy is saved either way; the original simply stays.
      return;
    }
    const inUse = new Set([...this.catalog.items, ...this.catalog.vaultRecords].flatMap(messagesOf));
    const orphans = parts.map((p) => p.messageId).filter((m) => !inUse.has(m));
    if (orphans.length) await this.storage.files.deleteMessages(orphans).catch(() => {});
  }

  /** Uploads a seek strip once it's made: none, rather than a failed upload, if that goes wrong. */
  private async storeStrip(name: string, making: Promise<Uint8Array | null>, signal: AbortSignal): Promise<StoredPart | undefined> {
    if (signal.aborted) return undefined;
    const stopped = new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true }));
    const bytes = await Promise.race([making, stopped]);
    if (!bytes?.length || signal.aborted || bytes.length > this.storage.files.maxPartBytes) return undefined;
    try {
      const messageId = await this.storage.files.uploadPart({
        name: `${name}.seek.jpg`,
        type: "image/jpeg",
        source: { size: bytes.length, read: async (offset, length) => bytes.subarray(offset, offset + length) },
        signal,
      });
      if (!signal.aborted) return { messageId, size: bytes.length };
      await this.storage.files.deleteMessages([messageId]).catch(() => {});
    } catch {
      // Previews only: the file is stored without them.
    }
    return undefined;
  }

  /** The key `id`'s progress is kept under, worked out once: "" when it isn't kept. */
  private async resumeKeyFor(id: string, file: LocalFile): Promise<string> {
    // Nowhere to keep progress: no need to read the file for a key.
    if (this.progressStore === forgetfulResumeStore) return "";
    let key = this.resumeKeys.get(id);
    if (key !== undefined) return key;
    key = await fingerprint(file).catch(() => "");
    // The same file uploading twice at once: only the first carries on after a restart.
    if (key && [...this.resumeKeys.values()].includes(key)) key = "";
    this.resumeKeys.set(id, key);
    return key;
  }

  /** Parts stored before the app last closed, if they still match how the file splits. */
  private keptParts(key: string, ranges: { length: number }[]): StoredPart[] {
    if (!key) return [];
    const kept = this.progressStore.get<StoredPart[]>(`parts:${key}`);
    const fits =
      Array.isArray(kept) &&
      kept.length < ranges.length &&
      kept.every((part, index) => Number.isInteger(part?.messageId) && part.size === ranges[index].length);
    return fits ? kept.map(({ messageId, size }) => ({ messageId, size })) : [];
  }

  /** Done with an upload: its progress needn't be kept any longer. */
  private forgetResume(id: string): void {
    const key = this.resumeKeys.get(id);
    this.resumeKeys.delete(id);
    if (key) this.progressStore.delete(`parts:${key}`);
  }

  private async discardParts(id: string): Promise<void> {
    const parts = this.stored.get(id);
    this.stored.delete(id);
    this.making.delete(id);
    this.forgetResume(id);
    if (parts?.length) {
      await this.storage.files.deleteMessages(parts.map((p) => p.messageId)).catch(() => {});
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

/** What a vault transfer is called while the vault is locked. */
export const VAULT_FILE_LABEL = "Encrypted file";

/** Shortest vault password accepted. */
export const VAULT_PASSWORD_MIN = 8;

interface UploadPlan {
  /** Encrypt into the vault: the file's key, and its details already sealed. */
  vault?: { key: CryptoKey; sealed: Sealed };
  /** Delete this file once the new copy is saved: the file being moved. */
  replaces?: { id: string; parts: StoredPart[] };
}

/** "a.txt", then "a (1).txt", "a (2).txt": files saved to one folder can't share a name. */
class UniqueNames {
  private readonly taken = new Set<string>();

  take(name: string): string {
    const dot = name.lastIndexOf(".");
    const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let candidate = name;
    for (let n = 1; this.taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${extension}`;
    this.taken.add(candidate.toLowerCase());
    return candidate;
  }
}
class DownloadError extends Error {}

interface DownloadJob {
  item: DriveItem;
  /** The file being written; created on the first run. */
  sink: FileSink | null;
  /** Bytes written so far: where a resumed run starts reading. */
  received: number;
  /** Where to create the file, when not through the saver's own dialog. */
  create?: () => Promise<FileSink>;
}

/** How much of each end of a file its fingerprint reads. */
const FINGERPRINT_EDGE_BYTES = 64 * 1024;

/**
 * Tells one file from another without reading it all: its name, size, and
 * the bytes at each end. The same file picked again gives the same one.
 */
async function fingerprint(file: LocalFile): Promise<string> {
  const edge = Math.min(FINGERPRINT_EDGE_BYTES, file.size);
  const head = await file.read(0, edge);
  const tail = file.size > edge ? await file.read(file.size - edge, edge) : new Uint8Array(0);
  const label = new TextEncoder().encode(`${file.name}\u0000${file.size}\u0000`);
  const bytes = new Uint8Array(label.length + head.length + tail.length);
  bytes.set(label, 0);
  bytes.set(head, label.length);
  bytes.set(tail, label.length + head.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
