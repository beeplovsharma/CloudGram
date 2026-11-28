import type { ChannelLog } from "./channelLog";

/** Bytes that can be read in pieces, so a large file never sits in memory whole. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A file picked by the user. Adapters: browser File, Tauri path. */
export interface LocalFile extends ByteSource {
  name: string;
  /** MIME type, or "" when unknown. */
  type: string;
}

export interface PartUpload {
  /** File name shown for this message in Telegram. */
  name: string;
  type: string;
  source: ByteSource;
  /**
   * Identifies this part across attempts. Uploading the same key again, from
   * the same source, sends only what earlier attempts did not.
   */
  resumeKey?: string;
  /** Called with the bytes of this part sent so far. */
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
}

/**
 * Files stored as document messages in the storage channel.
 * Adapters: Telegram client, in-memory fake for demo mode and tests.
 */
export interface FileStore {
  /** Largest number of bytes one message can hold. */
  readonly maxPartBytes: number;
  /** Uploads one part as its own message. Resolves to the message id. */
  uploadPart(part: PartUpload): Promise<number>;
  /** Removes messages, such as the parts of an upload that was cancelled. */
  deleteMessages(messageIds: number[]): Promise<void>;
}

/** The user's storage channel: the catalog log and the file messages. */
export interface StorageChannel {
  log: ChannelLog;
  files: FileStore;
}
