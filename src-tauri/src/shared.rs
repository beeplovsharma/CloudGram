//! Files shared to CloudGram from other apps, on Android: a file manager's or
//! gallery's Share → CloudGram. The web app uploads them to My Drive
//! (src/adapters/browser/sharedFiles.ts).
//!
//! The activity (src-tauri/android/MainActivity.kt) notes each share as a small
//! JSON file in the cache's `shared/` folder: the URI the sharing app granted
//! us, with the file's name, size and type. `shared_take` hands those over
//! once, and `shared_read` reads a file a chunk at a time, as base64 for the
//! same reason as the saves (see saves.rs). Files are read where they are,
//! not copied, unless their size is unknown or they can't seek.
//!
//! Only files that were shared can be read: the web app reads them by the id
//! given here, never by path.

use std::{
  collections::HashMap,
  fs::{self, File},
  io::{self, Read, Seek, SeekFrom},
  path::{Path, PathBuf},
  str::FromStr,
  sync::{
    atomic::{AtomicU32, Ordering},
    Mutex,
  },
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

#[derive(Default)]
pub struct Shared {
  next: AtomicU32,
  files: Mutex<HashMap<u32, FilePath>>,
  /// Held while shares are taken, so two takes never hand over the same ones.
  /// True once the last run's copies are cleared.
  taking: Mutex<bool>,
}

/// One file, as the activity noted it.
#[derive(Deserialize)]
struct Noted {
  uri: String,
  name: Option<String>,
  /// Absent or negative when the sharing app didn't say.
  size: Option<i64>,
  #[serde(rename = "type")]
  mime: Option<String>,
}

#[derive(Serialize)]
pub struct SharedFile {
  id: u32,
  name: String,
  size: u64,
  #[serde(rename = "type")]
  mime: String,
}

fn open<R: Runtime>(app: &AppHandle<R>, path: &FilePath) -> io::Result<File> {
  let mut options = OpenOptions::new();
  options.read(true);
  app.fs().open(path.clone(), options)
}

fn cache<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
  app.path().app_cache_dir().map_err(|error| error.to_string())
}

/// The whole file copied into the cache, for files whose size isn't known or that can't seek.
fn copy<R: Runtime>(app: &AppHandle<R>, path: &FilePath, id: u32) -> io::Result<(PathBuf, u64)> {
  let copies = cache(app).map_err(io::Error::other)?.join("shared-copies");
  fs::create_dir_all(&copies)?;
  let target = copies.join(id.to_string());
  let size = io::copy(&mut open(app, path)?, &mut File::create(&target)?)?;
  Ok((target, size))
}

fn take_one<R: Runtime>(app: &AppHandle<R>, id: u32, noted: Noted) -> Result<(FilePath, SharedFile), String> {
  let path = match FilePath::from_str(&noted.uri).map_err(|_| "Not a path".to_string())? {
    // Text shared as a file (the activity writes it to the cache), or an older app's file:// URI.
    FilePath::Url(url) if url.scheme() == "file" => FilePath::Path(url.to_file_path().map_err(|_| "Not a file".to_string())?),
    other => other,
  };
  let name = noted
    .name
    .map(|name| name.replace(['/', '\\'], "_"))
    .filter(|name| !name.trim().is_empty())
    .unwrap_or_else(|| "Shared file".into());
  let mime = noted.mime.unwrap_or_default();
  let (path, size) = match noted.size {
    Some(size) if size >= 0 => (path, size as u64),
    _ => {
      let (copied, size) = copy(app, &path, id).map_err(|error| error.to_string())?;
      (FilePath::Path(copied), size)
    }
  };
  Ok((path, SharedFile { id, name, size, mime }))
}

/// The files shared since the last take, oldest first. Each is handed over once.
#[tauri::command]
pub async fn shared_take<R: Runtime>(app: AppHandle<R>, shared: State<'_, Shared>) -> Result<Vec<SharedFile>, String> {
  let cache = cache(&app)?;
  let mut cleared = shared.taking.lock().map_err(|_| "Busy".to_string())?;
  if !*cleared {
    // Copies made for the last run's uploads: those uploads are over.
    let _ = fs::remove_dir_all(cache.join("shared-copies"));
    *cleared = true;
  }
  let Ok(entries) = fs::read_dir(cache.join("shared")) else {
    return Ok(Vec::new());
  };
  // Named by the time they were shared, so sorting keeps their order.
  let mut notes: Vec<PathBuf> = entries
    .filter_map(|entry| entry.ok().map(|entry| entry.path()))
    .filter(|path| path.extension().is_some_and(|extension| extension == "json"))
    .collect();
  notes.sort();

  let mut taken = Vec::new();
  for note in notes {
    let text = fs::read_to_string(&note);
    let _ = fs::remove_file(&note);
    let Ok(noted) = text.map_err(|error| error.to_string()).and_then(|text| {
      serde_json::from_str::<Vec<Noted>>(&text).map_err(|error| error.to_string())
    }) else {
      log::warn!("Skipped an unreadable share: {}", note.display());
      continue;
    };
    for entry in noted {
      let id = shared.next.fetch_add(1, Ordering::Relaxed);
      match take_one(&app, id, entry) {
        Ok((path, file)) => {
          shared.files.lock().map_err(|_| "Busy".to_string())?.insert(id, path);
          taken.push(file);
        }
        Err(error) => log::warn!("Skipped a shared file: {error}"),
      }
    }
  }
  Ok(taken)
}

fn read_at(file: &mut File, offset: u64, length: usize) -> io::Result<Vec<u8>> {
  file.seek(SeekFrom::Start(offset))?;
  let mut bytes = Vec::with_capacity(length.min(16 << 20));
  file.take(length as u64).read_to_end(&mut bytes)?;
  Ok(bytes)
}

/// Up to `length` bytes of a shared file from `offset`, as base64.
#[tauri::command]
pub async fn shared_read<R: Runtime>(
  app: AppHandle<R>,
  shared: State<'_, Shared>,
  id: u32,
  offset: u64,
  length: usize,
) -> Result<String, String> {
  let path = shared.files.lock().map_err(|_| "Busy".to_string())?.get(&id).cloned().ok_or("Not a shared file")?;
  let mut file = open(&app, &path).map_err(|error| error.to_string())?;
  let bytes = match read_at(&mut file, offset, length) {
    Ok(bytes) => bytes,
    // Some apps share a stream that can't seek: read from a copy instead.
    Err(_) if !matches!(path, FilePath::Path(ref local) if is_copy(local)) => {
      let (copied, _) = copy(&app, &path, id).map_err(|error| error.to_string())?;
      let mut file = File::open(&copied).map_err(|error| error.to_string())?;
      shared.files.lock().map_err(|_| "Busy".to_string())?.insert(id, FilePath::Path(copied));
      read_at(&mut file, offset, length).map_err(|error| error.to_string())?
    }
    Err(error) => return Err(error.to_string()),
  };
  Ok(STANDARD.encode(bytes))
}

fn is_copy(path: &Path) -> bool {
  path.parent().and_then(Path::file_name).is_some_and(|name| name == "shared-copies")
}
