import type { LogEntry } from "@/core/ports/channelLog";
import type { StorageChannel } from "@/core/ports/storage";

export interface MemoryStorageOptions {
  /** Largest part; small values exercise splitting. */
  maxPartBytes?: number;
  /** Pretend upload speed, for demo mode. 0 sends instantly. */
  bytesPerSecond?: number;
}

export interface MemoryStorage extends StorageChannel {
  /** Every message in the pretend channel, by id. */
  messages: Map<number, StoredMessage>;
}

interface StoredMessage {
  text?: string;
  name?: string;
  bytes?: number;
  /** The file's contents, kept so it can be downloaded again. */
  data?: Uint8Array[];
  thumbnail?: Uint8Array;
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A storage channel kept in memory: for demo mode and tests. Nothing persists. */
export function createMemoryStorage({
  maxPartBytes = 2000 * 1024 * 1024,
  bytesPerSecond = 0,
}: MemoryStorageOptions = {}): MemoryStorage {
  const messages: MemoryStorage["messages"] = new Map();
  let nextId = 1;
  /** Bytes already sent for parts not finished yet, by resume key. */
  const resumable = new Map<string, { size: number; sent: number; data: Uint8Array[] }>();
  const add = (message: StoredMessage) => {
    const id = nextId++;
    messages.set(id, message);
    return id;
  };

  return {
    messages,
    log: {
      append: async (text) => add({ text }),
      async *readAfter(messageId) {
        const entries: LogEntry[] = [];
        for (const [id, message] of messages) {
          if (id > messageId && message.text !== undefined) entries.push({ messageId: id, text: message.text });
        }
        yield* entries;
      },
    },
    files: {
      maxPartBytes,
      async uploadPart({ name, source, resumeKey, thumbnail, onProgress, signal }) {
        const step = 256 * 1024;
        const earlier = resumeKey ? resumable.get(resumeKey) : undefined;
        const progress = earlier?.size === source.size ? earlier : { size: source.size, sent: 0, data: [] };
        if (resumeKey) resumable.set(resumeKey, progress);
        let sent = progress.sent;
        onProgress?.(sent);
        while (sent < source.size) {
          signal?.throwIfAborted();
          const length = Math.min(step, source.size - sent);
          const chunk = await source.read(sent, length);
          if (bytesPerSecond > 0) await tick((length / bytesPerSecond) * 1000);
          signal?.throwIfAborted();
          sent += length;
          progress.data.push(chunk);
          progress.sent = sent;
          onProgress?.(sent);
        }
        signal?.throwIfAborted();
        if (resumeKey) resumable.delete(resumeKey);
        return add({ name, bytes: source.size, data: progress.data, thumbnail });
      },
      async thumbnail(messageId) {
        return messages.get(messageId)?.thumbnail ?? null;
      },
      async *downloadPart(messageId, signal, range) {
        const data = messages.get(messageId)?.data;
        if (!data) throw new Error(`message ${messageId} holds no file`);
        const from = range?.offset ?? 0;
        const to = range ? from + range.length : Infinity;
        let at = 0;
        for (const chunk of data) {
          const start = Math.max(from - at, 0);
          const end = Math.min(to - at, chunk.length);
          at += chunk.length;
          if (end <= start) {
            if (at >= to) return;
            continue;
          }
          signal?.throwIfAborted();
          if (bytesPerSecond > 0) await tick(((end - start) / bytesPerSecond) * 1000);
          signal?.throwIfAborted();
          yield chunk.subarray(start, end);
          if (at >= to) return;
        }
      },
      async deleteMessages(ids) {
        ids.forEach((id) => messages.delete(id));
      },
    },
  };
}
