import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createBrowserFileSaver } from "@/adapters/browser/fileSaver";
import { createMediaStreamer } from "@/adapters/browser/mediaStream";
import { fromBrowserFile } from "@/adapters/browser/localFile";
import { buildSampleDrive } from "@/adapters/sample/sampleDrive";
import { DEMO_NOTICES } from "@/adapters/telegram/demoAuth";
import { DriveController } from "@/core/drive/controller";
import type { DriveItem } from "@/core/drive/types";
import { mediaType, storageByKind, totalBytes } from "@/core/drive/view";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { usePreferences } from "./preferences";
import { authController, demoMode } from "./session";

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
        saver: createBrowserFileSaver(),
      }), [sample]);
  const state = useSyncExternalStore(drive.subscribe, drive.getState);
  // Images, videos and audio stream from Telegram as they play.
  const media = useMemo(() => {
    const streamer = createMediaStreamer();
    return {
      open: (item: DriveItem) =>
        streamer.open({
          name: item.name,
          size: item.size,
          type: mediaType(item),
          read: (start, end, signal) => drive.readRange(item, start, end, signal),
        }),
      release: streamer.close,
    };
  }, [drive]);
  useEffect(() => {
    void drive.load();
    return drive.cancelAll;
  }, [drive]);
  useEffect(() => drive.setSpeed(preferences.uploadSpeed), [drive, preferences.uploadSpeed]);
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

  const items = state.items;
  const loadState =
    state.status === "loading"
      ? { status: "loading" as const, message: "Loading your files…" }
      : state.status === "error"
        ? { status: "error" as const, message: state.error ?? "Couldn’t load your files.", onRetry: drive.load }
        : undefined;

  return (
    <DriveScreen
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
      onUpload={(files, folder) => drive.upload(files.map(fromBrowserFile), folder)}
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
        upload: (files) => drive.uploadToVault(files.map(fromBrowserFile)),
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
      onLogout={authController.logout}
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
