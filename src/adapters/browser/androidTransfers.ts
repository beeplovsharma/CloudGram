/**
 * Tells the Android app how many transfers are running (src-tauri/android/MainActivity.kt),
 * so it keeps them at full speed while CloudGram is in the background and
 * shows their progress in a notification. Nothing happens elsewhere.
 */

interface AndroidBridge {
  transfers(count: number, text: string): void;
}

const bridge = (): AndroidBridge | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { CloudGramAndroid?: AndroidBridge }).CloudGramAndroid;

/** The Android app, which keeps transfers going in the background. */
export const keepsTransfersGoing = Boolean(bridge());

export interface TransferSummary {
  uploads: number;
  downloads: number;
  /** Bytes moved so far and in all, across every running transfer. */
  doneBytes: number;
  totalBytes: number;
}

/** "Uploading 3 files · 42%", for the notification. */
export function describeTransfers({ uploads, downloads, doneBytes, totalBytes }: TransferSummary): string {
  const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);
  const what =
    uploads && downloads
      ? `Uploading ${files(uploads)}, downloading ${files(downloads)}`
      : uploads
        ? `Uploading ${files(uploads)}`
        : `Downloading ${files(downloads)}`;
  const percent = totalBytes > 0 ? Math.min(100, Math.floor((doneBytes / totalBytes) * 100)) : 0;
  return `${what} · ${percent}%`;
}

/** Says what's running; a count of 0 lets the app rest again. */
export function reportTransfers(summary: TransferSummary): void {
  try {
    bridge()?.transfers(summary.uploads + summary.downloads, describeTransfers(summary));
  } catch {
    // The app's side is gone (the activity closing): nothing to keep going.
  }
}
