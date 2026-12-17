import type { ChannelLog } from "./channelLog";

/** Bytes that can be read in pieces, so a large file never sits in memory whole. */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Frames to a side in a seek strip (LocalFile.seekStrip). */
export const SEEK_STRIP_COLUMNS = 10;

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
  /**
   * Seek-bar previews for a video: SEEK_STRIP_COLUMNS² small frames in one
   * JPEG grid, row by row, frame i taken (i + 0.5) / count of the way in.
   * Null for anything else, or when the platform can't decode it.
   */
  seekStrip?: () => Promise<Uint8Array | null>;
  /**
   * Where the platform can open this file again after a restart, so an
   * unfinished upload carries on without the user picking it again. Opaque
   * to the core; absent where the file can't be reopened.
   */
  origin?: string;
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
  /** Sending files to the user's Telegram chats. Absent where there are none. */
  chats?: ChatDirectory;
}

/** A Telegram chat files can be sent to. */
export interface ChatTarget {
  /** Stable within a session; opaque to the core. */
  id: string;
  title: string;
  kind: "self" | "user" | "bot" | "group" | "channel";
  /** "@name", where it has one. */
  username?: string;
}

/** One stored part of a file being sent. */
export interface SendPart {
  messageId: number;
  /** The file's name in the drive. */
  name: string;
  /** Telegram shows the name the file was uploaded with; this says it changed. */
  renamed: boolean;
  /** 0-based, for files stored in several parts. */
  index: number;
  count: number;
  /**
   * Where the file sits within a shared folder, as "Trip/Day 1" (the shared
   * folder's own name first). Absent when files are sent on their own.
   */
  folder?: string;
}

/** A file someone sent to the user from their CloudGram. */
export interface ReceivedFile {
  /** Stable for the session. */
  key: string;
  name: string;
  size: number;
  /** MIME type, or "". */
  type: string;
  /** Who sent it, as Telegram names them. */
  from: string;
  /** Epoch milliseconds. */
  sentAt: number;
  /** Parts in order; their message ids work with FileStore like stored ones. */
  parts: { messageId: number; size: number }[];
  /** Its place in a folder that was sent, as "Trip/Day 1". */
  folder?: string;
}

/** A file the user sent from CloudGram, still in the chat it went to. */
export interface SentFile {
  /** Stable for the session. */
  key: string;
  name: string;
  size: number;
  /** MIME type, or "". */
  type: string;
  /** The chat it went to: its id, as ChatTarget ids are, and its title. */
  chat: string;
  to: string;
  /** Epoch milliseconds. */
  sentAt: number;
  /** Parts in order, readable through FileStore like stored ones. */
  parts: { messageId: number; size: number }[];
  /** The messages in that chat, for unsending. */
  messageIds: number[];
  /** Its place in a folder that was sent, as "Trip/Day 1". */
  folder?: string;
}

/**
 * The user's Telegram chats: sending files out of the drive, and finding
 * files other CloudGram users sent in.
 */
export interface ChatDirectory {
  /** Saved Messages first, then recent chats the user can post in. */
  recent(): Promise<ChatTarget[]>;
  /** Contacts, chats and public names matching `query`, or the account with that phone number. */
  search(query: string): Promise<ChatTarget[]>;
  /**
   * Posts stored parts into a chat, in order. They go as new messages that
   * reuse the stored documents: nothing is uploaded again, and nothing says
   * where they came from. Each is marked so the recipient's CloudGram finds it.
   */
  send(to: ChatTarget, parts: SendPart[]): Promise<void>;
  /** Files sent to the user from CloudGram, newest first. */
  received(): Promise<ReceivedFile[]>;
  /** Files the user sent from CloudGram that are still in their chats, newest first. */
  sent(): Promise<SentFile[]>;
  /** Deletes sent messages from a chat, for everyone in it. */
  unsend(chat: string, messageIds: number[]): Promise<void>;
  /** Copies received parts into the storage channel. Resolves to their new message ids, in order. */
  keep(messageIds: number[]): Promise<number[]>;
}
