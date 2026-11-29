#!/usr/bin/env node
/**
 * Lets Android users share files to CloudGram (Share → CloudGram, from a file
 * manager, gallery or any app), which then uploads them.
 *
 * The Android project is generated afresh by `tauri android init`, so after
 * it this puts CloudGram's own activity in (src-tauri/android/MainActivity.kt)
 * and adds the Share intent filters to the manifest. Safe to run again.
 *
 *   npx tauri android init && node scripts/android-share.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(root, "src-tauri/gen/android/app/src/main");
const manifestPath = join(app, "AndroidManifest.xml");
if (!existsSync(manifestPath)) {
  console.error("No Android project: run `npx tauri android init` first.");
  process.exit(1);
}

const { identifier } = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const activityPath = join(app, "java", ...identifier.split("."), "MainActivity.kt");
if (!existsSync(activityPath)) {
  console.error(`No generated activity at ${activityPath}`);
  process.exit(1);
}
const activity = readFileSync(join(root, "src-tauri/android/MainActivity.kt"), "utf8").replace("__PACKAGE__", identifier);
writeFileSync(activityPath, activity);

const MARK = "<!-- CloudGram: Share → CloudGram -->";
let manifest = readFileSync(manifestPath, "utf8");
if (!manifest.includes(MARK)) {
  const filters = `
            ${MARK}
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="*/*" />
            </intent-filter>`;
  // Into the main activity, after its launcher filter.
  const launcher = /(<category android:name="android\.intent\.category\.LAUNCHER" \/>[\s\S]*?<\/intent-filter>)/;
  if (!launcher.test(manifest)) {
    console.error("The manifest has no launcher intent filter to add Share after.");
    process.exit(1);
  }
  manifest = manifest.replace(launcher, `$1${filters}`);
  writeFileSync(manifestPath, manifest);
}

console.log("Android: Share → CloudGram added.");
