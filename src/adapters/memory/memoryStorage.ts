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
  messages: Map<number, { text?: string; name?: string; bytes?: number }>;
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
  const resumable = new Map<string, { size: number; sent: number }>();
  const add = (message: { text?: string; name?: string; bytes?: number }) => {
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
      async uploadPart({ name, source, resumeKey, onProgress, signal }) {
        const step = 256 * 1024;
        const earlier = resumeKey ? resumable.get(resumeKey) : undefined;
        const progress = earlier?.size === source.size ? earlier : { size: source.size, sent: 0 };
        if (resumeKey) resumable.set(resumeKey, progress);
        let sent = progress.sent;
        onProgress?.(sent);
        while (sent < source.size) {
          signal?.throwIfAborted();
          const length = Math.min(step, source.size - sent);
          await source.read(sent, length);
          if (bytesPerSecond > 0) await tick((length / bytesPerSecond) * 1000);
          signal?.throwIfAborted();
          sent += length;
          progress.sent = sent;
          onProgress?.(sent);
        }
        signal?.throwIfAborted();
        if (resumeKey) resumable.delete(resumeKey);
        return add({ name, bytes: source.size });
      },
      async deleteMessages(ids) {
        ids.forEach((id) => messages.delete(id));
      },
    },
  };
}
