import { createBrowserSecretStore } from "@/adapters/browser/secretStore";
import { createLocalResumeStore } from "@/adapters/browser/resumeStore";
import { createDemoAuth } from "@/adapters/telegram/demoAuth";
import { AuthController, type TelegramFactory } from "@/core/auth/controller";
import { AuthError } from "@/core/ports/telegramAuth";

/** `npm run demo`: a pretend Telegram, for trying the screens. */
export const demoMode = import.meta.env.MODE === "demo";

/** Upload progress, kept so uploads carry on after a reload. Not in the demo, whose uploads vanish on reload. */
export const resumeStore = createLocalResumeStore();

const connectTelegram: TelegramFactory = async (credentials) => {
  // Loaded on demand: the Telegram library is large.
  const library = await import("@/adapters/telegram/teleprotoAuth").catch(() => {
    throw new AuthError("network");
  });
  return library.createTeleprotoAuth({
    ...credentials,
    testServers: import.meta.env.VITE_TELEGRAM_TEST_SERVERS === "true",
    resume: resumeStore,
  });
};

/** One controller, and so one Telegram connection, per page. */
export const authController = new AuthController(
  demoMode ? () => createDemoAuth() : connectTelegram,
  // Demo logins are kept apart from real ones.
  createBrowserSecretStore(demoMode ? "cloudgram-demo" : "cloudgram")
);
