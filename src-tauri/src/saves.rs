//! Writing downloads to disk, chunk by chunk, for the web app
//! (src/adapters/browser/tauriFileSaver.ts).
//!
//! The fs plugin's own `write` takes bytes, which on Android cross from the
//! webview as a JSON array of numbers (Android's webview can't send a request
//! body to the app), so a 512 KB chunk becomes some 2 MB of text to build and
//! parse: downloads crawled at around 1 MB/s. These commands take each chunk
//! as base64 text instead, a third larger than the bytes and quick to decode.
//!
//! Only files the user picked can be opened: content:// URIs come from the
//! system's save dialog, and paths must be in the scope that dialog granted.

use std::{
  collections::HashMap,
  fs::File,
  io::Write,
  str::FromStr,
  sync::{
    atomic::{AtomicU32, Ordering},
    Mutex,
  },
};

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

#[derive(Default)]
pub struct Saves {
  next: AtomicU32,
  files: Mutex<HashMap<u32, File>>,
}

/// Opens (creating or emptying) a file the user chose to save to. Returns its id.
#[tauri::command]
pub fn save_open<R: Runtime>(app: AppHandle<R>, saves: State<'_, Saves>, path: String) -> Result<u32, String> {
  let target = FilePath::from_str(&path).map_err(|_| "Not a path".to_string())?;
  match &target {
    FilePath::Url(url) if url.scheme() == "content" => {}
    FilePath::Url(url) if url.scheme() == "file" => {
      let local = url.to_file_path().map_err(|_| "Not a file".to_string())?;
      if !app.fs_scope().is_allowed(&local) {
        return Err("Not a place chosen to save to".into());
      }
    }
    FilePath::Path(local) => {
      if !app.fs_scope().is_allowed(local) {
        return Err("Not a place chosen to save to".into());
      }
    }
    FilePath::Url(_) => return Err("Not a file".into()),
  }
  let mut options = OpenOptions::new();
  options.write(true).create(true).truncate(true);
  let file = app.fs().open(target, options).map_err(|error| error.to_string())?;
  let id = saves.next.fetch_add(1, Ordering::Relaxed);
  saves.files.lock().map_err(|_| "Busy".to_string())?.insert(id, file);
  Ok(id)
}

/// Appends a chunk, given as base64.
#[tauri::command]
pub fn save_write(saves: State<'_, Saves>, id: u32, data: String) -> Result<(), String> {
  let bytes = STANDARD.decode(data).map_err(|error| error.to_string())?;
  let mut files = saves.files.lock().map_err(|_| "Busy".to_string())?;
  let file = files.get_mut(&id).ok_or("Not open")?;
  file.write_all(&bytes).map_err(|error| error.to_string())
}

/// Finishes the file.
#[tauri::command]
pub fn save_close(saves: State<'_, Saves>, id: u32) -> Result<(), String> {
  let file = saves.files.lock().map_err(|_| "Busy".to_string())?.remove(&id);
  match file {
    Some(mut file) => file.flush().and_then(|_| file.sync_all()).map_err(|error| error.to_string()),
    None => Ok(()),
  }
}
