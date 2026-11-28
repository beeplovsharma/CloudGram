import type { ChannelLog } from "./channelLog";

/** Bytes that can be read in pieces, so a large file never sits in memory whole. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** `length` bytes from `offset`. */
export interface ByteRange {
  offset: number;
  length: number;
}

/** A file picked by the user. Adapters: browser File, Tauri path. */
export interface LocalFile extends ByteSource {
  name: string;
  /** MIME type, or "" when unknown. */
  type: string;
  /** A small JPEG preview, for images and videos the platform can read. */
  thumbnail?: () => Promise<Uint8Array | null>;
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
  /** A JPEG of at most 320 px a side, shown as the document's preview. */
  thumbnail?: Uint8Array;
  /** Called with the bytes of this part sent so far. */
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
}

/** How hard uploads push: more connections and chunks in flight. */
export type TransferSpeed = "standard" | "fast" | "max";

/** What the transfers are doing, to tell what limits the speed. */
export interface TransferStats {
  speed: TransferSpeed;
  chunksInFlight: number;
  chunkLimit: number;
  /** Upload connections in use, or null before the first upload. */
  connections: number | null;
  /** Recent average time per chunk, waits included; null before any. */
  chunkMs: number | null;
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
  /** Applies at once, including to uploads under way. */
  setSpeed?(speed: TransferSpeed): void;
  stats?(): TransferStats;
  /**
   * Reads one stored part, chunk by chunk and in order: all of it, or just
   * `range`, for streaming and seeking. Stops with the signal's reason when
   * it is aborted.
   */
  downloadPart(messageId: number, signal?: AbortSignal, range?: ByteRange): AsyncIterable<Uint8Array>;
  /** The preview stored with a part, as JPEG bytes, or null when it has none. */
  thumbnail?(messageId: number, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** Removes messages, such as the parts of an upload that was cancelled. */
  deleteMessages(messageIds: number[]): Promise<void>;
}

/** The user's storage channel: the catalog log and the file messages. */
export interface StorageChannel {
  log: ChannelLog;
  files: FileStore;
}
