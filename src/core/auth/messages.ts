import { AuthError, type AuthErrorCode } from "../ports/telegramAuth";

const MESSAGES: Record<Exclude<AuthErrorCode, "wait" | "unknown">, string> = {
  "invalid-phone": "Telegram doesn’t recognise this phone number.",
  "banned-phone": "Telegram has blocked this phone number.",
  "invalid-code": "That code isn’t right.",
  "expired-code": "That code expired. Request a new one.",
  "invalid-password": "That password isn’t right.",
  "signup-required":
    "This number has no Telegram account. Create one in the official Telegram app first.",
  "email-setup-required":
    "Telegram wants a login email for this account. Add one in the official Telegram app, then try again.",
  "api-id": "Telegram rejected this API ID and hash. Check them at my.telegram.org.",
  network: "Can’t reach Telegram. Check your connection and try again.",
  "session-expired": "You were signed out. Please sign in again.",
  unsupported: "Telegram asked for a sign-in step that CloudGram doesn’t support yet.",
};

function duration(seconds: number): string {
  if (seconds < 90) return `${Math.ceil(seconds)} seconds`;
  if (seconds < 5400) return `${Math.ceil(seconds / 60)} minutes`;
  return `${Math.ceil(seconds / 3600)} hours`;
}

export function describeError(error: unknown): string {
  if (!(error instanceof AuthError)) return "Something went wrong. Please try again.";
  if (error.code === "wait") {
    return error.waitSeconds
      ? `Too many attempts. Try again in ${duration(error.waitSeconds)}.`
      : "Too many attempts. Try again later.";
  }
  if (error.code === "unknown") return `Something went wrong (${error.message}). Please try again.`;
  return MESSAGES[error.code];
}
