# CloudGram

A personal cloud drive that stores files in your own Telegram channel. Web app first.

**Status:** sign-in, listing, uploading and downloading are built.

## Run

    npm install
    npm run dev      # http://localhost:5173
    npm test
    npm run build

`npm run dev` uses real Telegram. Each user enters their own API ID and hash
(from [my.telegram.org](https://my.telegram.org)) in the app.

`npm run demo` uses a pretend Telegram: API ID `12345`, hash
`0123456789abcdef0123456789abcdef`, code `12345`. A number ending in `00` also
asks for the password `demo`.

## Desktop and mobile apps (Tauri)

The same app ships as a native app with [Tauri 2](https://tauri.app)
(`src-tauri/`): the web build in the system's webview, plus a native save
dialog and disk writes for downloads.

    npm run app:dev      # a desktop window on the dev server
    npm run app:build    # this OS's installer, in src-tauri/target/release/bundle

Each desktop installer is built on its own OS (macOS: `.app` and `.dmg`;
Windows: `.msi`/`.exe`; Linux: `.deb`/`.AppImage`/`.rpm`), or for all three in
CI with `tauri-action`. Needs Rust; on Linux, the WebKitGTK packages listed in
Tauri's prerequisites.

Android (`npx tauri android init`, then `npx tauri android dev` / `build`)
needs Android Studio with its SDK and NDK, a JDK, and Rust's Android targets
(through `rustup`). iOS (`npx tauri ios init`) needs a Mac with full Xcode
and, to publish, an Apple Developer account.

What differs from the browser:

- **Downloads** (`src/adapters/browser/tauriFileSaver.ts`) go through the
  system's save dialog and are written to disk as they arrive: any size, flat
  memory. Folders of downloads go into a folder chosen once.
- **Videos** play through the app (`remuxPlayback.ts`, Media Source
  Extensions) from the start, since the webview has no service worker to
  stream through. Images and songs are read into memory.
- **Icons** (`src-tauri/icons/`): desktop ones come from
  `src-tauri/icon-source/icon-desktop.svg`, a rounded square on Apple's macOS
  grid; phone ones from `public/icon-full.svg`, full-bleed, since iOS and
  Android round the corners themselves. To redo them, render each SVG to a
  1024 px PNG (in `icon-source/`), run `npx tauri icon` on the desktop one,
  then again on the phone one with `-o` elsewhere and copy its `android/` and
  `ios/` folders over.
- The window and its permissions (`src-tauri/capabilities/default.json`):
  save and open dialogs, and writing only where the user chose to save.

## Sign-in

    API ID ─► phone ─► code ─► password (if set) ─► allow storage channel ─► My Drive
                └────── QR code ──────┘

- The flow is in `src/core/auth/controller.ts`; the Telegram calls are in
  `src/adapters/telegram/`.
- Logging out ends the session and keeps the API ID. "Change API ID" removes it.
- The session and API hash are stored encrypted in IndexedDB. A malicious script on the site
  could still use it, so production builds set a strict content security policy.
  Do not add third-party scripts.
- Not supported: setting up a Telegram login email, and creating new accounts.

## Files

Everything lives in the storage channel, so any device signed in to the
account sees the same drive.

- **Catalog:** an append-only log of text messages, one per change, such as
  `cloudgram/1 {"op":"add","id":…,"name":…,"parts":[{"msg":7,"size":…}]}`.
  Replaying the log gives the drive (`src/core/drive/catalog.ts`). Entries are
  never edited, so a change costs one message however large the library is.
  Other messages and unknown operations are skipped.
- **Rename, move, copy:** each is one more catalog entry (`rename`, `move`,
  `copy`). A copy points at the same Telegram messages as its original, so it
  is instant and takes no extra space. Right-click a file, a folder, or empty
  space for these actions, for uploading and for downloading.
- **Folders:** `mkdir` makes one, so empty folders persist. `mvdir` renames or
  moves a folder with everything in it, in one entry however many files it
  holds. Not every entry is safe to apply twice (replaying a folder rename
  after a later upload into the old name would move that file too), so the
  catalog remembers which messages it wrote itself and skips them when it
  reads the log again.
- **Trash, archive, delete:** each is a catalog entry naming up to 60 files
  (`trash`, `restore`, `archive`, `unarchive`, `delete`). Trashed and archived
  files only get a flag: they leave My Drive, Recent and search, and show in
  Trash or Archive, where a search covers just that section. Archiving keeps
  a file out of the way without deleting it. Delete forever (or Empty trash)
  writes the `delete` entry first, then deletes the file's Telegram messages,
  except those a copy still uses. A file whose messages were gone but that
  still listed would be broken, while unlisted messages only waste space.
  Trashing, restoring and archiving can be undone from the notice that
  follows; deleting forever asks first.
- **Starred:** Add to Starred (from a file's menu or a selection) records a
  `star` entry, Remove a `unstar`, batched like trash; starred files show a
  gold star and are listed under Starred. Copies start unstarred, and starring
  can be undone from the notice.
- **Vault:** files encrypted on the device before they reach Telegram
  (`src/core/drive/vaultCrypto.ts`, Web Crypto only). The password, stretched
  with PBKDF2-SHA256 (600,000 rounds), unwraps a random vault key; the vault
  key seals each file's details (name, type, size, its own random key); each
  file key encrypts the file with AES-256-GCM in chunks that come out at
  512 KB, the nonce being the chunk index and the last chunk marked, so a file
  can't be reordered or cut short unnoticed. Telegram sees only ciphertext
  named `vault-<id>.bin`, with no thumbnail; the catalog holds only sealed
  details (`vault`, `vadd`, `vset` entries). Changing the password re-wraps
  the vault key and nothing else; removing it (an `unvault` entry) turns an
  empty vault off. **A forgotten password can't be reset: the
  files are gone.** Moving a file in or out stores it again, encrypted or
  decrypted, through the upload queue (so it can pause and resume), and
  deletes the original only once the copy is saved. Vault files open, play
  and download decrypted on the fly. The vault locks after 5 minutes without
  a click, tap, key or scroll, or on Lock; locking forgets the keys and clears
  vault names from the screen, transfers included. Vault files stay out of
  My Drive, search and the storage totals.
- **Folders** are paths, not stored objects, so trashing or archiving one
  acts on every file in it, at any depth, then removes the folder with an
  `rmdir` entry (which forgets folders made with New folder). Restoring the
  files brings their folders back, since files keep their paths; Undo also
  brings back empty subfolders. A folder whose files are all trashed or
  archived no longer shows, and its name can be used again.
  In Trash, a trashed folder shows as one folder, not as all its files: its
  trash entries and its `rmdir` carry one id (`dir`, `trash`). Open it to see
  its files, or Restore it (files and empty folders back where they were) or
  Delete it forever; Empty trash takes folders too. Search in Trash still
  finds files inside trashed folders.
- **Selecting:** click a file to select it (media also opens), ⌘/Ctrl+click
  to add or remove one, Shift+click for a range, or drag on empty space to
  draw a box (it scrolls the list near the edges; hold ⌘, Ctrl or Shift to add
  to the selection). ⌘A/Ctrl+A selects everything in view, Delete trashes the
  selection, Esc clears it. The header turns into a bar of actions for the
  selection, the same ones its right-click menu offers. Dragging a selected
  file moves the whole selection. Downloading several files asks once for a
  folder (Chrome, Edge) and saves them into it one after another, renaming
  clashes to `name (1).ext`; other browsers download each file.
- **Sharing:** right-click a file (or a selection) and choose Send to…, then
  pick a recent chat, search by name or @username, or type a phone number
  with its country code (found if their privacy settings allow it). Each part
  is posted again as a new message reusing the stored document, so it's
  instant at any size, nothing is uploaded, and no "forwarded from" header
  reveals the storage channel. Every message ends with `#CloudGram`, plus a
  first line naming the file when it was renamed (Telegram keeps the upload
  name) or split (`name · part 1 of 3`). The recipient gets the file in
  Telegram either way; if they use CloudGram, it searches all their chats for
  that tag (`messages.searchGlobal`) and lists what others sent under
  Shared, joining split files back together and skipping incomplete ones.
  There they can open, play and download it, or Add to My Drive, which posts
  the document into their own storage channel and catalogs it. Shared files
  don't count towards storage. Anyone can see the tag in the chat, and
  removing the message from the chat removes it from their Shared.
- **Shared by me:** Shared has two tabs. Shared by me comes from the same
  `#CloudGram` search, keeping the messages the user sent: one card per
  person or chat (Saved Messages included) with how many files are still
  there. Open one to see, open or download those files. Unshare (a file, a
  selection, or Unshare all for a chat) deletes the messages from that chat
  for everyone (`messages.deleteMessages` with `revoke`, or
  `channels.deleteMessages`). A copy the recipient already added to their own
  drive is in their channel and stays theirs. Nothing about sending is stored
  in the catalog, so the list is the same on every device and drops anything
  deleted in Telegram itself.
- **Sharing folders:** a folder's Send to… sends every file in it and its
  folders (not archived or trashed ones), each with its name on the first
  line and its place on a second, `📁 Trip/Day 1`. Shared shows that place
  under each file, and Add to My Drive puts the files back in the same
  folders inside the target. Older versions see the files without folders.
- **Phones and touch:** below 640 px the list drops its columns and shows
  size, date and owner under each name, New becomes a round + button
  floating at the bottom right, menus open as a sheet along the bottom, and
  the selection bar and transfers panel sit at the bottom, clear of the home
  indicator. Each file and folder has a ⋮ button for its menu (on touch
  screens). Tap and hold a file to select it; each tap then adds or removes
  a file. Folders open their menu on a held finger. The selection box and
  dragging are for a mouse or pen only, so a finger scrolls and holds as
  expected. The viewer changes file
  with a sideways swipe. Text fields use 16 px type on phones, as iOS zooms
  into smaller ones, and hover effects apply only where there is a pointer.
- **iPhone:** Add to Home Screen gives a CloudGram icon and opens full
  screen, without Safari's bars (`public/manifest.webmanifest`,
  `apple-touch-icon.png`). The status bar and Safari's toolbar take the
  theme's colour (`theme-color`, updated on switching theme). The page doesn't
  rubber-band, double-tap doesn't zoom (pinch still does), text doesn't
  inflate in landscape, and dialogs open near the top so the keyboard doesn't
  cover them. A long-press cancels its own touch end, since the mouse events
  and click that follow would close the menu and select the file beneath.
- **Drag and drop:** drag a file or folder onto a folder card or a breadcrumb
  to move it there. Files dragged in from the computer upload into the folder
  they're dropped on, or into the open folder when dropped elsewhere.
- **Uploads:** the bytes are sent first, as document messages, and then one
  catalog entry names them. A file that hasn't been named in the catalog isn't
  in the drive, so if an upload fails or is cancelled, the parts it already
  sent are deleted (`src/core/drive/controller.ts`).
- **Folder uploads:** New > Upload folder (or a folder's menu, or dropping a
  folder) uploads it with its tree: every folder is made first with `mkdir`,
  empty ones included when dropped, and an existing folder of the same name
  is added to (`uploadTree`, `src/features/drive/folderUpload.ts`). In the
  Vault, which has no folders, only the files go in.
- **Large files:** an account without Premium can send 2000 MB per message
  (4000 parts of 512 KB). Larger files are split into `name.001`, `name.002`,
  and so on. Chunks are read from disk only when sent, 8 in flight over the library's dedicated upload connections, so memory
  use stays flat. The library's own `uploadFile` would read a browser file
  into memory whole (`src/adapters/telegram/teleprotoStorage.ts`).
- **Pause and resume:** pausing keeps every part already stored and, within
  the current part, every 512 KB chunk Telegram confirmed. Resuming sends only
  the rest. If Telegram has dropped stored chunks after a long pause
  (`FILE_PART_n_MISSING`), the part is sent again once. A failed upload
  resumes the same way when retried. Cancelling, or clearing a failed upload
  from the list, deletes what it stored. Paused uploads are lost when the tab
  closes.
- Each upload shows its speed (averaged over the last 5 s) and time left.
- **Speed:** three files upload at once and share one limit on chunks in
  flight, so parallel files fill idle gaps rather than overloading the
  connections. The limit has three levels:

  | Level    | Upload connections                          | Chunks in flight |
  | -------- | ------------------------------------------- | ---------------- |
  | Standard | library default (4–8, as the official apps) | 8 (4 MB)         |
  | Fast     | 8                                           | 16 (8 MB)        |
  | Max      | 16                                          | 32 (16 MB)       |

  **Auto** (the default) picks the level by trying it
  (`src/core/drive/autoSpeed.ts`). Every 8 s of uploading it steps up a
  level, and keeps it only if throughput rose by 15% or more; otherwise it
  steps back and waits a minute before trying again. If chunks average over
  4 s, Telegram is throttling (it does for accounts without Premium), so Auto
  drops to Standard. The speed dropdown in the upload panel's corner can fix a
  level instead, and shows chunks in flight, connections and time per chunk.
- Pausing one upload starts the next queued one. Short Telegram rate limits (up to 60 s) are
  waited out; longer ones fail the upload, and it can be retried. Closing the
  tab mid-upload asks for confirmation.
- **Downloads:** right-click a file and choose Download. The parts are read
  in order and written into one file, so a file split on upload comes back
  whole. Each part's message is fetched afresh first (the file reference in
  it expires), then streamed with the library's `iterDownload`, which uses
  its download connections and follows the file to its data center.
  In Chrome and Edge, the file streams straight to the place the user picks
  (`showSaveFilePicker`), so size doesn't matter. Other browsers gather the
  file in memory and then save it, so they're capped at 2 GB
  (`src/adapters/browser/fileSaver.ts`). Downloads show in the transfers
  panel with speed and time left. Pausing stops reading but keeps the file
  open; resuming asks Telegram only for the bytes after the last one written,
  so nothing is fetched twice. Pause all and Resume all cover downloads too.
  A paused download is lost when the tab closes, which asks first. A failed
  one restarts from the beginning when retried.
- **Previews:** when an image or video is uploaded, the browser draws a JPEG
  of at most 320 px (a frame a second in, for video) and sends it as the
  document's thumbnail (`src/adapters/browser/thumbnail.ts`). Files the
  browser can't decode, such as HEIC in most browsers, get none. Previews load
  as files scroll into view: messages are looked up 100 at a time and
  previews downloaded 4 at a time, then kept for the session. Images uploaded
  earlier show a preview only if Telegram made one itself.
- **Playing media:** clicking an image, video or song opens it in a viewer;
  arrow keys step through the files in view. It streams rather than
  downloading first: a service worker (`public/stream-sw.js`) answers the
  player's byte-range requests by asking the page, which fetches just that
  range from Telegram, across split parts, and hands it back a chunk at a time
  as the player reads (`src/adapters/browser/mediaStream.ts`). Playback starts
  at once, seeking fetches only what's needed, and memory stays flat. Where
  the worker isn't running (after a hard reload, in some private windows),
  files up to 200 MB are read into memory instead. Formats the browser can't
  play, such as most MKV or HEIC, offer a download.
- **Video player** (`src/features/drive/VideoPlayer.tsx`): its own controls,
  along the bottom and kept in full screen.
  - Subtitles: a file beside the video with the same name ("Movie.srt",
    "Movie.en.srt") comes on by itself, in the viewer's language when there
    are several. Other subtitle files in the same folder are listed too (the
    only one comes on by itself). Text subtitles inside MKV and WebM files
    (SRT, ASS/SSA, WebVTT, zlib-compressed or not) are read from the bytes the
    player streams anyway (`src/core/drive/mkvSubtitles.ts`,
    `src/adapters/browser/embeddedSubtitles.ts`). As soon as the video opens,
    the file's index (Cues) says where every subtitle is, and each is fetched
    on its own, a few KB at a time (small reads ask Telegram for small
    pieces), nearest the viewer first, so the whole track is ready within
    moments. Files without such an index get their subtitles from the bytes
    the player streams, as the film loads. A forced track comes on by itself.
    Picture subtitles (PGS, VobSub) can't be shown. Tracks inside MP4 files
    are listed where the browser exposes them (Safari). A file from the
    device can be picked or dropped on the video.
    SRT, WebVTT and ASS/SSA are read (`src/core/drive/subtitles.ts`), as UTF-8,
    UTF-16 or Western European. Size, colour, background and timing
    (±0.25 s steps) can be changed.
  - Audio tracks: Safari switches them itself. Elsewhere the file's tracks are
    read in the background (`src/adapters/browser/remuxPlayback.ts`, with
    Mediabunny, loaded only when a video opens); picking another track
    replays the video from the same spot through Media Source Extensions:
    the picture and that track are copied, not re-encoded, into fragmented
    MP4 about a minute ahead of playback. The browser must support each
    codec: AAC, MP3, Opus and FLAC play nearly everywhere; Dolby Digital
    (AC-3/E-AC-3) only in Safari and Edge on some systems; DTS and TrueHD
    nowhere. Those are listed but can't be picked. The same path plays files
    the browser can't open itself, such as MKV in Firefox or Safari.
  - The video fills the viewer; the title bar and arrows show with the
    controls.
  - Speed from 0.25× to 4×: presets or a slider.
  - Speed, volume and subtitle style are remembered in this browser.
  - Keys: Space/K play, ←/→ 5 s, J/L 10 s, ↑/↓ volume, M mute, F full
    screen, C subtitles, `<`/`>` speed. In a video, the arrows seek; the
    on-screen arrows still change file.
- Demo mode keeps uploads in memory until the page reloads.

## Layout

    src/app/        startup and preferences; chooses the adapters
    src/core/       pure logic and interfaces: no React, no Telegram
    src/features/   screens
    src/adapters/   implementations of what the core needs
    src-tauri/      the native shell for desktop and mobile (Tauri)

`src/core/__tests__/boundaries.test.ts` fails if core code imports anything
outside `src/core`. To swap Telegram libraries or add a platform, write a new
adapter.

## Next

1. Resuming downloads, and downloading a whole folder.
2. Catalog snapshots, so startup doesn't replay the whole log. Today it pages
   through the channel's full history, file messages included.
3. A trashed folder shown as one item in the Trash rather than as its files;
   starring folders.
4. Picking up changes from other devices without a reload.

## Reference

The approach was informed by studying
[senapati484/teledrive](https://github.com/senapati484/teledrive) (GPL-3.0).
No code is copied from it. Copying its code would put this project under
GPL-3.0.
