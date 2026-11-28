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
  create(fileName: string, size: number): Promise<FileSink>;
}
