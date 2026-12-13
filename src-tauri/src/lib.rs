//! CloudGram's desktop and mobile shell: the web app in a native window.
//! Everything runs in the web app; the shell adds native save dialogs and
//! file writing for downloads (see src/adapters/browser/tauriFileSaver.ts),
//! on Android, reading files shared to the app (shared.rs), and on desktop,
//! picking files to upload so they can be reopened after a restart (picks.rs)
//! and installing updates.

mod picks;
mod saves;
mod shared;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_opener::init())
    .manage(saves::Saves::default())
    .manage(shared::Shared::default())
    .manage(picks::Picks::default())
    .invoke_handler(tauri::generate_handler![
      saves::save_open,
      saves::save_write,
      saves::save_close,
      shared::shared_take,
      shared::shared_read,
      picks::pick_files,
      picks::picked_reopen,
      picks::picked_read,
      picks::picked_keep_only
    ])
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
