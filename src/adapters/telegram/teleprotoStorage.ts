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
 */
import { Api, helpers, type TelegramClient } from "teleproto";
import type { ChannelLog, LogEntry } from "@/core/ports/channelLog";
import type { FileStore, PartUpload, StorageChannel } from "@/core/ports/storage";
import { AuthError } from "@/core/ports/telegramAuth";
import { toAuthError } from "./errors";

/** The largest part Telegram accepts. */
export const UPLOAD_PART_BYTES = 512 * 1024;
/** Accounts without Premium may send 4000 parts per file: 2000 MB. */
export const MAX_FILE_PARTS = 4000;
/** Larger files must be sent with saveBigFilePart. */
const MAX_PART_BYTES = UPLOAD_PART_BYTES * MAX_FILE_PARTS;
const BIG_FILE_BYTES = 10 * 1024 * 1024;
/** Chunks in flight at once: 4 MB, as the library's own uploader uses. */
export const UPLOAD_WORKERS = 8;
const HISTORY_PAGE = 100;
const MAX_ATTEMPTS = 5;
/** Longer waits are reported instead of slept through. */
const MAX_FLOOD_SLEEP_SECONDS = 60;

export interface StorageOptions {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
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
  { sleep = defaultSleep }: StorageOptions = {}
): StorageChannel {
  let channel: Promise<Api.Channel> | null = null;
  /** Chunks confirmed by Telegram for parts not posted yet, by resume key. */
  const resumable = new Map<string, { fileId: ReturnType<typeof helpers.generateRandomLong>; size: number; saved: Set<number> }>();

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

  const files: FileStore = {
    maxPartBytes: MAX_PART_BYTES,

    async uploadPart({ name, type, source, resumeKey, onProgress, signal }: PartUpload) {
      if (source.size <= 0 || source.size > MAX_PART_BYTES) {
        throw new AuthError("unknown", undefined, `part of ${source.size} bytes`);
      }
      const client = await connected();
      const target = await peer();
      const total = Math.ceil(source.size / UPLOAD_PART_BYTES);
      const big = source.size > BIG_FILE_BYTES;
      const chunkSize = (chunk: number) => Math.min(UPLOAD_PART_BYTES, source.size - chunk * UPLOAD_PART_BYTES);

      // Telegram keeps saved chunks for a while, so a resumed upload reuses the
      // file id and sends only the chunks it has not confirmed.
      const earlier = resumeKey ? resumable.get(resumeKey) : undefined;
      const upload = earlier?.size === source.size
        ? earlier
        : { fileId: helpers.generateRandomLong(true), size: source.size, saved: new Set<number>() };
      if (resumeKey) resumable.set(resumeKey, upload);

      /** Sends every chunk Telegram has not confirmed, four at a time. */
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
            stop.signal.throwIfAborted();
            const chunk = pending[next++];
            const offset = chunk * UPLOAD_PART_BYTES;
            const bytes = helpers.asBuffer(await source.read(offset, chunkSize(chunk)));
            let ok: boolean;
            try {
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
            }
            if (!ok) throw new AuthError("unknown", undefined, `chunk ${chunk} was not saved`);
            upload.saved.add(chunk);
            sent += bytes.length;
            onProgress?.(sent);
          }
        };
        try {
          await Promise.all(
            Array.from({ length: Math.min(UPLOAD_WORKERS, pending.length) }, () =>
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
        }
        signal?.throwIfAborted();
      };

      const post = async () => {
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
      let messageId: number;
      try {
        messageId = await post();
      } catch (error) {
        // After a long pause Telegram may have dropped saved chunks: send them all again, once.
        if (!/^FILE_PART_\d+_MISSING$/.test((error as Error).message)) throw error;
        upload.saved.clear();
        await sendChunks();
        messageId = await post();
      }
      if (resumeKey) resumable.delete(resumeKey);
      return messageId;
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

  return { log, files };
}
