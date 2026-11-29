//! CloudGram's desktop and mobile shell: the web app in a native window.
//! Everything runs in the web app; the shell adds native save dialogs and
//! file writing for downloads (see src/adapters/browser/tauriFileSaver.ts), and
//! on desktop, installing updates.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .setup(|app| {
      // Updates, on desktop: the app checks the latest GitHub release (see src/adapters/browser/appUpdater.ts).
      #[cfg(desktop)]
      {
        app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
        app.handle().plugin(tauri_plugin_process::init())?;
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
