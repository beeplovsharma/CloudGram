import { AuthError, type SentCode, type SignInResult, type TelegramAuth } from "@/core/ports/telegramAuth";
import type { AuthStep } from "@/core/auth/controller";
import type { StorageChannel } from "@/core/ports/storage";
import { createMemoryStorage } from "@/adapters/memory/memoryStorage";

export const DEMO_CODE = "12345";
export const DEMO_PASSWORD = "demo";
export const DEMO_API_HASH = "0123456789abcdef0123456789abcdef";

/** What to tell the user on each step while no real Telegram is connected. */
export const DEMO_NOTICES: Partial<Record<AuthStep, string>> = {
  credentials: `Demo mode: use 12345 as the API ID and ${DEMO_API_HASH} as the hash.`,
  phone: "Demo mode: nothing is sent to Telegram. Use any number. End it with 00 to see the password step.",
  code: `Demo mode: the code is ${DEMO_CODE}.`,
  password: `Demo mode: the password is “${DEMO_PASSWORD}”.`,
  qr: "Demo mode: don’t scan this. It signs in by itself after a few seconds.",
  consent: "Demo mode: no channel is created.",
};

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    });
  });
}

/** A pretend Telegram, so every screen can be tried without credentials. */
export function createDemoAuth({ delayMs = 500, qrScanMs = 6000 } = {}): TelegramAuth {
  let session = "";
  let passwordNeeded = false;
  let storage: StorageChannel | undefined;
  const finish = () => {
    session = "demo-session";
  };

  return {
    async resume(saved) {
      await pause(delayMs);
      session = saved === "demo-session" ? saved : "";
      return session !== "";
    },
    async sendCode(phone): Promise<SentCode> {
      await pause(delayMs);
      passwordNeeded = phone.endsWith("00");
      return { delivery: "app", length: DEMO_CODE.length };
    },
    async signIn(code): Promise<SignInResult> {
      await pause(delayMs);
      if (code !== DEMO_CODE) throw new AuthError("invalid-code");
      if (passwordNeeded) return "password-needed";
      finish();
      return "signed-in";
    },
    async checkPassword(password) {
      await pause(delayMs);
      if (password !== DEMO_PASSWORD) throw new AuthError("invalid-password");
      finish();
    },
    async signInWithQr(onLink, signal) {
      onLink("tg://login?token=demo-token-not-real");
      await pause(qrScanMs, signal);
      finish();
      return "signed-in";
    },
    async ensureStorageChannel() {
      await pause(delayMs);
      return "demo-channel";
    },
    // Uploads look real but last only until the page reloads.
    openStorage: () =>
      (storage ??= createMemoryStorage({
        bytesPerSecond: 8 * 1024 * 1024,
        // One file "sent" by a pretend contact, so Shared has something to show.
        inbox: [
          {
            name: "Trip itinerary.txt",
            type: "text/plain",
            from: "Alex Rivera",
            sentAt: Date.now() - 3 * 60 * 60 * 1000,
            data: new TextEncoder().encode("Day 1: Lisbon\nDay 2: Sintra\nDay 3: Porto\n"),
          },
        ],
      })),
    exportSession: () => session,
    async signOut() {
      await pause(delayMs);
      session = "";
    },
    async close() {},
  };
}
