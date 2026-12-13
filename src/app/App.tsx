import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createBrowserFileSaver } from "@/adapters/browser/fileSaver";
import { createTauriFileSaver, isTauri } from "@/adapters/browser/tauriFileSaver";
import { PLAY_IN_APP } from "@/features/drive/VideoPlayer";
import { useAppUpdates } from "./useAppUpdates";
import { usePendingTransfers, type PendingUpload } from "./pendingTransfers";
import { createMediaStreamer } from "@/adapters/browser/mediaStream";
import { openRemuxer } from "@/adapters/browser/remuxPlayback";
import { createEmbeddedSubtitles, isMatroska, type EmbeddedSubtitles } from "@/adapters/browser/embeddedSubtitles";
import { fromBrowserFile } from "@/adapters/browser/localFile";
import { receivesShares, takeSharedFiles } from "@/adapters/browser/sharedFiles";
import { keepOnlyOrigins, pickFilesToUpload, reopenFile, reopensFiles } from "@/adapters/browser/reopenFiles";
import { rememberDrop } from "@/adapters/browser/fileHandles";
import { keepsTransfersGoing, reportTransfers } from "@/adapters/browser/androidTransfers";
import type { LocalFile } from "@/core/ports/storage";
import { buildSampleDrive } from "@/adapters/sample/sampleDrive";
import { DEMO_NOTICES } from "@/adapters/telegram/demoAuth";
import { DriveController } from "@/core/drive/controller";
import type { DriveItem } from "@/core/drive/types";
import { fileKind, mediaType, ROOT, storageByKind, totalBytes } from "@/core/drive/view";
import { MAX_SUBTITLE_BYTES } from "@/core/drive/subtitles";
import { isRawPhoto, readRawPreview } from "@/core/drive/rawPreview";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { usePreferences } from "./preferences";
import { authController, demoMode, resumeStore } from "./session";

type Preferences = ReturnType<typeof usePreferences>;

/** An open Vault locks after this long without a click, tap, key or scroll. */
const VAULT_IDLE_MS = 5 * 60 * 1000;

