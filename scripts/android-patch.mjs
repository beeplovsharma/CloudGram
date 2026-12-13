#!/usr/bin/env node
/**
 * CloudGram's own Android code, put into the project `tauri android init`
 * generates afresh each build:
 *
 * - Share → CloudGram: files shared from any app upload (MainActivity.kt).
 * - Transfers keep their speed in the background: a foreground service with
 *   a notification, wake and Wi-Fi locks (TransferService.kt).
 *
 * It copies every .kt file in src-tauri/android under the app's package and
 * adds the intent filters, permissions and service to the manifest. Safe to
 * run again.
 *
 *   npx tauri android init && node scripts/android-patch.mjs
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
const packageDir = join(app, "java", ...identifier.split("."));
if (!existsSync(join(packageDir, "MainActivity.kt"))) {
  console.error(`No generated activity in ${packageDir}`);
  process.exit(1);
}
const sources = join(root, "src-tauri/android");
for (const name of readdirSync(sources).filter((name) => name.endsWith(".kt"))) {
  writeFileSync(join(packageDir, name), readFileSync(join(sources, name), "utf8").replace("__PACKAGE__", identifier));
}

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
}

const SERVICE_MARK = "<!-- CloudGram: transfers in the background -->";
if (!manifest.includes(SERVICE_MARK)) {
  const permissions = `
    ${SERVICE_MARK}
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />`;
  const service = `
        <service
            android:name=".TransferService"
            android:foregroundServiceType="dataSync"
            android:exported="false" />
    </application>`;
  const internet = /(<uses-permission android:name="android\.permission\.INTERNET" \/>)/;
  if (!internet.test(manifest) || !manifest.includes("</application>")) {
    console.error("The manifest has no INTERNET permission or application to add the transfer service to.");
    process.exit(1);
  }
  manifest = manifest.replace(internet, `$1${permissions}`).replace(/\n\s*<\/application>/, service);
}
writeFileSync(manifestPath, manifest);

console.log("Android: Share → CloudGram and background transfers added.");
