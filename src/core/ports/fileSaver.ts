/** One download being written, chunk by chunk and in order. */
export interface FileSink {
  write(chunk: Uint8Array): Promise<void>;
  /** Finish the file. */
  close(): Promise<void>;
  /** Discard whatever was written. */
  abort(): Promise<void>;
}

/** Adapters: disk (Tauri), save-to-disk picker or in-memory fallback (web). */
export interface FileSaver {
  /** Largest file this platform can save, or null when it streams to disk. */
  readonly maxBytes: number | null;
  /**
   * Starts a file. Call it straight from the user's click: a save dialog may
   * need one. Rejects with SaveCancelled when the user closes that dialog.
   */
  create(fileName: string, size: number, type: string): Promise<FileSink>;
  /**
   * Asks once for a folder to save several files into, where the platform can.
   * Call it straight from the user's click. Rejects with SaveCancelled.
   */
  chooseFolder?(): Promise<FolderTarget>;
}

/** A folder the user chose; each file is created in it without asking again. */
export interface FolderTarget {
  create(fileName: string, size: number, type: string): Promise<FileSink>;
}

/** The user chose not to save the file. */
export class SaveCancelled extends Error {
  constructor() {
    super("Save cancelled");
    this.name = "SaveCancelled";
  }
}
