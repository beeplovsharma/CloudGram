/** What the drive screens need to know about a file. */
export interface DriveItem {
  id: string;
  name: string;
  /** Bytes. */
  size: number;
  /** Virtual folder: "/" for the root, otherwise "/A/B". */
  folderPath: string;
  /** Epoch milliseconds. */
  modifiedAt: number;
  /** Shown as "You" when absent. */
  owner?: string;
  /** Sent to the user by someone else; lives in their chat, not the drive. */
  shared?: boolean;
  /** For a shared file sent as part of a folder: its place in it, as "Trip/Day 1". */
  sharedFolder?: string;
  /** A file the user sent from CloudGram: the chat it's in, by id, and that chat's title. */
  sentTo?: { chat: string; title: string };
  /** Encrypted in the vault; listed only while it's unlocked. */
  vault?: boolean;
  starred?: boolean;
  trashed?: boolean;
  /** When it went to the trash, epoch milliseconds. */
  trashedAt?: number;
  /** The trashed folder it went to the trash with, by id: Trash lists it under that folder. */
  trashedDir?: string;
  /** Kept out of My Drive, Recent and search, but not deleted. */
  archived?: boolean;
  /** MIME type, or "" when unknown. */
  type?: string;
  /** The name it was uploaded with, which Telegram still shows. */
  storedName?: string;
  /** The messages holding the bytes, in order. Absent for sample files. */
  parts?: StoredPart[];
  /** A video's seek-bar previews, as one JPEG grid (see LocalFile.seekStrip). */
  strip?: StoredPart;
}

/** One message in the storage channel holding part of a file. */
export interface StoredPart {
  messageId: number;
  size: number;
}

/** A folder in the trash, as it was trashed: its files are listed inside it, not on their own. */
export interface TrashedFolder {
  id: string;
  /** Where it was, and goes back to. */
  path: string;
  name: string;
  /** Epoch milliseconds. */
  trashedAt: number;
  /** Its files still in the trash, at any depth. */
  fileCount: number;
  /** Bytes. */
  size: number;
}

export interface FolderSummary {
  path: string;
  name: string;
  /** Files in the folder and everything below it, excluding trash. */
  fileCount: number;
}

export type Section = "my-files" | "shared" | "recent" | "starred" | "vault" | "archive" | "trash";

export interface ListingRequest {
  section: Section;
  /** Folder being browsed: in "my-files", or within what was sent in "shared". */
  folder: string;
  query: string;
  /**
   * The trashed folder open in Trash, by id: its files, at any depth. Without
   * it, Trash lists files trashed on their own, beside their folders.
   */
  trashedDir?: string;
}

export interface PinnedFolder {
  path: string;
  name: string;
  badge?: number;
}

export type FileKind = "videos" | "images" | "documents" | "audio" | "archives" | "other";

export interface StorageUsage {
  usedBytes: number;
  /** Leave out when there is no quota. */
  limitBytes?: number;
  /** How the used bytes split by kind of file. */
  byKind?: { kind: FileKind; bytes: number }[];
}

export type Theme = "dark" | "light";
export type ViewMode = "list" | "grid";
