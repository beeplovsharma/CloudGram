/**
 * The storage channel over a signed-in teleproto client.
 *
 * Uploads send file chunks with upload.saveFilePart and upload.saveBigFilePart,
 * reading each 512 KB chunk from the source only when it is sent. The library's
 * own uploadFile reads a browser File into memory whole, which fails for files
 * of several gigabytes.
 *
 * Chunks go through the library's transfer layer (`client._files`), not
 * `client.invoke`. It spreads them over 4 to 8 dedicated upload connections
 * and handles rate limits and reconnects. Over the main connection, uploads
 * crawl and get in the way of other requests. `_files` is not documented API;
 * teleproto is pinned to an exact version for this reason.
 *
 * One limit on chunks in flight is shared by every upload, so several files
 * at once fill gaps (such as the wait while a message is posted) instead of
 * piling more onto the connections.
 */
import bigInt from "big-integer";
import { Api, helpers, utils, type TelegramClient } from "teleproto";
import { forgetfulResumeStore, type ResumeStore } from "@/core/ports/resumeStore";
import type { DownloadPoolOptions } from "teleproto/client/TelegramBaseClient";
import type { ChannelLog, LogEntry } from "@/core/ports/channelLog";
import type {
  ChatDirectory,
  ChatTarget,
  FileStore,
  ReceivedFile,
  SentFile,
  PartUpload,
  StorageChannel,
  TransferSpeed,
  TransferStats,
} from "@/core/ports/storage";
import { AuthError } from "@/core/ports/telegramAuth";
import { toAuthError } from "./errors";

/** The largest part Telegram accepts. */
export const UPLOAD_PART_BYTES = 512 * 1024;

/**
 * Bytes asked of Telegram per request when reading `length` bytes: small
 * reads (a subtitle, a file's header) fetch a small piece, not a whole
 * 512 KB one. Telegram takes powers of two from 4 KB, which divide 1 MB.
 */
export function requestSizeFor(length: number): number {
  let size = 4096;
  while (size < length && size < UPLOAD_PART_BYTES) size *= 2;
  return size;
}
/** Accounts without Premium may send 4000 parts per file: 2000 MB. */
export const MAX_FILE_PARTS = 4000;
/** Larger files must be sent with saveBigFilePart. */
const MAX_PART_BYTES = UPLOAD_PART_BYTES * MAX_FILE_PARTS;
const BIG_FILE_BYTES = 10 * 1024 * 1024;
/**
 * Upload connections and chunks in flight, per speed setting. Standard copies
 * the official apps (4 MB in flight; 4 to 8 connections, by data center and
 * Premium). Higher settings can be faster on a fast line, or draw rate limits.
 */
export const SPEED_PROFILES: Record<TransferSpeed, { connections?: number; chunksInFlight: number }> = {
  standard: { chunksInFlight: 8 },
  fast: { connections: 8, chunksInFlight: 16 },
  max: { connections: 16, chunksInFlight: 32 },
};
/** Chunk times averaged for the stats. */
const CHUNK_TIME_SAMPLES = 32;
const HISTORY_PAGE = 100;
/** Messages asked for in one request when looking up previews. */
const THUMBNAIL_BATCH = 100;
/** Preview downloads at once, so a screen of them doesn't crowd out transfers. */
const THUMBNAIL_DOWNLOADS = 4;
/** Marks files sent from CloudGram, so the recipient's CloudGram can find them. */
export const SHARE_TAG = "#CloudGram";
/** Starts the caption line saying where a file sent with its folder sits in it: "📁 Trip/Day 1". */
export const FOLDER_LINE = "📁 ";
const RECENT_CHATS = 40;
const SEARCH_RESULTS = 20;
/** Shared files looked at, newest first. */
const MAX_RECEIVED = 500;
/** How long a looked-up document is reused before asking again. */
const DOCUMENT_CACHE_MS = 10 * 60 * 1000;
/** Telegram ignores document previews larger than this. */
const MAX_THUMBNAIL_BYTES = 200 * 1024;
const MAX_ATTEMPTS = 5;
/** Longer waits are reported instead of slept through. */
const MAX_FLOOD_SLEEP_SECONDS = 60;

export interface StorageOptions {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Where chunks Telegram confirmed are noted, so an upload carries on after a restart. */
  resume?: ResumeStore;
}

/** Chunks Telegram confirmed for a part not posted yet, as kept across restarts. */
interface KeptChunks {
  fileId: string;
  size: number;
  saved: number[];
}

/** How often, at most, an upload's confirmed chunks are noted down. */
const KEEP_CHUNKS_MS = 1000;

