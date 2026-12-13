<div align="center">

<img src="src-tauri/icon-source/icon-desktop.png" width="128" alt="CloudGram icon">

# CloudGram

**Unlimited storage. Your Telegram. Your rules.**

A personal cloud drive built on Telegram. No server overhead, no monthly fees, just seamless and secure file storage.

[![Web](https://img.shields.io/badge/Web-any%20modern%20browser-0EA5E9?style=for-the-badge&logo=googlechrome&logoColor=white)](#web)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon%20%2B%20Intel-111111?style=for-the-badge&logo=apple&logoColor=white)](#macos)
[![Windows](https://img.shields.io/badge/Windows-10%2B-0078D4?style=for-the-badge&logo=windows&logoColor=white)](#windows)
[![Linux](https://img.shields.io/badge/Linux-x86__64-FCC624?style=for-the-badge&logo=linux&logoColor=black)](#linux)
[![Android](https://img.shields.io/badge/Android-preview-3DDC84?style=for-the-badge&logo=android&logoColor=white)](#android)
<br>
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Tauri](https://img.shields.io/badge/Tauri-v2-FFC131?style=for-the-badge&logo=tauri&logoColor=black)](https://tauri.app)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF?style=for-the-badge&logo=vite&logoColor=white)](https://vite.dev)
[![Release](https://img.shields.io/github/v/release/beeplovsharma/CloudGram?include_prereleases&style=for-the-badge&logo=github&color=1F883D)](https://github.com/beeplovsharma/CloudGram/releases)
[![Stars](https://img.shields.io/github/stars/beeplovsharma/CloudGram?style=for-the-badge&logo=github&color=1F883D)](https://github.com/beeplovsharma/CloudGram/stargazers)

[Features](#-features) •
[Screenshots](#-screenshots) •
[Install](#-install) •
[Getting started](#-getting-started) •
[How it works](#%EF%B8%8F-how-it-works) •
[Security](#-security-and-privacy) •
[FAQ](#-faq) •
[Development](#%EF%B8%8F-development)

</div>

---

## 💡 Why CloudGram?

Telegram gives every account unlimited cloud storage, but its chats were never
built to be a file manager. CloudGram turns a private Telegram channel into a
real drive, with folders, search, previews, streaming, sharing and an
encrypted vault.

- **Your account, your data.** Files live in a channel in *your* Telegram
  account. There is no CloudGram server, no CloudGram account, and nothing to
  pay for.
- **Every device sees the same drive.** The folder tree is stored in the
  channel too, so signing in anywhere brings everything back.
- **Big files just work.** Files over Telegram's 2 GB limit (4 GB with
  Premium) are split on upload and joined again on download and playback.

## ✨ Features

**Drive**
- Folders with drag and drop, **folder upload** (keeps the tree), move, copy, rename and bulk actions
- **Starred**, **Recent**, **Archive** and a **Trash** that restores whole folders
- Instant search, list and grid views, previews for images and videos
- Storage breakdown by type: videos, images, documents, archives

**Streaming and playback**
- Videos and music **stream straight from Telegram**: they start at once and seek instantly, split files included
- **Subtitles**: picks up files beside the video (`Movie.en.srt`), reads subtitles **built into MKV files**, or loads one from your device. SRT, WebVTT and ASS/SSA, with adjustable size, colour, background and timing
- **Audio tracks**: switch language or commentary tracks, in every browser
- **Speed** from 0.25× to 4×, full screen, keyboard shortcuts

**Privacy**
- **Vault**: a password-protected space where files are encrypted (AES-256-GCM) *before* they leave your device
- Your Telegram session is stored encrypted on your device, and the web build runs under a strict content security policy

**Sharing**
- **Send files or whole folders** to any Telegram chat, group or channel
- **Shared with me**: files people send you from CloudGram, ready to add to your drive
- **Shared by me**: everyone you've shared with, and **unshare** with one tap

**Transfers**
- Parallel uploads with automatic speed tuning, pause and resume
- Downloads write straight to disk as they arrive (desktop app, Chrome and Edge), so even 20 GB files use almost no memory
- **Pick up where you left off**: transfers still running when the app closed or the page reloaded are offered again on the next start. Pick the same files again and each upload **carries on from where it stopped**, back in its folder; downloads restart in one tap
- **Share to CloudGram** on Android: share files from any file manager, gallery or app and they start uploading to My Drive

**Everywhere**
- **Apps** for macOS, Windows, Linux and Android (preview), plus any modern browser
- **Automatic updates** on desktop: the app offers each new version and installs it in one click, checked against a signing key built into the app
- **Phone-ready**: tap and hold to select, ⋮ menus, a floating + button, swipe between photos; installable as an app from the browser
- Dark and light themes, sign-in by phone number or **QR code**
- **About** in the sidebar: the version, who makes CloudGram, the source code and where to report a problem

## 📸 Screenshots

<div align="center">
<img src=".github/screenshots/desktop-dark.png" width="49%" alt="My Drive, dark theme">
<img src=".github/screenshots/desktop-light.png" width="49%" alt="My Drive, light theme">
<br><br>
<img src=".github/screenshots/player.png" width="98.5%" alt="Video player with subtitles and its settings menu">
<br><br>
<img src=".github/screenshots/phone-drive.png" width="24%" alt="My Drive on a phone">
<img src=".github/screenshots/phone-select.png" width="24%" alt="Selecting files on a phone">
</div>

## 📥 Downloads

Latest release: [**v0.1.0**](https://github.com/beeplovsharma/CloudGram/releases/tag/v0.1.0) · Pre-compiled installers for macOS, Windows, Linux and Android:

| OS | Package Format | Direct Download | Architecture / Compatibility | Size (MB) |
| :--- | :--- | :--- | :--- | ---: |
| **Windows** | Setup installer (`.exe`) | [**CloudGram_0.1.0_x64-setup.exe**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_x64-setup.exe) | x64, Windows 10 / 11 | 4.6 |
| **Windows** | MSI package (`.msi`) | [**CloudGram_0.1.0_x64_en-US.msi**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_x64_en-US.msi) | x64, Windows 10 / 11 | 6.2 |
| **macOS** | Universal disk image (`.dmg`) | [**CloudGram_0.1.0_universal.dmg**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_universal.dmg) | Apple Silicon and Intel x64 | 12.5 |
| **Linux** | AppImage (`.AppImage`) | [**CloudGram_0.1.0_amd64.AppImage**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_amd64.AppImage) | Portable, x86_64 | 85.7 |
| **Linux** | Debian / Ubuntu (`.deb`) | [**CloudGram_0.1.0_amd64.deb**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_amd64.deb) | x86_64 / amd64 | 7.8 |
| **Linux** | Fedora / openSUSE (`.rpm`) | [**CloudGram-0.1.0-1.x86_64.rpm**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram-0.1.0-1.x86_64.rpm) | x86_64 / amd64 | 7.8 |
| **Android** | APK (`.apk`) | [**CloudGram_0.1.0_android.apk**](https://github.com/beeplovsharma/CloudGram/releases/download/v0.1.0/CloudGram_0.1.0_android.apk) | Android 7+ · Preview | 50.7 |
| **iOS** | Not available | — | Planned | — |

Desktop installers are not code-signed. This release has no signed updater
artifacts, so download future desktop versions from the releases page.

The web app runs in Chrome, Edge, Safari and Firefox; see [Web](#web) for
local setup and hosting instructions.

### Web

```bash
git clone https://github.com/beeplovsharma/CloudGram.git
cd CloudGram
npm install
npm run dev          # http://localhost:5173
```

To host it, run `npm run build` and serve the `dist/` folder from any static
host over HTTPS. There is no backend to deploy.

### Building the apps yourself

Open the downloaded `.dmg` and drag CloudGram into Applications. To build it
yourself, run `npm run app:build` on macOS; the app and `.dmg` land in
`src-tauri/target/release/bundle/`.

The app isn't signed with an Apple Developer ID yet, so macOS blocks it the
first time. Right-click it and choose **Open**, or clear the quarantine flag
once:

```bash
xattr -dr com.apple.quarantine /Applications/CloudGram.app
```

### Windows

Run the downloaded `-setup.exe` or `.msi`. Until the app is signed, SmartScreen
may say *"Windows protected your PC"*: choose **More info → Run anyway**.

### Linux

Choose the package for your distribution:

- **AppImage:** `chmod +x CloudGram_*.AppImage`, then run it.
- **Debian / Ubuntu:** `sudo apt install ./CloudGram_*_amd64.deb`
- **Fedora / openSUSE:** `sudo dnf install ./CloudGram-*.x86_64.rpm`

To build the Windows or Linux app yourself, install [Rust](https://rustup.rs)
and [Tauri's prerequisites](https://tauri.app/start/prerequisites/), then run
`npm install` and `npm run app:build` on the target system. Installers are
written to `src-tauri/target/release/bundle/`.

### Android

Download the `.apk` to your phone and open it. Android may ask you to allow
installing apps from your browser or file manager. The Android app is a preview.

### Releases

To produce signed updater files, set `TAURI_SIGNING_PRIVATE_KEY` (the key's
contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, or use your own key from
`npx tauri signer generate` and put its public key in
`src-tauri/tauri.conf.json`. The release workflow needs these as repository
Actions secrets; without the private key it still builds installers but skips
updater artifacts. Every platform at once is built by
[`.github/workflows/release.yml`](.github/workflows/release.yml): push a tag
such as `v0.1.0` and it makes a draft release with all the installers.

## 🚀 Getting started

1. **Get your Telegram API ID and hash.** Sign in at
   [my.telegram.org](https://my.telegram.org), open **API development tools**,
   and create an app (any name). Copy the **api_id** and **api_hash**. They
   are yours alone and stay on your device.
2. **Open CloudGram and enter them.**
3. **Sign in** with your phone number and the code Telegram sends you, or
   scan the **QR code** from Telegram on your phone. If you have two-step
   verification, enter that password too.
4. **Allow the storage channel.** CloudGram creates a private channel called
   **CloudGram Storage** in your account (or finds it, if you used CloudGram
   before). That's your drive.

Want a look first? `npm run demo` starts a pretend Telegram. Use API ID
`12345`, hash `0123456789abcdef0123456789abcdef`, any phone number and code
`12345`.

## ⚙️ How it works

```
 ┌───────────────────────┐   MTProto over      ┌──────────────────────────────┐
 │ CloudGram             │   WebSocket (TLS)   │ Your Telegram account        │
 │ (browser or app)      │ ◄─────────────────► │                              │
 │                       │                     │  "CloudGram Storage" channel │
 │  drive, player, vault │                     │   ├─ file messages (parts)   │
 └───────────────────────┘                     │   └─ catalog log messages    │
                                               └──────────────────────────────┘
```

- **Talks to Telegram directly.** The app speaks Telegram's own protocol from
  your browser or desktop app, signed in as you. Nothing passes through any
  other server.
- **Files are messages.** Each upload is a document in your private channel.
  Large files go up as several parts and come back as one.
- **The drive is a log.** Folders, names, stars, trash and the rest are short
  text messages appended to the same channel (`cloudgram/1 {"op":"add",…}`).
  Replaying them rebuilds the drive on any device, and changes never rewrite
  what's there.
- **Streaming** answers the player's byte-range requests by fetching just
  those bytes from Telegram, so a 10 GB film starts in a moment.

The full tour, with where each piece lives in the code, is in
[docs/how-it-works.md](docs/how-it-works.md).

## 🔐 Security and privacy

- **No server.** CloudGram has no backend and collects nothing. Your files,
  folder tree and settings stay in your Telegram account and on your device.
- **Your session** is encrypted with a key that never leaves your device
  (WebCrypto, stored as non-extractable). In the macOS app, macOS keeps that
  key's master key in your Keychain.
- **The Vault** encrypts files on your device with AES-256-GCM before upload.
  Its key is derived from your password (PBKDF2-SHA256, 600,000 rounds) and
  the password is never stored anywhere.
- **Outside the Vault**, files are protected the way all Telegram cloud chats
  are: encrypted in transit and on Telegram's servers, but not end-to-end.
  Put anything sensitive in the Vault.
- **The web build** only allows its own scripts and only connects to
  Telegram, enforced by a content security policy.
- **The desktop app** may only open save dialogs and write files where you
  chose to save them.

## ⌨️ Keyboard shortcuts

In the video player:

| Key | Action |
| :--- | :--- |
| <kbd>Space</kbd> / <kbd>K</kbd> | Play / pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Back / forward 5 s |
| <kbd>J</kbd> / <kbd>L</kbd> | Back / forward 10 s |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume |
| <kbd>M</kbd> | Mute |
| <kbd>F</kbd> | Full screen |
| <kbd>C</kbd> | Subtitles on / off |
| <kbd>&lt;</kbd> / <kbd>&gt;</kbd> | Slower / faster |

## ❓ FAQ

<details>
<summary><b>Is the storage really unlimited?</b></summary>
<br>
Telegram doesn't cap the total size of what you keep in your cloud chats.
Each message holds up to 2 GB (4 GB with Premium), and CloudGram splits
bigger files across several. Telegram can still limit unusual use, so keep
copies of anything irreplaceable elsewhere too.
</details>

<details>
<summary><b>What happens if I delete the "CloudGram Storage" channel?</b></summary>
<br>
Your files go with it. The channel <i>is</i> the drive.
</details>

<details>
<summary><b>macOS asks for my password for "CloudGram WebCrypto Master Key". Why?</b></summary>
<br>
That's the key protecting your saved Telegram session. Enter your Mac password
and choose <b>Always Allow</b>. Unsigned builds may ask again after each update;
signed releases ask once.
</details>

<details>
<summary><b>Why is Download greyed out with "Too large" in Safari or Firefox?</b></summary>
<br>
Those browsers can't write a download to disk as it arrives, so the whole file
has to fit in memory first, which caps it at 2 GB. Use the desktop app, Chrome or
Edge for bigger files.
</details>

<details>
<summary><b>Some audio tracks are greyed out in the player.</b></summary>
<br>
The browser can't decode that format. AAC, MP3, Opus and FLAC play everywhere.
Dolby Digital (AC-3/E-AC-3) mostly plays only in Safari and Edge, and DTS and
TrueHD play nowhere. Download the file to play those tracks in another app.
</details>

<details>
<summary><b>How do updates work?</b></summary>
<br>
The desktop apps check GitHub for a newer release a few seconds after starting
and every few hours, or when you click <b>Check for updates</b> at the bottom of
the sidebar. When there's one, a card offers it; <b>Update and restart</b>
downloads it, checks its signature, installs it and reopens the app. Linux
updates itself when installed as the AppImage; the <code>.deb</code> and <code>.rpm</code>
update by installing the new package. Android updates by installing the new APK.
</details>

<details>
<summary><b>Do people I share with need CloudGram?</b></summary>
<br>
No. Shared files arrive as ordinary Telegram messages they can open in any
Telegram app. If they use CloudGram, the files also show up under
<b>Shared with me</b>.
</details>

## 🛠️ Development

```bash
npm install
npm run dev        # web app, real Telegram       → http://localhost:5173
npm run demo       # web app, pretend Telegram
npm test           # unit tests (Vitest)
npm run build      # production web build         → dist/
npm run app:dev    # desktop app with live reload (needs Rust)
npm run app:build  # desktop installer for this OS
```

The Android project is generated, not kept in the repo. After
`npx tauri android init`, run `node scripts/android-patch.mjs` to add
CloudGram's own Android code: Share → CloudGram, and transfers that keep their
speed in the background (CI does this too).

CI builds every app for a version tag. To build only some, run the Release
workflow by hand and tick them, or push to a `ci/…` branch with the apps in the
first line of the commit message: `[android]`, `[macos]`, `[windows]`, `[linux]`
or `[desktop]` (all three computers). A first line naming none builds them all.

```
src/core/       pure logic and interfaces: no React, no Telegram
src/adapters/   Telegram, browser and desktop implementations of those interfaces
src/features/   screens and components
src/app/        startup and preferences; picks the adapters
src-tauri/      the native shell for desktop and mobile (Tauri)
src-tauri/android/  CloudGram's own Android activity (Share → CloudGram)
scripts/        build helpers, such as adding Share to the generated Android project
docs/           how it all works
```

`src/core` never imports from outside itself, and a test enforces it. To
swap the Telegram library or add a platform, write a new adapter.

## 🗺️ Roadmap

- [x] Desktop and Android builds for every release, in CI
- [x] Share files to CloudGram from other Android apps
- [ ] Signed and notarized macOS and Windows releases
- [ ] iOS app, and a phone-tuned Android app
- [ ] Catalog snapshots, so a large drive opens without replaying its whole history
- [ ] Live updates from other devices without reloading

## 🤝 Contributing

Issues and pull requests are welcome. Run `npm test` and `npm run build`
before opening one, and keep `src/core` free of UI and Telegram code.

## 👤 Author

CloudGram is made by **Beeplov Sharma** ([@beeplovsharma](https://github.com/beeplovsharma)).
If it's useful to you, a ⭐ on the repo helps others find it. Found a bug or
have an idea? [Open an issue](https://github.com/beeplovsharma/CloudGram/issues/new).

## 🙏 Credits

The approach was informed by studying
[senapati484/teledrive](https://github.com/senapati484/teledrive) (GPL-3.0).
No code is copied from it. Built on [teleproto](https://www.npmjs.com/package/teleproto),
[Mediabunny](https://mediabunny.dev), [Radix UI](https://www.radix-ui.com),
[Motion](https://motion.dev), [Lucide](https://lucide.dev) and
[Tauri](https://tauri.app).

<div align="center">
<br>
<sub>CloudGram uses the Telegram API. It isn't affiliated with or endorsed by Telegram.</sub>
</div>
