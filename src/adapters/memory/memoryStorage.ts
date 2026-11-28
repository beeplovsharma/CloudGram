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
      async uploadPart({ name, source, onProgress, signal }) {
        const step = 256 * 1024;
        let sent = 0;
        while (sent < source.size) {
          signal?.throwIfAborted();
          const length = Math.min(step, source.size - sent);
          await source.read(sent, length);
          sent += length;
          if (bytesPerSecond > 0) await tick((length / bytesPerSecond) * 1000);
          onProgress?.(sent);
        }
        signal?.throwIfAborted();
        return add({ name, bytes: source.size });
      },
      async deleteMessages(ids) {
        ids.forEach((id) => messages.delete(id));
      },
    },
  };
}