/**
 * The connection settings handed to the client. The library reads them on each
 * request, so a changed speed applies at once, even mid-upload.
 */
export const transferPool: DownloadPoolOptions & { upload: { sessions?: number } } = { upload: {} };

/** Counts chunks in flight. The limit can change while chunks wait. */
export class ChunkSlots {
  active = 0;
  private waiting: { resolve: () => void; reject: (reason: unknown) => void }[] = [];

  constructor(public limit: number) {}

  setLimit(limit: number): void {
    this.limit = limit;
    this.wake();
  }

  acquire(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        reject,
      };
      const onAbort = () => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  release(): void {
    this.active--;
    this.wake();
  }

  private wake(): void {
    while (this.active < this.limit && this.waiting.length) {
      this.active++;
      this.waiting.shift()!.resolve();
    }
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

/** The id Telegram gave the message sent with `randomId`. */
export function sentMessageId(result: unknown, randomId: ReturnType<typeof helpers.generateRandomLong>): number {
  if (result instanceof Api.UpdateShortSentMessage) return result.id;
  if (result instanceof Api.Updates || result instanceof Api.UpdatesCombined) {
    for (const update of result.updates) {
      if (update instanceof Api.UpdateMessageID && update.randomId?.equals(randomId)) return update.id;
    }
    for (const update of result.updates) {
      if (update instanceof Api.UpdateNewChannelMessage && update.message instanceof Api.Message) {
        return update.message.id;
      }
    }
  }
  throw new AuthError("unknown", undefined, "Telegram did not return the sent message");
}

export function createTeleprotoStorage(
  connected: () => Promise<TelegramClient>,
  channelId: string,
  { sleep = defaultSleep, now = () => performance.now(), resume = forgetfulResumeStore }: StorageOptions = {}
): StorageChannel {
  let channel: Promise<Api.Channel> | null = null;
  let speed: TransferSpeed = "standard";
  const slots = new ChunkSlots(SPEED_PROFILES.standard.chunksInFlight);
  /** How long recent chunks took, including any wait Telegram imposed. */
  const chunkTimes: number[] = [];
  let lastClient: TelegramClient | null = null;
  /** Chunks confirmed by Telegram for parts not posted yet, by resume key. */
  const resumable = new Map<string, { fileId: ReturnType<typeof helpers.generateRandomLong>; size: number; saved: Set<number> }>();
  /** Those chunks as noted before the app last closed. */
  const kept = (resumeKey: string) => {
    const noted = resume.get<KeptChunks>(`chunks:${resumeKey}`);
    if (!noted || typeof noted.fileId !== "string" || typeof noted.size !== "number" || !Array.isArray(noted.saved)) return undefined;
    try {
      return { fileId: bigInt(noted.fileId), size: noted.size, saved: new Set(noted.saved.filter(Number.isInteger)) };
    } catch {
      return undefined;
    }
  };

  /** The storage channel's entity, which carries the access hash requests need. */
  function storageChannel(): Promise<Api.Channel> {
    channel ??= (async () => {
      const client = await connected();
      const dialogs = await client.getDialogs({});
      for (const { entity } of dialogs) {
        if (entity instanceof Api.Channel && entity.creator && String(entity.id) === channelId) return entity;
      }
      throw new AuthError("unknown", undefined, "the storage channel is missing");
    })().catch((error) => {
      channel = null;
      throw error;
    });
    return channel;
  }

  async function peer(): Promise<Api.InputPeerChannel> {
    const { id, accessHash } = await storageChannel();
    return new Api.InputPeerChannel({ channelId: id, accessHash: accessHash ?? helpers.returnBigInt(0) });
  }

  /**
   * Runs a request, waiting out short rate limits. Requests that are safe to
   * repeat are also retried after network errors.
   */
  async function call<T>(request: () => Promise<T>, { repeatable = false, signal }: { repeatable?: boolean; signal?: AbortSignal } = {}): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await request();
      } catch (raw) {
        const error = toAuthError(raw);
        if (attempt >= MAX_ATTEMPTS) throw error;
        if (error.code === "wait" && error.waitSeconds !== undefined && error.waitSeconds <= MAX_FLOOD_SLEEP_SECONDS) {
          await sleep((error.waitSeconds + 1) * 1000, signal);
        } else if (repeatable && error.code === "network") {
          await sleep(1000 * 2 ** (attempt - 1), signal);
        } else {
          throw error;
        }
      }
    }
  }

  const log: ChannelLog = {
    async append(text) {
      const client = await connected();
      const target = await peer();
      const randomId = helpers.generateRandomLong(true);
      const result = await call(() =>
        client.invoke(new Api.messages.SendMessage({ peer: target, message: text, randomId, noWebpage: true, silent: true }))
      );
      return sentMessageId(result, randomId);
    },

    async *readAfter(messageId) {
      const client = await connected();
      const target = await peer();
      // History comes newest first, so collect it and replay it oldest first.
      const entries: LogEntry[] = [];
      let offsetId = 0;
      for (;;) {
        const page = await call(
          () =>
            client.invoke(
              new Api.messages.GetHistory({
                peer: target,
                offsetId,
                offsetDate: 0,
                addOffset: 0,
                limit: HISTORY_PAGE,
                maxId: 0,
                minId: messageId,
                hash: helpers.returnBigInt(0),
              })
            ),
          { repeatable: true }
        );
        const messages = "messages" in page ? page.messages : [];
        if (messages.length === 0) break;
        for (const message of messages) {
          if (message instanceof Api.Message && !message.media && message.message) {
            entries.push({ messageId: message.id, text: message.message });
          }
        }
        offsetId = Math.min(...messages.map((message) => message.id));
        if (offsetId <= messageId + 1) break;
      }
      entries.sort((a, b) => a.messageId - b.messageId);
      yield* entries;
    },
  };

  /** Messages wanted for their previews, gathered so they're asked for together. */
  let wanted = new Map<number, { resolve: (m: Api.Message | undefined) => void; reject: (e: unknown) => void }[]>();
  let flushing = false;

  function documentMessage(messageId: number): Promise<Api.Message | undefined> {
    return new Promise((resolve, reject) => {
      const waiters = wanted.get(messageId) ?? [];
      waiters.push({ resolve, reject });
      wanted.set(messageId, waiters);
      if (!flushing) {
        flushing = true;
        // Everything asked for in this turn goes out together.
        setTimeout(() => void flush(), 0);
      }
    });
  }

  async function flush(): Promise<void> {
    const batch = wanted;
    wanted = new Map();
    flushing = false;
    const ids = [...batch.keys()];
    for (let i = 0; i < ids.length; i += THUMBNAIL_BATCH) {
      const slice = ids.slice(i, i + THUMBNAIL_BATCH);
      try {
        const client = await connected();
        const { id, accessHash } = await storageChannel();
        const input = new Api.InputChannel({ channelId: id, accessHash: accessHash ?? helpers.returnBigInt(0) });
        const result = await call(
          () => client.invoke(new Api.channels.GetMessages({ channel: input, id: slice.map((m) => new Api.InputMessageID({ id: m })) })),
          { repeatable: true }
        );
        const found = new Map<number, Api.Message>();
        if ("messages" in result) {
          for (const message of result.messages) if (message instanceof Api.Message) found.set(message.id, message);
        }
        for (const messageId of slice) batch.get(messageId)!.forEach((w) => w.resolve(found.get(messageId)));
      } catch (error) {
        for (const messageId of slice) batch.get(messageId)!.forEach((w) => w.reject(error));
      }
    }
  }

  const thumbnailSlots = new ChunkSlots(THUMBNAIL_DOWNLOADS);

  /**
   * Files received in other chats get negative ids, so the rest of the app can
   * treat them like stored parts. Each maps to where the message really is.
   */
  const foreign = new Map<number, { peer: Api.TypeInputPeer; id: number }>();
  const foreignIds = new Map<string, number>();

  function foreignId(peer: Api.TypeInputPeer, peerKey: string, id: number): number {
    const key = `${peerKey}:${id}`;
    let messageId = foreignIds.get(key);
    if (messageId === undefined) {
      messageId = -(foreignIds.size + 1);
      foreignIds.set(key, messageId);
      foreign.set(messageId, { peer, id });
    }
    return messageId;
  }

  async function foreignMessage({ peer, id }: { peer: Api.TypeInputPeer; id: number }): Promise<Api.Message | undefined> {
    const client = await connected();
    const ids = [new Api.InputMessageID({ id })];
    const result = await call(
      () =>
        peer instanceof Api.InputPeerChannel
          ? client.invoke(new Api.channels.GetMessages({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }), id: ids }))
          : client.invoke(new Api.messages.GetMessages({ id: ids })),
      { repeatable: true }
    );
    const message = "messages" in result ? result.messages.find((m) => m.id === id) : undefined;
    return message instanceof Api.Message ? message : undefined;
  }

  /** Documents by message, kept a while: streaming asks for many ranges of one file. */
  const documents = new Map<number, { media: Api.MessageMediaDocument; at: number }>();

  async function documentMedia(messageId: number, fresh = false): Promise<Api.MessageMediaDocument> {
    const cached = documents.get(messageId);
    if (cached && !fresh && now() - cached.at < DOCUMENT_CACHE_MS) return cached.media;
    const elsewhere = foreign.get(messageId);
    const message = elsewhere ? await foreignMessage(elsewhere) : await documentMessage(messageId);
    if (!(message?.media instanceof Api.MessageMediaDocument)) {
      throw new AuthError("unknown", undefined, `message ${messageId} holds no file`);
    }
    documents.set(messageId, { media: message.media, at: now() });
    return message.media;
  }

  const files: FileStore = {
    maxPartBytes: MAX_PART_BYTES,

    setSpeed(next) {
      speed = next;
      const profile = SPEED_PROFILES[next];
      transferPool.upload.sessions = profile.connections;
      slots.setLimit(profile.chunksInFlight);
    },

    stats(): TransferStats {
      const connections = lastClient
        ? lastClient._files.sessionCount("upload", lastClient.session.dcId)
        : (SPEED_PROFILES[speed].connections ?? null);
      return {
        speed,
        chunksInFlight: slots.active,
        chunkLimit: slots.limit,
        connections,
        chunkMs: chunkTimes.length ? chunkTimes.reduce((a, b) => a + b, 0) / chunkTimes.length : null,
      };
    },

    async uploadPart({ name, type, source, resumeKey, thumbnail, onProgress, signal }: PartUpload) {
      if (source.size <= 0 || source.size > MAX_PART_BYTES) {
        throw new AuthError("unknown", undefined, `part of ${source.size} bytes`);
      }
      const client = await connected();
      lastClient = client;
      const target = await peer();
      const total = Math.ceil(source.size / UPLOAD_PART_BYTES);
      const big = source.size > BIG_FILE_BYTES;
      const chunkSize = (chunk: number) => Math.min(UPLOAD_PART_BYTES, source.size - chunk * UPLOAD_PART_BYTES);

      // Telegram keeps saved chunks for a while, so a resumed upload reuses the
      // file id and sends only the chunks it has not confirmed, even after a restart.
      const earlier = resumeKey ? (resumable.get(resumeKey) ?? kept(resumeKey)) : undefined;
      const upload = earlier?.size === source.size
        ? earlier
        : { fileId: helpers.generateRandomLong(true), size: source.size, saved: new Set<number>() };
      if (resumeKey) resumable.set(resumeKey, upload);
      let keptAt = -Infinity;
      /** Notes the confirmed chunks down, now and then: a few lost to a sudden close are only sent again. */
      const noteChunks = (force = false) => {
        const at = now();
        if (!resumeKey || (!force && at - keptAt < KEEP_CHUNKS_MS)) return;
        keptAt = at;
        resume.set(`chunks:${resumeKey}`, { fileId: upload.fileId.toString(), size: upload.size, saved: [...upload.saved] } satisfies KeptChunks);
      };

      /** Sends every chunk Telegram has not confirmed, within the shared limit. */
      const sendChunks = async () => {
        const pending = Array.from({ length: total }, (_, chunk) => chunk).filter((c) => !upload.saved.has(c));
        let sent = [...upload.saved].reduce((sum, chunk) => sum + chunkSize(chunk), 0);
        onProgress?.(sent);
        // Stops the other workers once one fails or the user stops the upload.
        const stop = new AbortController();
        const onAbort = () => stop.abort(signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        let next = 0;
        const worker = async () => {
          while (next < pending.length) {
            await slots.acquire(stop.signal);
            if (next >= pending.length) {
              slots.release();
              break;
            }
            const chunk = pending[next++];
            const offset = chunk * UPLOAD_PART_BYTES;
            let ok: boolean;
            const started = now();
            try {
              const bytes = helpers.asBuffer(await source.read(offset, chunkSize(chunk)));
              // Retries, rate limits and reconnects are handled in here.
              ok = await client._files.run(
                "upload",
                client.session.dcId,
                () =>
                  big
                    ? new Api.upload.SaveBigFilePart({ fileId: upload.fileId, filePart: chunk, fileTotalParts: total, bytes })
                    : new Api.upload.SaveFilePart({ fileId: upload.fileId, filePart: chunk, bytes }),
                stop.signal
              );
            } catch (error) {
              throw stop.signal.aborted ? stop.signal.reason : toAuthError(error);
            } finally {
              slots.release();
            }
            if (!ok) throw new AuthError("unknown", undefined, `chunk ${chunk} was not saved`);
            chunkTimes.push(now() - started);
            if (chunkTimes.length > CHUNK_TIME_SAMPLES) chunkTimes.shift();
            upload.saved.add(chunk);
            noteChunks();
            sent += chunkSize(chunk);
            onProgress?.(sent);
          }
        };
        try {
          await Promise.all(
            // As many workers as the highest limit; the slots decide how many run.
            Array.from({ length: Math.min(SPEED_PROFILES.max.chunksInFlight, pending.length) }, () =>
              worker().catch((error) => {
                stop.abort(error);
                throw error;
              })
            )
          );
        } catch (error) {
          throw signal?.aborted ? signal.reason : error;
        } finally {
          signal?.removeEventListener("abort", onAbort);
          noteChunks(true);
        }
        signal?.throwIfAborted();
      };

      /** Sends the preview as a file of its own; posting attaches it. Skipped if it fails. */
      const sendThumbnail = async (): Promise<Api.InputFile | undefined> => {
        if (!thumbnail?.length || thumbnail.length > MAX_THUMBNAIL_BYTES) return undefined;
        const fileId = helpers.generateRandomLong(true);
        const bytes = helpers.asBuffer(thumbnail);
        try {
          const ok = await client._files.run(
            "upload",
            client.session.dcId,
            () => new Api.upload.SaveFilePart({ fileId, filePart: 0, bytes }),
            signal
          );
          return ok ? new Api.InputFile({ id: fileId, parts: 1, name: "thumb.jpg", md5Checksum: "" }) : undefined;
        } catch {
          signal?.throwIfAborted();
          return undefined;
        }
      };

      const post = async (thumb: Api.InputFile | undefined) => {
        const file = big
          ? new Api.InputFileBig({ id: upload.fileId, parts: total, name })
          : new Api.InputFile({ id: upload.fileId, parts: total, name, md5Checksum: "" });
        const randomId = helpers.generateRandomLong(true);
        const result = await call(() =>
          client.invoke(
            new Api.messages.SendMedia({
              peer: target,
              media: new Api.InputMediaUploadedDocument({
                file,
                thumb,
                forceFile: true,
                mimeType: type || "application/octet-stream",
                attributes: [new Api.DocumentAttributeFilename({ fileName: name })],
              }),
              message: "",
              randomId,
              silent: true,
            })
          )
        );
        return sentMessageId(result, randomId);
      };

      await sendChunks();
      const thumb = await sendThumbnail();
      let messageId: number;
      try {
        messageId = await post(thumb);
      } catch (error) {
        // After a long pause Telegram may have dropped saved chunks: send them all again, once.
        if (!/^FILE_PART_\d+_MISSING$/.test((error as Error).message)) throw error;
        upload.saved.clear();
        noteChunks(true);
        await sendChunks();
        messageId = await post(await sendThumbnail());
      }
      if (resumeKey) {
        resumable.delete(resumeKey);
        resume.delete(`chunks:${resumeKey}`);
      }
      return messageId;
    },

    async thumbnail(messageId, signal) {
      const media = await documentMedia(messageId).catch(() => undefined);
      if (!(media instanceof Api.MessageMediaDocument) || !(media.document instanceof Api.Document)) return null;
      const document = media.document;
      const sizes = document.thumbs ?? [];
      // The largest real preview; Telegram's are up to 320 px.
      const best = sizes
        .filter((size): size is Api.PhotoSize | Api.PhotoSizeProgressive =>
          size instanceof Api.PhotoSize || size instanceof Api.PhotoSizeProgressive)
        .sort((a, b) => b.w * b.h - a.w * a.h)[0];
      if (!best) {
        // A blurry inline preview is better than none.
        const stripped = sizes.find((size): size is Api.PhotoStrippedSize => size instanceof Api.PhotoStrippedSize);
        return stripped ? new Uint8Array(utils.strippedPhotoToJpg(stripped.bytes)) : null;
      }
      await thumbnailSlots.acquire(signal);
      try {
        const client = await connected();
        const bytes = await client.downloadFile(
          new Api.InputDocumentFileLocation({
            id: document.id,
            accessHash: document.accessHash,
            fileReference: document.fileReference,
            thumbSize: best.type,
          }),
          { dcId: document.dcId, signal }
        );
        return bytes && typeof bytes !== "string" ? new Uint8Array(bytes) : null;
      } catch (error) {
        throw signal?.aborted ? signal.reason : toAuthError(error);
      } finally {
        thumbnailSlots.release();
      }
    },

    async *downloadPart(messageId, signal, range) {
      const client = await connected();
      const offset = range?.offset ?? 0;
      let left = range ? range.length : Infinity;
      if (left <= 0) return;
      // A file reference can expire while cached; then the message is fetched again, once.
      for (let attempt = 1; ; attempt++) {
        const media = await documentMedia(messageId, attempt > 1);
        let sent = 0;
        try {
          // The library spreads chunks over its download connections, follows
          // the file to its data center and hands them back in order.
          const chunks = client.iterDownload(media, {
            requestSize: range ? requestSizeFor(range.length) : UPLOAD_PART_BYTES,
            offset,
            ...(range ? { limit: range.length } : {}),
            signal,
          });
          for await (const chunk of chunks) {
            const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, Math.min(chunk.byteLength, left));
            sent += bytes.length;
            left -= bytes.length;
            yield bytes;
            if (left <= 0) return;
          }
          signal?.throwIfAborted();
          return;
        } catch (error) {
          if (signal?.aborted) throw signal.reason;
          const expired = /FILE_REFERENCE_(EXPIRED|INVALID)/.test((error as Error)?.message ?? "");
          if (!expired || attempt > 1 || sent > 0) throw toAuthError(error);
        }
      }
    },

    async deleteMessages(messageIds) {
      if (messageIds.length === 0) return;
      const client = await connected();
      const { id, accessHash } = await storageChannel();
      const input = new Api.InputChannel({ channelId: id, accessHash: accessHash ?? helpers.returnBigInt(0) });
      for (let i = 0; i < messageIds.length; i += 100) {
        await call(() => client.invoke(new Api.channels.DeleteMessages({ channel: input, id: messageIds.slice(i, i + 100) })), {
          repeatable: true,
        });
      }
    },
  };

  /** Chats files can be sent to, by target id, with what requests need to reach them. */
  const peers = new Map<string, Api.TypeInputPeer>();

  /** A chat as a target, or null for one files can't be posted in. */
  function targetFor(entity: unknown): ChatTarget | null {
    let target: ChatTarget;
    let peer: Api.TypeInputPeer;
    if (entity instanceof Api.User) {
      if (entity.deleted) return null;
      if (entity.self) {
        target = { id: "self", title: "Saved Messages", kind: "self" };
        peer = new Api.InputPeerSelf();
      } else {
        const title = [entity.firstName, entity.lastName].filter(Boolean).join(" ") || entity.username || "Unknown";
        target = { id: `u${entity.id}`, title, kind: entity.bot ? "bot" : "user", ...(entity.username && { username: `@${entity.username}` }) };
        peer = new Api.InputPeerUser({ userId: entity.id, accessHash: entity.accessHash ?? helpers.returnBigInt(0) });
      }
    } else if (entity instanceof Api.Chat) {
      if (entity.deactivated || entity.left) return null;
      target = { id: `g${entity.id}`, title: entity.title, kind: "group" };
      peer = new Api.InputPeerChat({ chatId: entity.id });
    } else if (entity instanceof Api.Channel) {
      // The drive's own channel, and broadcast channels the user can't post in, are left out.
      if (String(entity.id) === channelId || entity.left) return null;
      if (entity.broadcast && !entity.creator && !entity.adminRights?.postMessages) return null;
      target = {
        id: `c${entity.id}`,
        title: entity.title,
        kind: entity.megagroup ? "group" : "channel",
        ...(entity.username && { username: `@${entity.username}` }),
      };
      peer = new Api.InputPeerChannel({ channelId: entity.id, accessHash: entity.accessHash ?? helpers.returnBigInt(0) });
    } else {
      return null;
    }
    peers.set(target.id, peer);
    return target;
  }

  const unique = (targets: (ChatTarget | null)[]) => {
    const seen = new Set<string>();
    return targets.filter((t): t is ChatTarget => t !== null && !seen.has(t.id) && Boolean(seen.add(t.id)));
  };

  const chats: ChatDirectory = {
    async recent() {
      const client = await connected();
      const me = await client.getMe();
      const dialogs = await client.getDialogs({ limit: RECENT_CHATS });
      return unique([targetFor(me), ...dialogs.map((dialog) => targetFor(dialog.entity))]);
    },

    async search(query) {
      const client = await connected();
      const digits = query.replace(/[\s()-]/g, "");
      if (/^\+?\d{7,15}$/.test(digits)) {
        try {
          const found = await call(() => client.invoke(new Api.contacts.ResolvePhone({ phone: digits.replace(/^\+/, "") })));
          return unique(found.users.map(targetFor));
        } catch {
          // Not on Telegram, or their privacy settings hide them by number.
          return [];
        }
      }
      if (query.length < 2) return [];
      const found = await call(() => client.invoke(new Api.contacts.Search({ q: query, limit: SEARCH_RESULTS })), { repeatable: true });
      return unique([...found.users, ...found.chats].map(targetFor));
    },

    async send(to, parts) {
      const peer = peers.get(to.id);
      if (!peer) throw new AuthError("unknown", undefined, "that chat is no longer available");
      const client = await connected();
      for (const part of parts) {
        const lines: string[] = [];
        // A file in a folder always carries its name first, so older versions still read the name right.
        if (part.renamed || part.count > 1 || part.folder) {
          lines.push(part.count > 1 ? `${part.name} · part ${part.index + 1} of ${part.count}` : part.name);
        }
        if (part.folder) lines.push(FOLDER_LINE + part.folder);
        lines.push(SHARE_TAG);
        await sendDocument(client, peer, part.messageId, lines.join("\n"));
      }
    },

    async received() {
      const { messages, names } = await tagged();
      return groupShared(messages.filter((m) => !m.out), names, false).map(({ chat: _c, to: _t, messageIds: _m, ...file }) => file);
    },

    async sent() {
      const { messages, names } = await tagged();
      return groupShared(messages.filter((m) => m.out), names, true).map(({ from: _f, ...file }) => file);
    },

    async unsend(chat, messageIds) {
      const peer = peers.get(chat);
      if (!peer) throw new AuthError("unknown", undefined, "that chat is no longer available");
      const client = await connected();
      for (let i = 0; i < messageIds.length; i += 100) {
        const id = messageIds.slice(i, i + 100);
        await call(
          () =>
            peer instanceof Api.InputPeerChannel
              ? client.invoke(new Api.channels.DeleteMessages({ channel: new Api.InputChannel({ channelId: peer.channelId, accessHash: peer.accessHash }), id }))
              : client.invoke(new Api.messages.DeleteMessages({ id, revoke: true })),
          { repeatable: true }
        );
      }
    },

    async keep(messageIds) {
      const client = await connected();
      const target = await peer();
      const kept: number[] = [];
      for (const messageId of messageIds) kept.push(await sendDocument(client, target, messageId, ""));
      return kept;
    },
  };

  /** "u5", "g7", "c9": the key a peer is stored under. */
  function peerKey(peerId: Api.TypePeer | undefined): string | null {
    if (peerId instanceof Api.PeerUser) return `u${peerId.userId}`;
    if (peerId instanceof Api.PeerChat) return `g${peerId.chatId}`;
    if (peerId instanceof Api.PeerChannel) return `c${peerId.channelId}`;
    return null;
  }

  /** The search under way, shared by received() and sent(), which run together. */
  let tagging: Promise<{ messages: Api.Message[]; names: Map<string, string> }> | null = null;

  function tagged() {
    tagging ??= searchTagged().finally(() => {
      tagging = null;
    });
    return tagging;
  }

  /** Every message carrying the tag, both ways, newest first, with the names of the chats and people in them. */
  async function searchTagged(): Promise<{ messages: Api.Message[]; names: Map<string, string> }> {
    const client = await connected();
      const messages: Api.Message[] = [];
      const names = new Map<string, string>();
      let offsetRate = 0;
      let offsetPeer: Api.TypeInputPeer = new Api.InputPeerEmpty();
      let offsetId = 0;
      while (messages.length < MAX_RECEIVED) {
        const page = await call(
          () =>
            client.invoke(
              new Api.messages.SearchGlobal({
                q: SHARE_TAG,
                filter: new Api.InputMessagesFilterDocument(),
                minDate: 0,
                maxDate: 0,
                offsetRate,
                offsetPeer,
                offsetId,
                limit: HISTORY_PAGE,
              })
            ),
          { repeatable: true }
        );
        if (!("messages" in page)) break;
        for (const user of page.users) {
          if (user instanceof Api.User) targetFor(user);
          if (user instanceof Api.User) names.set(`u${user.id}`, [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username || "Someone");
          // Files sent to Saved Messages sit in the chat with the user themself.
          if (user instanceof Api.User && user.self) {
            peers.set(`u${user.id}`, new Api.InputPeerSelf());
            names.set(`u${user.id}`, "Saved Messages");
          }
        }
        for (const chat of page.chats) {
          const target = targetFor(chat);
          if (target) names.set(target.id, target.title);
          // Groups can be read even where the user can't post.
          if (chat instanceof Api.Channel) {
            peers.set(`c${chat.id}`, new Api.InputPeerChannel({ channelId: chat.id, accessHash: chat.accessHash ?? helpers.returnBigInt(0) }));
          } else if (chat instanceof Api.Chat) {
            peers.set(`g${chat.id}`, new Api.InputPeerChat({ chatId: chat.id }));
          }
        }
        const batch = page.messages.filter((m): m is Api.Message => m instanceof Api.Message);
        messages.push(...batch.filter((m) => m.message?.includes(SHARE_TAG)));
        const last = batch.at(-1);
        if (!last || batch.length < HISTORY_PAGE || !("nextRate" in page)) break;
        offsetRate = page.nextRate ?? 0;
        offsetId = last.id;
        const lastPeer = peerKey(last.peerId);
        offsetPeer = (lastPeer && peers.get(lastPeer)) || new Api.InputPeerEmpty();
      }
      return { messages, names };
  }

  /**
   * Turns marked messages into files. A split file is its parts sent in a row,
   * each captioned "name · part i of n"; only complete ones are kept. Sent
   * ones (`outgoing`) are told apart by chat; received ones by chat and sender.
   */
  function groupShared(messages: Api.Message[], names: Map<string, string>, outgoing: boolean): (ReceivedFile & SentFile)[] {
    const files: (ReceivedFile & SentFile)[] = [];
    const ascending = [...messages].sort((a, b) => a.id - b.id);
    const pending = new Map<string, { file: ReceivedFile & SentFile; next: number; count: number }>();
    for (const message of ascending) {
      const media = message.media;
      if (!(media instanceof Api.MessageMediaDocument) || !(media.document instanceof Api.Document)) continue;
      const chatKey = peerKey(message.peerId);
      const peerInput = chatKey ? peers.get(chatKey) : undefined;
      if (!chatKey || !peerInput) continue;
      const document = media.document;
      const fileName =
        document.attributes.find((a): a is Api.DocumentAttributeFilename => a instanceof Api.DocumentAttributeFilename)?.fileName ?? "file";
      const lines = message.message.split("\n");
      const firstLine = lines[0];
      const labelled = firstLine === SHARE_TAG || firstLine.startsWith(FOLDER_LINE) ? null : firstLine;
      const folderLine = lines.find((line) => line.startsWith(FOLDER_LINE));
      const folder = folderLine ? cleanFolder(folderLine.slice(FOLDER_LINE.length)) : null;
      const split = labelled ? /^(.*) · part (\d+) of (\d+)$/.exec(labelled) : null;
      const name = split ? split[1] : (labelled ?? fileName);
      const index = split ? Number(split[2]) - 1 : 0;
      const count = split ? Number(split[3]) : 1;
      const senderKey = outgoing ? "me" : (peerKey(message.fromId) ?? chatKey);
      const part = { messageId: foreignId(peerInput, chatKey, message.id), size: Number(document.size) };
      documents.set(part.messageId, { media, at: now() });
      const groupKey = `${chatKey}|${senderKey}|${folder ?? ""}|${name}|${count}`;
      if (index === 0) {
        pending.set(groupKey, {
          file: {
            key: `${chatKey}:${message.id}`,
            name,
            size: 0,
            type: document.mimeType,
            from: names.get(senderKey) ?? "Someone",
            chat: chatKey,
            to: names.get(chatKey) ?? "Someone",
            sentAt: message.date * 1000,
            parts: [],
            messageIds: [],
            ...(folder && { folder }),
          },
          next: 0,
          count,
        });
      }
      const group = pending.get(groupKey);
      if (!group || group.next !== index) continue;
      group.file.parts.push(part);
      group.file.messageIds.push(message.id);
      group.file.size += part.size;
      group.next++;
      if (group.next === group.count) {
        files.push(group.file);
        pending.delete(groupKey);
      }
    }
    return files.sort((a, b) => b.sentAt - a.sentAt);
  }

  /** A folder path from a caption, as "Trip/Day 1", or null when it isn't one. */
  function cleanFolder(text: string): string | null {
    const segments = text.split("/").map((segment) => segment.trim());
    const ok = segments.length > 0 && segments.every((name) => name !== "" && name !== "." && name !== ".." && name.length <= 255);
    return ok ? segments.join("/") : null;
  }

  /** Posts a stored document again, into `to`. Resolves to the new message's id. */
  async function sendDocument(client: TelegramClient, to: Api.TypeInputPeer, messageId: number, caption: string): Promise<number> {
    for (let attempt = 1; ; attempt++) {
      const media = await documentMedia(messageId, attempt > 1);
      const document = media.document;
      if (!(document instanceof Api.Document)) throw new AuthError("unknown", undefined, `message ${messageId} holds no file`);
      const randomId = helpers.generateRandomLong(true);
      try {
        const result = await call(() =>
          client.invoke(
            new Api.messages.SendMedia({
              peer: to,
              media: new Api.InputMediaDocument({
                id: new Api.InputDocument({ id: document.id, accessHash: document.accessHash, fileReference: document.fileReference }),
              }),
              message: caption,
              randomId,
            })
          )
        );
        return sentMessageId(result, randomId);
      } catch (error) {
        if (attempt > 1 || !/FILE_REFERENCE_(EXPIRED|INVALID)/.test((error as Error)?.message ?? "")) throw error;
      }
    }
  }

  return { log, files, chats };
}
