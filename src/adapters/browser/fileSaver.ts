import { SaveCancelled, type FileSaver, type FileSink } from "@/core/ports/fileSaver";

/**
 * Files held in memory before saving are capped: browsers give a tab a few
 * gigabytes at most, and some far less.
 */
export const MEMORY_SAVE_BYTES = 2 * 1024 * 1024 * 1024;

interface WritableFileHandle {
  createWritable(): Promise<{
    write(data: Uint8Array): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

interface SavePickerWindow {
  showSaveFilePicker?: (options: { suggestedName?: string }) => Promise<WritableFileHandle>;
  showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<{
    getFileHandle(name: string, options: { create: true }): Promise<WritableFileHandle>;
  }>;
}

async function streamTo(handle: WritableFileHandle): Promise<FileSink> {
  const writable = await handle.createWritable();
  return {
    write: (chunk) => writable.write(chunk),
    close: () => writable.close(),
    abort: () => writable.abort().catch(() => {}),
  };
}

/** Runs a picker, turning the user closing it into SaveCancelled. */
async function picked<T>(pick: () => Promise<T>): Promise<T> {
  try {
    return await pick();
  } catch (error) {
    if ((error as Error).name === "AbortError") throw new SaveCancelled();
    throw error;
  }
}

/**
 * Streams to a file the user picks, where the browser allows it (Chrome,
 * Edge), so memory use stays flat whatever the size. Elsewhere the file is
 * gathered in memory and handed to the browser's downloads when complete.
 */
export function createBrowserFileSaver(target: Window = window): FileSaver {
  const { showSaveFilePicker: picker, showDirectoryPicker: folderPicker } = target as SavePickerWindow;
  if (picker) {
    return {
      maxBytes: null,
      create: async (fileName) => streamTo(await picked(() => picker.call(target, { suggestedName: fileName }))),
      ...(folderPicker && {
        async chooseFolder() {
          const folder = await picked(() => folderPicker.call(target, { mode: "readwrite" }));
          return { create: async (fileName) => streamTo(await folder.getFileHandle(fileName, { create: true })) };
        },
      }),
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
