import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fromBrowserFile } from "@/adapters/browser/localFile";
import { buildSampleDrive } from "@/adapters/sample/sampleDrive";
import { DEMO_NOTICES } from "@/adapters/telegram/demoAuth";
import { DriveController } from "@/core/drive/controller";
import { totalBytes } from "@/core/drive/view";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { usePreferences } from "./preferences";
import { authController, demoMode } from "./session";

type Preferences = ReturnType<typeof usePreferences>;

function Drive({ preferences }: { preferences: Preferences }) {
  // One controller per sign-in: the Drive unmounts when the user logs out.
  const drive = useMemo(() => new DriveController(authController.openStorage()), []);
  const state = useSyncExternalStore(drive.subscribe, drive.getState);
  const sample = useMemo(
    () => (demoMode ? buildSampleDrive(new Date()) : { items: [], folderPaths: [], pinned: [] }),
    []
  );
  useEffect(() => {
    void drive.load();
    return drive.cancelAll;
  }, [drive]);
  useEffect(() => drive.setSpeed(preferences.uploadSpeed), [drive, preferences.uploadSpeed]);
  // Closing the tab would stop uploads part way, and paused ones can't resume after it.
  const uploading = state.uploads.some((t) => ["queued", "uploading", "saving", "paused"].includes(t.status));
  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  const items = useMemo(() => [...sample.items, ...state.items], [sample.items, state.items]);
  const loadState =
    state.status === "loading"
      ? { status: "loading" as const, message: "Loading your files…" }
      : state.status === "error"
        ? { status: "error" as const, message: state.error ?? "Couldn’t load your files.", onRetry: drive.load }
        : undefined;

  return (
    <DriveScreen
      items={items}
      folderPaths={sample.folderPaths}
      pinned={sample.pinned}
      storage={{ usedBytes: totalBytes(items) }}
      newMenu={{
        note: demoMode
          ? "Demo mode: uploads stay in this tab only and vanish on reload."
          : "Files over 2000 MB are stored in several parts.",
      }}
      onUpload={(files, folder) => drive.upload(files.map(fromBrowserFile), folder)}
      uploads={state.uploads}
      transfer={state.transfer}
      uploadSpeed={preferences.uploadSpeed}
      onUploadSpeedChange={preferences.setUploadSpeed}
      uploadActions={{
        onPause: drive.pause,
        onResume: drive.resume,
        onCancel: drive.cancel,
        onRetry: drive.retry,
        onPauseAll: drive.pauseAll,
        onResumeAll: drive.resumeAll,
        onClearFinished: drive.clearFinished,
      }}
      loadState={loadState}
      theme={preferences.theme}
      onThemeChange={preferences.setTheme}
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