function Drive({ preferences }: { preferences: Preferences }) {
  const sample = useMemo(
    () => (demoMode ? buildSampleDrive(new Date()) : { items: [], folderPaths: [], pinned: [] }),
    []
  );
  // One controller per sign-in: the Drive unmounts when the user logs out.
  // Demo samples are seeded in, so renaming or moving them works too.
  const drive = useMemo(() => new DriveController(authController.openStorage(), {
        seed: sample.items,
        seedFolders: sample.folderPaths,
        saver: isTauri() ? createTauriFileSaver() : createBrowserFileSaver(),
        // Uploads carry on after a reload; not in the demo, whose uploads vanish with it.
        resume: demoMode ? undefined : resumeStore,
      }), [sample]);
  const state = useSyncExternalStore(drive.subscribe, drive.getState);
  const updates = useAppUpdates();
  const pendingTransfers = usePendingTransfers(state.uploads, state.downloads);
  const { pending, resolve: resolvePending, forgetOrigins } = pendingTransfers;
  const driveLoaded = state.status === "ready";

  // Files of uploads that didn't finish are opened again where they were picked, and carry on.
  // Once at the start, files no unfinished upload needs are let go of.
  const startingPending = useRef(pending);
  useEffect(() => {
    if (!reopensFiles) return;
    keepOnlyOrigins(startingPending.current.flatMap((entry) => (entry.kind === "upload" && entry.origin ? [entry.origin] : [])));
  }, []);
  const resumeUploads = useCallback(
    async (ask: boolean) => {
      const wanted = pending.filter((entry): entry is PendingUpload & { origin: string } => entry.kind === "upload" && Boolean(entry.origin));
      const resumed: string[] = [];
      const lost: string[] = [];
      let waiting = 0;
      const byFolder = new Map<string, LocalFile[]>();
      for (const entry of wanted) {
        const file = await reopenFile(entry.origin, ask).catch(() => null);
        if (file === "ask") waiting++;
        // Gone, or changed since: a file of another size isn't the one that was uploading.
        else if (!file || file.size !== entry.size) lost.push(entry.key);
        else {
          byFolder.set(entry.folder, [...(byFolder.get(entry.folder) ?? []), file]);
          resumed.push(entry.key);
        }
      }
      for (const [folder, files] of byFolder) drive.upload(files, folder);
      resolvePending(resumed);
      forgetOrigins(lost);
      return { resumed: resumed.length, missing: lost.length, waiting };
    },
    [drive, pending, resolvePending, forgetOrigins]
  );
  // Without asking, once the drive is loaded: the desktop app's files, and those the browser already allows.
  const triedResuming = useRef(false);
  useEffect(() => {
    if (!reopensFiles || !driveLoaded || triedResuming.current) return;
    triedResuming.current = true;
    if (pending.some((entry) => entry.kind === "upload" && entry.origin)) void resumeUploads(false);
  }, [driveLoaded, pending, resumeUploads]);
  // Images, videos and audio stream from Telegram as they play.
  const media = useMemo(() => {
    const streamer = createMediaStreamer();
    /** Subtitles inside the MKV and WebM videos open now, by file id, and which URL each came with. */
    const embedded = new Map<string, EmbeddedSubtitles>();
    const embeddedByUrl = new Map<string, string>();
    /** Reads of a file, passed by its embedded subtitles on the way. */
    const reader = (item: DriveItem) => (start: number, end: number, signal?: AbortSignal) => {
      const chunks = drive.readRange(item, start, end, signal);
      return embedded.get(item.id)?.tap(start, chunks) ?? chunks;
    };
    /** RAW photos show the JPEG inside them, which browsers can decode; only it and the directories are read. */
    const previews = new Set<string>();
    const openPreview = async (item: DriveItem) => {
      const read = (offset: number, length: number) => collectBytes(drive.readRange(item, offset, offset + length), length);
      const jpeg = await readRawPreview(read, item.size);
      if (!jpeg) return null;
      const url = URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      previews.add(url);
      return url;
    };
    return {
      async open(item: DriveItem) {
        if (isRawPhoto(item.name)) return openPreview(item);
        const watch = fileKind(item) === "videos" && isMatroska(item.name, mediaType(item)) && !embedded.has(item.id);
        if (watch) {
          embedded.set(
            item.id,
            createEmbeddedSubtitles(item.size, (start, end) => collectBytes(drive.readRange(item, start, end), end - start))
          );
        }
        // Without the streaming worker (the desktop app), videos play through the app itself (VideoPlayer, remux)
        // rather than being read whole into memory first.
        const url =
          fileKind(item) === "videos" && !(await streamer.streams())
            ? `${PLAY_IN_APP}${crypto.randomUUID()}`
            : await streamer.open({ name: item.name, size: item.size, type: mediaType(item), read: reader(item) });
        if (url && watch) embeddedByUrl.set(url, item.id);
        else if (watch) {
          embedded.get(item.id)?.close();
          embedded.delete(item.id);
        }
        return url;
      },
      release(url: string) {
        if (previews.delete(url)) return URL.revokeObjectURL(url);
        streamer.close(url);
        const id = embeddedByUrl.get(url);
        if (id === undefined) return;
        embeddedByUrl.delete(url);
        embedded.get(id)?.close();
        embedded.delete(id);
      },
      embedded: (item: DriveItem) => embedded.get(item.id) ?? null,
      remux: (item: DriveItem) => openRemuxer({ size: item.size, read: reader(item) }),
      async read(item: DriveItem) {
        if (item.size > MAX_SUBTITLE_BYTES) throw new RangeError("Too large");
        return collectBytes(drive.readRange(item, 0, item.size), item.size);
      },
    };
  }, [drive]);
  useEffect(() => {
    void drive.load();
    return drive.cancelAll;
  }, [drive]);
  useEffect(() => drive.setSpeed(preferences.uploadSpeed), [drive, preferences.uploadSpeed]);
  // Android: files shared to CloudGram (Share → CloudGram) upload to My Drive, once the drive is loaded:
  // those that opened the app, and those shared while it was open, taken as it comes back to the front.
  useEffect(() => {
    if (!receivesShares || !driveLoaded) return;
    const take = () => {
      if (document.visibilityState !== "visible") return;
      void takeSharedFiles()
        .then((files) => files.length && drive.upload(files, ROOT))
        .catch((error: unknown) => console.warn("Couldn’t take shared files", error));
    };
    take();
    document.addEventListener("visibilitychange", take);
    return () => document.removeEventListener("visibilitychange", take);
  }, [drive, driveLoaded]);
  // An open Vault locks itself after a while without use, and when the app is put away for long.
  const vaultOpen = state.vault.status === "unlocked";
  useEffect(() => {
    if (!vaultOpen) return;
    let timer = setTimeout(drive.lockVault, VAULT_IDLE_MS);
    const stillHere = () => {
      clearTimeout(timer);
      timer = setTimeout(drive.lockVault, VAULT_IDLE_MS);
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, stillHere, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, stillHere);
    };
  }, [drive, vaultOpen]);
  // Closing the tab would stop transfers part way, and paused uploads can't resume after it.
  const uploading =
    state.uploads.some((t) => ["queued", "uploading", "saving", "paused"].includes(t.status)) ||
    state.downloads.some((t) => t.status === "downloading" || t.status === "queued" || t.status === "paused");
  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);
  // Android: while files move, the app keeps them at full speed in the background, with a notification.
  // Told at once when the count changes; progress at most every couple of seconds.
  const lastReport = useRef({ count: 0, at: 0 });
  useEffect(() => {
    if (!keepsTransfersGoing) return;
    const uploads = state.uploads.filter((t) => t.status === "queued" || t.status === "uploading" || t.status === "saving");
    const downloads = state.downloads.filter((t) => t.status === "queued" || t.status === "downloading");
    const count = uploads.length + downloads.length;
    const now = Date.now();
    if (count === lastReport.current.count && (count === 0 || now - lastReport.current.at < 2000)) return;
    lastReport.current = { count, at: now };
    reportTransfers({
      uploads: uploads.length,
      downloads: downloads.length,
      doneBytes: uploads.reduce((sum, t) => sum + t.sentBytes, 0) + downloads.reduce((sum, t) => sum + t.receivedBytes, 0),
      totalBytes: [...uploads, ...downloads].reduce((sum, t) => sum + t.size, 0),
    });
  }, [state.uploads, state.downloads]);
  useEffect(() => () => reportTransfers({ uploads: 0, downloads: 0, doneBytes: 0, totalBytes: 0 }), []);

  const items = state.items;
  const loadState =
    state.status === "loading"
      ? { status: "loading" as const, message: "Loading your files…" }
      : state.status === "error"
        ? { status: "error" as const, message: state.error ?? "Couldn’t load your files.", onRetry: drive.load }
        : undefined;

  return (
    <DriveScreen
      pending={
        pending.length && driveLoaded
          ? {
              items: pending,
              resolve: resolvePending,
              discard: pendingTransfers.discard,
              ...(reopensFiles && { resumeUploads: () => resumeUploads(true) }),
            }
          : undefined
      }
      appUpdate={
        updates
          ? { ...updates, available: updates.available?.version ?? null }
          : undefined
      }
      items={items}
      folderPaths={state.folders}
      trashedFolders={state.trashedFolders}
      sent={state.sent}
      pinned={sample.pinned}
      storage={{ usedBytes: totalBytes(items), byKind: storageByKind(items) }}
      newMenu={{
        note: demoMode
          ? "Demo mode: uploads stay in this tab only and vanish on reload."
          : "Files over 2000 MB are stored in several parts.",
      }}
      pickUploads={
        reopensFiles
          ? (folder) =>
              void pickFilesToUpload().then(
                (files) => files.length && drive.upload(files, folder),
                (error: unknown) => console.warn("Couldn’t pick files", error)
              )
          : undefined
      }
      noteDrop={rememberDrop}
      onUpload={(files, folder) => drive.upload(files.map((file) => fromBrowserFile(file)), folder)}
      onUploadFolder={(files, folder, emptyFolders) =>
        drive.uploadTree(files.map(({ file, path }) => ({ file: fromBrowserFile(file), path })), folder, emptyFolders)
      }
      uploads={state.uploads}
      downloads={state.downloads}
      onDownload={drive.download}
      onDownloadMany={drive.downloadMany}
      downloadBlocked={drive.canDownload}
      thumbnail={drive.thumbnail}
      media={media}
      vault={{
        status: state.vault.status,
        setUp: drive.setUpVault,
        unlock: drive.unlockVault,
        lock: drive.lockVault,
        changePassword: drive.changeVaultPassword,
        removePassword: drive.removeVaultPassword,
        upload: (files) => drive.uploadToVault(files.map((file) => fromBrowserFile(file))),
        moveIn: drive.moveToVault,
        moveOut: drive.moveOutOfVault,
      }}
      sharing={
        drive.canShare
          ? {
              recent: drive.recentChats,
              search: drive.searchChats,
              send: drive.sendToChat,
              keep: drive.keepShared,
              sendFolder: drive.sendFolderToChat,
              unshare: drive.unshare,
              unshareChat: drive.unshareChat,
              refresh: () => void drive.loadShared(),
              status: state.shared.status,
              error: state.shared.error,
            }
          : undefined
      }
      transfer={state.transfer}
      uploadSpeed={state.speed}
      onUploadSpeedChange={preferences.setUploadSpeed}
      uploadActions={{
        onPause: drive.pause,
        onResume: drive.resume,
        onCancel: drive.cancel,
        onRetry: drive.retry,
        onPauseAll: drive.pauseAll,
        onResumeAll: drive.resumeAll,
        onClearFinished: drive.clearFinished,
        onCancelDownload: drive.cancelDownload,
        onPauseDownload: drive.pauseDownload,
        onResumeDownload: drive.resumeDownload,
        onRetryDownload: drive.retryDownload,
      }}
      loadState={loadState}
      fileActions={{
        onRename: drive.rename,
        onMove: drive.move,
        onCopy: drive.copy,
        onCreateFolder: drive.createFolder,
        onRenameFolder: drive.renameFolder,
        onMoveFolder: drive.moveFolder,
        onTrash: drive.trash,
        onRestore: drive.restore,
        onArchive: drive.archive,
        onUnarchive: drive.unarchive,
        onStar: drive.star,
        onUnstar: drive.unstar,
        onDeleteForever: drive.deleteForever,
        onEmptyTrash: drive.emptyTrash,
        onRestoreFolder: drive.restoreFolder,
        onDeleteFolderForever: drive.deleteFolderForever,
        onTrashFolder: drive.trashFolder,
        onArchiveFolder: drive.archiveFolder,
        onUndoFolder: drive.undoFolder,
      }}
      onRefresh={drive.load}
      theme={preferences.theme}
      onThemeChange={preferences.setTheme}
      sidebarCollapsed={preferences.sidebarCollapsed}
      onSidebarCollapsedChange={preferences.setSidebarCollapsed}
      view={preferences.view}
      onViewChange={preferences.setView}
      onLogout={() => {
        // Another account couldn't use this one's upload progress.
        resumeStore.clear();
        void authController.logout();
      }}
    />
  );
}

/** Composition root: shows sign-in or the drive. */
export function App() {
  const preferences = usePreferences();
  const state = useSyncExternalStore(authController.subscribe, authController.getState);
  useEffect(() => {
    void authController.start();
  }, []);

  if (state.step === "ready") return <Drive preferences={preferences} />;
  return (
    <LoginScreen
      state={state}
      actions={authController}
      notice={demoMode ? DEMO_NOTICES[state.step] : undefined}
    />
  );
}

/** A read gathered into one array of bytes. */
async function collectBytes(chunks: AsyncIterable<Uint8Array>, length: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(length);
  let at = 0;
  for await (const chunk of chunks) {
    bytes.set(chunk.subarray(0, length - at), at);
    at += chunk.length;
    if (at >= length) break;
  }
  return bytes.subarray(0, Math.min(at, length));
}
