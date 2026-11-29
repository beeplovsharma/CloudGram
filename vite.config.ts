import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { version } from "./package.json";

/**
 * Only this site's scripts may run, and only Telegram may be contacted. The
 * Telegram library's cryptography uses WebAssembly. Not applied in development,
 * where Vite needs inline scripts.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  // Video previews are drawn from the picked file, through a blob URL.
  "media-src 'self' blob:",
  "font-src 'self'",
  // ipc: is how the desktop app (Tauri) talks to its native side; unused on the web.
  "connect-src 'self' wss://*.web.telegram.org ipc: http://ipc.localhost",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const securityPolicy: Plugin = {
  name: "cloudgram-security-policy",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: { "http-equiv": "Content-Security-Policy", content: CONTENT_SECURITY_POLICY },
      injectTo: "head-prepend",
    },
  ],
};

export default defineConfig({
  plugins: [react(), tailwindcss(), securityPolicy],
  resolve: { alias: { "@": "/src" } },
  // Shown in About.
  define: { __APP_VERSION__: JSON.stringify(version) },
});
