export interface LogEntry {
  /** Assigned by Telegram. Defines the order every device applies changes in. */
  messageId: number;
  text: string;
}

/**
 * The storage channel seen as an append-only log of catalog changes.
 * Entries are never edited, so the cost of a change does not grow with the
 * size of the library. Adapters: Telegram client, in-memory fake for tests.
 */
export interface ChannelLog {
  append(text: string): Promise<number>;
  /** Entries newer than `messageId`, oldest first. */
  readAfter(messageId: number): AsyncIterable<LogEntry>;
}
