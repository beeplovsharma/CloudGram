//! Files picked to upload, in the desktop app (src/adapters/browser/pickedFiles.ts).
//!
//! They're picked through the system's dialog here rather than a web page's
//! file input, so the app knows where they are: an upload the app closed in
//! the middle of carries on after a restart without the user picking the file
//! again. Only paths picked this way can be read. They're noted in
//! `picked.json` in the app's data folder, and forgotten once no unfinished
//! upload needs them, or after 30 days.
//!
//! Reads return raw bytes: on desktop, unlike Android, they cross to the web
//! app as they are.

use std::{
  collections::HashMap,
  fs::{self, File},
  io::{Read, Seek, SeekFrom},
  path::{Path, PathBuf},
  sync::Mutex,
  time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{ipc::Response, AppHandle, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

const MAX_AGE_MS: u64 = 30 * 24 * 60 * 60 * 1000;

/// Picked paths, and when each was picked (ms since the epoch). Loaded on first use.
#[derive(Default)]
pub struct Picks(Mutex<Option<HashMap<String, u64>>>);

#[derive(Serialize)]
pub struct Picked {
  path: String,
  name: String,
  size: u64,
}

fn now_ms() -> u64 {
  SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_millis() as u64).unwrap_or(0)
}

fn noted_at<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
  Ok(app.path().app_data_dir().map_err(|error| error.to_string())?.join("picked.json"))
}

/// The noted paths, loaded once and pruned of old ones.
fn with_noted<R: Runtime, T>(
  app: &AppHandle<R>,
  picks: &Picks,
  change: impl FnOnce(&mut HashMap<String, u64>) -> (T, bool),
) -> Result<T, String> {
  let mut guard = picks.0.lock().map_err(|_| "Busy".to_string())?;
  let file = noted_at(app)?;
  let noted = guard.get_or_insert_with(|| {
    let mut noted: HashMap<String, u64> =
      fs::read_to_string(&file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    let now = now_ms();
    noted.retain(|_, at| now.saturating_sub(*at) < MAX_AGE_MS);
    noted
  });
  let (result, changed) = change(noted);
  if changed {
    if let Some(folder) = file.parent() {
      let _ = fs::create_dir_all(folder);
    }
    let text = serde_json::to_string(noted).map_err(|error| error.to_string())?;
    // Written whole, then renamed: a crash never leaves half a list.
    let partial = file.with_extension("json.part");
    fs::write(&partial, text).and_then(|_| fs::rename(&partial, &file)).map_err(|error| error.to_string())?;
  }
  Ok(result)
}

fn describe(path: &Path) -> Option<Picked> {
  let metadata = fs::metadata(path).ok()?;
  if !metadata.is_file() {
    return None;
  }
  Some(Picked {
    path: path.to_string_lossy().into_owned(),
    name: path.file_name()?.to_string_lossy().into_owned(),
    size: metadata.len(),
  })
}

/// Asks for files to upload. Empty when the user closes the dialog.
#[tauri::command]
pub async fn pick_files<R: Runtime>(app: AppHandle<R>, picks: State<'_, Picks>) -> Result<Vec<Picked>, String> {
  let Some(chosen) = app.dialog().file().blocking_pick_files() else {
    return Ok(Vec::new());
  };
  let picked: Vec<Picked> = chosen
    .into_iter()
    .filter_map(|path| path.into_path().ok())
    .filter_map(|path| describe(&path))
    .collect();
  let now = now_ms();
  with_noted(&app, &picks, |noted| {
    for file in &picked {
      noted.insert(file.path.clone(), now);
    }
    ((), !picked.is_empty())
  })?;
  Ok(picked)
}

/// A file picked before, if it's still there; null otherwise.
#[tauri::command]
pub async fn picked_reopen<R: Runtime>(app: AppHandle<R>, picks: State<'_, Picks>, path: String) -> Result<Option<Picked>, String> {
  let known = with_noted(&app, &picks, |noted| (noted.contains_key(&path), false))?;
  Ok(if known { describe(Path::new(&path)) } else { None })
}

/// Up to `length` bytes of a picked file from `offset`.
#[tauri::command]
pub async fn picked_read<R: Runtime>(
  app: AppHandle<R>,
  picks: State<'_, Picks>,
  path: String,
  offset: u64,
  length: usize,
) -> Result<Response, String> {
  if !with_noted(&app, &picks, |noted| (noted.contains_key(&path), false))? {
    return Err("Not a picked file".into());
  }
  let mut file = File::open(&path).map_err(|error| error.to_string())?;
  file.seek(SeekFrom::Start(offset)).map_err(|error| error.to_string())?;
  let mut bytes = Vec::with_capacity(length.min(16 << 20));
  file.take(length as u64).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
  Ok(Response::new(bytes))
}

/// Forgets every picked path but these: the files of uploads that didn't finish.
#[tauri::command]
pub async fn picked_keep_only<R: Runtime>(app: AppHandle<R>, picks: State<'_, Picks>, paths: Vec<String>) -> Result<(), String> {
  with_noted(&app, &picks, |noted| {
    let before = noted.len();
    noted.retain(|path, _| paths.contains(path));
    ((), noted.len() != before)
  })
}
