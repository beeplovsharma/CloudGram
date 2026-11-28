import { SaveCancelled, type FileSaver, type FileSink } from "@/core/ports/fileSaver";

/**
 * Files held in memory before saving are capped: browsers give a tab a few
 * gigabytes at most, and some far less.
 */
export const MEMORY_SAVE_BYTES = 2 * 1024 * 1024 * 1024;

interface SavePickerWindow {
  showSaveFilePicker?: (options: { suggestedName?: string }) => Promise<{
    createWritable(): Promise<{
      write(data: Uint8Array): Promise<void>;
      close(): Promise<void>;
      abort(): Promise<void>;
    }>;
  }>;
}

/**
 * Streams to a file the user picks, where the browser allows it (Chrome,
 * Edge), so memory use stays flat whatever the size. Elsewhere the file is
 * gathered in memory and handed to the browser's downloads when complete.
 */
export function createBrowserFileSaver(target: Window = window): FileSaver {
  const picker = (target as SavePickerWindow).showSaveFilePicker;
  if (picker) {
    return {
      maxBytes: null,
      async create(fileName) {
        let handle;
        try {
          handle = await picker.call(target, { suggestedName: fileName });
        } catch (error) {
          if ((error as Error).name === "AbortError") throw new SaveCancelled();
          throw error;
        }
        const writable = await handle.createWritable();
        return {
          write: (chunk) => writable.write(chunk),
          close: () => writable.close(),
          abort: () => writable.abort().catch(() => {}),
        };
      },
    };
  }
  return { maxBytes: MEMORY_SAVE_BYTES, create: async (fileName, _size, type) => memorySink(target.document, fileName, type) };
}

function memorySink(document: Document, fileName: string, type: string): FileSink {
  let chunks: BlobPart[] = [];
  return {
    async write(chunk) {
      chunks.push(chunk as Uint8Array<ArrayBuffer>);
    },
    async close() {
      const url = URL.createObjectURL(new Blob(chunks, { type: type || "application/octet-stream" }));
      chunks = [];
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      // The download has started by now; the browser keeps its own copy.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    async abort() {
      chunks = [];
    },
  };
}
