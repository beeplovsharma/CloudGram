import type { StorageChannel } from "./storage";

/** Where Telegram delivered the login code. */
export type CodeDelivery = "app" | "email" | "sms" | "call" | "other";

export interface SentCode {
  delivery: CodeDelivery;
  /** Number of digits, when Telegram says. */
  length?: number;
  /** Masked login email, for email delivery. */
  emailPattern?: string;
}

export type SignInResult = "signed-in" | "password-needed";

/** From my.telegram.org. Each user brings their own. */
export interface ApiCredentials {
  apiId: number;
  apiHash: string;
}

export type AuthErrorCode =
  | "invalid-phone"
  | "banned-phone"
  | "invalid-code"
  | "expired-code"
  | "invalid-password"
  | "wait"
  | "signup-required"
  | "email-setup-required"
  | "api-id"
  | "network"
  | "session-expired"
  | "unsupported"
  | "unknown";

export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    /** Seconds to wait before retrying, for "wait". */
    readonly waitSeconds?: number,
    detail?: string
  ) {
    super(detail ?? code);
    this.name = "AuthError";
  }
}

/** Signing in to Telegram. Every failure is thrown as an AuthError. */
export interface TelegramAuth {
  /** The storage channel of the signed-in user, over this connection. */
  openStorage(channelId: string): StorageChannel;
  /**
   * Restores a saved session. Resolves to false when there is none or Telegram
   * no longer accepts it. Throws when Telegram cannot be reached.
   */
  resume(session: string | null): Promise<boolean>;
  sendCode(phone: string): Promise<SentCode>;
  /** Submits the code for the last `sendCode`. */
  signIn(code: string): Promise<SignInResult>;
  checkPassword(password: string): Promise<void>;
  /**
   * Waits for a QR login. `onLink` receives each fresh link to show as a QR
   * code. Rejects when `signal` aborts.
   */
  signInWithQr(onLink: (link: string) => void, signal: AbortSignal): Promise<SignInResult>;
  /** Returns the id of the user's storage channel, creating it if needed. */
  ensureStorageChannel(): Promise<string>;
  /** The current login in a form that `resume` accepts. */
  exportSession(): string;
  /** Ends the session on Telegram and forgets it. */
  signOut(): Promise<void>;
  /** Disconnects without ending the session. */
  close(): Promise<void>;
}
