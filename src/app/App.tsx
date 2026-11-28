import { useEffect, useMemo, useSyncExternalStore } from "react";
import { buildSampleDrive } from "@/adapters/sample/sampleDrive";
import { DEMO_NOTICES } from "@/adapters/telegram/demoAuth";
import { totalBytes } from "@/core/drive/view";
import { LoginScreen } from "@/features/auth/LoginScreen";
import { DriveScreen } from "@/features/drive/DriveScreen";
import { usePreferences } from "./preferences";
import { authController, demoMode } from "./session";

type Preferences = ReturnType<typeof usePreferences>;

function Drive({ preferences }: { preferences: Preferences }) {
  // A connected drive starts empty until files can be listed and uploaded.
  const drive = useMemo(
    () => (demoMode ? buildSampleDrive(new Date()) : { items: [], folderPaths: [], pinned: [] }),
    []
  );
  return (
    <DriveScreen
      {...drive}
      storage={{ usedBytes: totalBytes(drive.items) }}
      newMenu={{
        note: demoMode
          ? "Demo mode with sample files. Uploading isn’t built yet."
          : "Uploading isn’t built yet.",
      }}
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
