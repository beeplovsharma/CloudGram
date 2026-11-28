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
  starred?: boolean;
  trashed?: boolean;
}

export interface FolderSummary {
  path: string;
  name: string;
  /** Files in the folder and everything below it, excluding trash. */
  fileCount: number;
}

export type Section = "my-files" | "shared" | "recent" | "starred" | "trash";

export interface ListingRequest {
  section: Section;
  /** Folder being browsed. Only used by "my-files". */
  folder: string;
  query: string;
}

export interface PinnedFolder {
  path: string;
  name: string;
  badge?: number;
}

export interface StorageUsage {
  usedBytes: number;
  /** Leave out when there is no quota. */
  limitBytes?: number;
}

export type Theme = "dark" | "light";
export type ViewMode = "list" | "grid";
