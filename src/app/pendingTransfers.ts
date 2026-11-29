/**
 * Transfers that were still going when the app closed: remembered in this
 * browser (or app) while they run, and offered again on the next start.
 *
 * Vault transfers are left out: their names must not sit in storage unencrypted.
 * Progress isn't kept, as a restarted transfer begins again from the start:
 * a download from Telegram, an upload from the file picked again.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DownloadTask, UploadTask } from "@/core/drive/controller";

export interface PendingUpload {
  kind: "upload";
  key: string;
  name: string;
  size: number;
  folder: string;
}

export interface PendingDownload {
  kind: "download";
  key: string;
  fileId: string;
  name: string;
  size: number;
}

export type PendingTransfer = PendingUpload | PendingDownload;

const STORAGE_KEY = "cloudgram.pendingTransfers";
const UPLOADING = new Set(["queued", "uploading", "saving", "paused"]);
const DOWNLOADING = new Set(["queued", "downloading", "paused"]);

function read(): PendingTransfer[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (entry): entry is PendingTransfer =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.key === "string" &&
        typeof entry.name === "string" &&
        typeof entry.size === "number" &&
        ((entry.kind === "upload" && typeof entry.folder === "string") ||
          (entry.kind === "download" && typeof entry.fileId === "string"))
    );
  } catch {
    return [];
  }
}

function write(list: PendingTransfer[]): void {
  try {
    if (list.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: nothing is offered next time.
  }
}

export function uploadKey(folder: string, name: string, size: number): string {
  return `u:${folder}\u0000${name}\u0000${size}`;
}

export interface PendingTransfers {
  /** What was still going when the app last closed, not yet resumed or discarded. */
  pending: PendingTransfer[];
  /** These were taken care of (restarted): stop offering them. */
  resolve: (keys: string[]) => void;
  /** Forget them all. */
  discard: () => void;
}

export function usePendingTransfers(uploads: readonly UploadTask[], downloads: readonly DownloadTask[]): PendingTransfers {
  // Read once, before this session's own transfers are written over it.
  const [pending, setPending] = useState<PendingTransfer[]>(read);

  const running = useMemo<PendingTransfer[]>(
    () => [
      ...uploads
        .filter((task) => UPLOADING.has(task.status) && !task.vault)
        .map((task): PendingUpload => ({
          kind: "upload",
          key: uploadKey(task.folder, task.name, task.size),
          name: task.name,
          size: task.size,
          folder: task.folder,
        })),
      ...downloads
        .filter((task) => DOWNLOADING.has(task.status) && !task.vault)
        .map((task): PendingDownload => ({
          kind: "download",
          key: `d:${task.fileId}`,
          fileId: task.fileId,
          name: task.name,
          size: task.size,
        })),
    ],
    [uploads, downloads]
  );
  // Only which transfers run matters, not their progress: written when that changes.
  const runningKey = running.map((entry) => entry.key).join("\n");

  useEffect(() => {
    const seen = new Set<string>();
    const all = [...running, ...pending].filter((entry) => !seen.has(entry.key) && seen.add(entry.key));
    write(all);
  }, [runningKey, pending]);

  const resolve = useCallback((keys: string[]) => {
    const done = new Set(keys);
    setPending((current) => current.filter((entry) => !done.has(entry.key)));
  }, []);
  const discard = useCallback(() => setPending([]), []);

  return { pending, resolve, discard };
}
