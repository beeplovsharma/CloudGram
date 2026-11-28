import { AuthError, type AuthErrorCode } from "@/core/ports/telegramAuth";

const BY_TELEGRAM_CODE: Record<string, AuthErrorCode> = {
  PHONE_NUMBER_INVALID: "invalid-phone",
  PHONE_NUMBER_BANNED: "banned-phone",
  PHONE_CODE_INVALID: "invalid-code",
  PHONE_CODE_EMPTY: "invalid-code",
  CODE_INVALID: "invalid-code",
  EMAIL_CODE_INVALID: "invalid-code",
  PHONE_CODE_EXPIRED: "expired-code",
  EMAIL_VERIFY_EXPIRED: "expired-code",
  PASSWORD_HASH_INVALID: "invalid-password",
  PHONE_NUMBER_UNOCCUPIED: "signup-required",
  PHONE_NUMBER_FLOOD: "wait",
  PHONE_PASSWORD_FLOOD: "wait",
  API_ID_INVALID: "api-id",
  API_ID_PUBLISHED_FLOOD: "api-id",
  AUTH_KEY_UNREGISTERED: "session-expired",
  AUTH_KEY_DUPLICATED: "session-expired",
  SESSION_REVOKED: "session-expired",
  SESSION_EXPIRED: "session-expired",
  USER_DEACTIVATED: "session-expired",
  USER_DEACTIVATED_BAN: "session-expired",
};

/** Turns anything the Telegram library throws into an AuthError. */
export function toAuthError(error: unknown): AuthError {
  if (error instanceof AuthError) return error;
  const { errorMessage, seconds, message } = (error ?? {}) as {
    errorMessage?: string;
    seconds?: number;
    message?: string;
  };
  // Flood errors carry the wait time; their code text varies.
  if (typeof seconds === "number" && /wait|flood/i.test(`${errorMessage} ${message}`)) {
    return new AuthError("wait", seconds);
  }
  if (errorMessage) {
    const known = BY_TELEGRAM_CODE[errorMessage];
    return known ? new AuthError(known) : new AuthError("unknown", undefined, errorMessage);
  }
  // Without a Telegram error code the request never got an answer.
  if (/connect|network|timeout|timed out|socket|offline/i.test(message ?? "")) {
    return new AuthError("network");
  }
  return new AuthError("unknown", undefined, message);
}
