import type { LogEntry } from "@/core/ports/channelLog";
import type { ChatTarget, ReceivedFile, SendPart, SentFile, StorageChannel } from "@/core/ports/storage";

export interface MemoryStorageOptions {
  /** Largest part; small values exercise splitting. */
  maxPartBytes?: number;
  /** Pretend upload speed, for demo mode. 0 sends instantly. */
  bytesPerSecond?: number;
  /** Files other people "sent", shown under Shared. */
  inbox?: { name: string; type: string; from: string; sentAt: number; data: Uint8Array; folder?: string }[];
}

export interface MemoryStorage extends StorageChannel {
  /** Every message in the pretend channel, by id. */
  messages: Map<number, StoredMessage>;
  /** What was sent to pretend chats, in order. */
  sent: { to: ChatTarget; part: SendPart }[];
}

/** Pretend chats to send to. */
export const DEMO_CHATS: ChatTarget[] = [
  { id: "self", title: "Saved Messages", kind: "self" },
  { id: "u1", title: "Alex Rivera", kind: "user", username: "@alex" },
  { id: "u2", title: "Sam Chen", kind: "user" },
  { id: "g1", title: "Family", kind: "group" },
];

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
  inbox = [],
}: MemoryStorageOptions = {}): MemoryStorage {
  const messages: MemoryStorage["messages"] = new Map();
  const sent: MemoryStorage["sent"] = [];
  /** Received files live in other chats: negative ids, like the real adapter. */
  const elsewhere = new Map<number, StoredMessage>();
  const received: ReceivedFile[] = inbox.map((file, index) => {
    const messageId = -(index + 1);
    elsewhere.set(messageId, { name: file.name, bytes: file.data.length, data: [file.data] });
    return {
      key: `inbox:${index}`,
      name: file.name,
      size: file.data.length,
      type: file.type,
      from: file.from,
      sentAt: file.sentAt,
      parts: [{ messageId, size: file.data.length }],
      ...(file.folder && { folder: file.folder }),
    };
  });
  /** Files sent to pretend chats, oldest first, and the ids their messages got there. */
  const outbox: SentFile[] = [];
  let nextChatMessage = 1;
  const stored = (id: number) => messages.get(id) ?? elsewhere.get(id);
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
    sent,
    chats: {
      recent: async () => DEMO_CHATS,
      async search(query) {
        const needle = query.toLowerCase();
        return DEMO_CHATS.filter((chat) => chat.title.toLowerCase().includes(needle) || chat.username?.includes(needle));
      },
      async send(to, parts) {
        for (const part of parts) {
          const original = stored(part.messageId);
          if (!original) throw new Error(`message ${part.messageId} holds no file`);
          sent.push({ to, part });
          // Each part is a message in that chat; a file's parts are sent in a row.
          const chatMessage = nextChatMessage++;
          if (part.index === 0) {
            outbox.push({
              key: `sent:${chatMessage}`,
              name: part.name,
              size: 0,
              type: "",
              chat: to.id,
              to: to.title,
              sentAt: Date.now(),
              parts: [],
              messageIds: [],
              ...(part.folder && { folder: part.folder }),
            });
          }
          const file = outbox.at(-1)!;
          file.parts.push({ messageId: part.messageId, size: original.bytes ?? 0 });
          file.size += original.bytes ?? 0;
          file.messageIds.push(chatMessage);
        }
      },
      received: async () => received,
      sent: async () => [...outbox].reverse(),
      async unsend(chat, messageIds) {
        const gone = new Set(messageIds);
        for (let i = outbox.length - 1; i >= 0; i--) {
          if (outbox[i].chat === chat && outbox[i].messageIds.some((id) => gone.has(id))) outbox.splice(i, 1);
        }
      },
      async keep(messageIds) {
        return messageIds.map((id) => {
          const original = stored(id);
          if (!original?.data) throw new Error(`message ${id} holds no file`);
          return add({ name: original.name, bytes: original.bytes, data: original.data, thumbnail: original.thumbnail });
        });
      },
    },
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
        return stored(messageId)?.thumbnail ?? null;
      },
      async *downloadPart(messageId, signal, range) {
        const data = stored(messageId)?.data;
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
