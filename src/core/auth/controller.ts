/**
 * The sign-in flow:
 *
 *   credentials ──► phone ──► code ──► password (if set) ──► consent ──► ready
 *                     └──────── qr ───────┘
 */
import type { SecretStore } from "../ports/secretStore";
import type { StorageChannel } from "../ports/storage";
import {
  AuthError,
  type ApiCredentials,
  type SentCode,
  type SignInResult,
  type TelegramAuth,
} from "../ports/telegramAuth";
import { describeError } from "./messages";

export type AuthStep =
  | "starting"
  | "offline"
  | "credentials"
  | "phone"
  | "code"
  | "password"
  | "qr"
  | "consent"
  | "ready";

export interface AuthState {
  step: AuthStep;
  busy: boolean;
  error: string | null;
  /** The API ID in use, or last entered. */
  apiId: number | null;
  phone: string;
  sentCode: SentCode | null;
  qrLink: string | null;
  channelId: string | null;
  /** Whether a login is stored here, shown while offline. */
  hasSavedLogin: boolean;
}

/** Makes a Telegram connection for one user's API credentials. */
export type TelegramFactory = (credentials: ApiCredentials) => TelegramAuth | Promise<TelegramAuth>;

export const CREDENTIALS_KEY = "telegram.api";
export const SESSION_KEY = "telegram.session";
export const CHANNEL_KEY = "telegram.channel";

const INITIAL: AuthState = {
  step: "starting",
  busy: false,
  error: null,
  apiId: null,
  phone: "",
  sentCode: null,
  qrLink: null,
  channelId: null,
  hasSavedLogin: false,
};

/** "+1 (555) 123-4567" becomes "+15551234567". Null without a country code. */
export function normalizePhone(input: string): string | null {
  const compact = input.replace(/[\s().-]/g, "");
  return /^\+[1-9]\d{6,14}$/.test(compact) ? compact : null;
}

/** Null unless the ID is a number and the hash is 32 hexadecimal characters. */
export function parseCredentials(idInput: string, hashInput: string): ApiCredentials | null {
  const id = idInput.trim();
  const apiHash = hashInput.trim().toLowerCase();
  if (!/^\d{1,10}$/.test(id) || !/^[0-9a-f]{32}$/.test(apiHash)) return null;
  const apiId = Number(id);
  return apiId > 0 && apiId <= 2_147_483_647 ? { apiId, apiHash } : null;
}

export class AuthController {
  private state = INITIAL;
  private listeners = new Set<() => void>();
  private started = false;
  private qr: AbortController | null = null;
  private credentials: ApiCredentials | null = null;
  private connection: TelegramAuth | null = null;

  constructor(
    private readonly connect: TelegramFactory,
    private readonly secrets: SecretStore
  ) {}

  getState = (): AuthState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The storage channel of the signed-in user. Only once the step is "ready". */
  openStorage = (): StorageChannel => {
    const { step, channelId } = this.state;
    if (step !== "ready" || !channelId) throw new AuthError("unknown", undefined, "not signed in");
    return this.telegram.openStorage(channelId);
  };

  /** Restores a saved login. Safe to call more than once. */
  start = async (): Promise<void> => {
    if (this.started) return;
    this.started = true;
    await this.resume();
  };

  retry = (): Promise<void> => this.resume();

  submitCredentials = async (apiIdInput: string, apiHashInput: string): Promise<void> => {
    const credentials = parseCredentials(apiIdInput, apiHashInput);
    if (!credentials) {
      this.set({ error: "Check both values: the API ID is a number and the API hash is 32 characters." });
      return;
    }
    await this.run(async () => {
      this.connection = await this.connect(credentials);
      this.credentials = credentials;
      await this.save(CREDENTIALS_KEY, JSON.stringify(credentials));
      this.set({ step: "phone", apiId: credentials.apiId });
    });
  };

  /** Removes the stored API credentials, to enter others. */
  changeCredentials = (): Promise<void> =>
    this.run(async () => {
      this.qr?.abort();
      await this.forget();
      await this.forgetCredentials();
      this.set({ step: "credentials", sentCode: null, qrLink: null, channelId: null });
    });

  submitPhone = async (input: string): Promise<void> => {
    const phone = normalizePhone(input);
    if (!phone) {
      this.set({ error: "Enter your number with the country code, like +1 555 123 4567." });
      return;
    }
    await this.run(async () => {
      this.set({ phone });
      const sentCode = await this.telegram.sendCode(phone);
      this.set({ step: "code", sentCode });
    });
  };

  submitCode = async (input: string): Promise<void> => {
    const code = input.replace(/\D/g, "");
    if (!code) {
      this.set({ error: "Enter the code Telegram sent you." });
      return;
    }
    await this.run(async () => {
      try {
        await this.advance(await this.telegram.signIn(code));
      } catch (error) {
        // An expired code cannot be retried, so go back and request another.
        if (error instanceof AuthError && error.code === "expired-code") {
          this.set({ step: "phone", sentCode: null });
        }
        throw error;
      }
    });
  };

  submitPassword = async (password: string): Promise<void> => {
    if (!password) {
      this.set({ error: "Enter your two-step verification password." });
      return;
    }
    await this.run(async () => {
      await this.telegram.checkPassword(password);
      await this.signedIn();
    });
  };

  startQr = async (): Promise<void> => {
    if (this.state.busy) return;
    const attempt = new AbortController();
    this.qr = attempt;
    this.set({ step: "qr", qrLink: null, error: null });
    try {
      const result = await this.telegram.signInWithQr((qrLink) => {
        if (!attempt.signal.aborted) this.set({ qrLink });
      }, attempt.signal);
      if (attempt.signal.aborted) {
        // Scanned just as the user left the screen: do not keep that login.
        if (result === "signed-in") await this.telegram.signOut();
        return;
      }
      await this.run(() => this.advance(result));
    } catch (error) {
      if (attempt.signal.aborted) return;
      this.set({ step: "phone" });
      await this.fail(error);
    }
  };

  /** Leaves the code, password or QR step. */
  backToPhone = (): void => {
    if (this.state.busy) return;
    this.qr?.abort();
    this.set({ step: "phone", error: null, sentCode: null, qrLink: null });
  };

  /** The user agreed to the storage channel. */
  allowChannel = (): Promise<void> =>
    this.run(async () => {
      const channelId = await this.telegram.ensureStorageChannel();
      await this.save(CHANNEL_KEY, channelId);
      await this.save(SESSION_KEY, this.telegram.exportSession());
      this.set({ step: "ready", channelId });
    });

  logout = (): Promise<void> =>
    this.run(async () => {
      let ended = true;
      try {
        await this.telegram.signOut();
      } catch {
        ended = false;
      }
      await this.forget();
      // The API credentials stay, so the next sign-in starts at the phone step.
      this.set({
        ...INITIAL,
        apiId: this.state.apiId,
        busy: true,
        step: "phone",
        error: ended
          ? null
          : "Signed out here, but Telegram couldn’t be reached. Also end this session in Telegram under Settings > Devices.",
      });
    });

  private resume(): Promise<void> {
    return this.run(async () => {
      this.set({ step: "starting" });
      const credentials = this.credentials ?? (await this.loadCredentials());
      if (!credentials) {
        // A session cannot be used without credentials.
        await this.forget();
        this.set({ step: "credentials" });
        return;
      }
      this.credentials = credentials;
      this.set({ apiId: credentials.apiId });
      const session = await this.load(SESSION_KEY);
      let signedIn: boolean;
      try {
        this.connection ??= await this.connect(credentials);
        signedIn = await this.connection.resume(session);
      } catch (error) {
        // Keep the saved login: being offline is not being signed out.
        this.set({ step: "offline", hasSavedLogin: session !== null });
        throw error;
      }
      if (signedIn) {
        const channelId = await this.load(CHANNEL_KEY);
        this.set(channelId ? { step: "ready", channelId } : { step: "consent" });
        return;
      }
      await this.forget();
      this.set({ step: "phone" });
      if (session) throw new AuthError("session-expired");
    });
  }

  private async advance(result: SignInResult): Promise<void> {
    if (result === "password-needed") this.set({ step: "password", qrLink: null });
    else await this.signedIn();
  }

  private async signedIn(): Promise<void> {
    // A new login may be a different account, so ask about the channel again.
    await this.drop(CHANNEL_KEY);
    await this.save(SESSION_KEY, this.telegram.exportSession());
    this.set({ step: "consent", sentCode: null, qrLink: null, channelId: null });
  }

  /** Runs one action at a time; a repeated submit while busy is ignored. */
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.state.busy) return;
    this.set({ busy: true, error: null });
    try {
      await action();
    } catch (error) {
      await this.fail(error);
    } finally {
      this.set({ busy: false });
    }
  }

  /** Shows an error, first leaving any step that can no longer succeed. */
  private async fail(error: unknown): Promise<void> {
    const code = error instanceof AuthError ? error.code : null;
    if (code === "session-expired" || code === "api-id") {
      await this.forget();
      this.set({ step: "phone", sentCode: null, channelId: null });
    }
    if (code === "api-id") {
      await this.forgetCredentials();
      this.set({ step: "credentials" });
    }
    this.set({ error: describeError(error) });
  }

  private get telegram(): TelegramAuth {
    if (!this.connection) throw new AuthError("unknown", undefined, "not connected");
    return this.connection;
  }

  private async loadCredentials(): Promise<ApiCredentials | null> {
    try {
      const saved = JSON.parse((await this.load(CREDENTIALS_KEY)) ?? "null");
      return saved ? parseCredentials(String(saved.apiId), String(saved.apiHash)) : null;
    } catch {
      return null;
    }
  }

  private async forgetCredentials(): Promise<void> {
    await this.connection?.close().catch(() => {});
    this.connection = null;
    this.credentials = null;
    await this.drop(CREDENTIALS_KEY);
  }

  // Storage can be blocked, for example in private browsing. The login then
  // lasts for this visit only.
  private async load(key: string): Promise<string | null> {
    try {
      return await this.secrets.get(key);
    } catch {
      return null;
    }
  }

  private async save(key: string, value: string): Promise<void> {
    try {
      await this.secrets.set(key, value);
    } catch {
      // See above.
    }
  }

  private async drop(key: string): Promise<void> {
    try {
      await this.secrets.delete(key);
    } catch {
      // See above.
    }
  }

  private async forget(): Promise<void> {
    await this.drop(SESSION_KEY);
    await this.drop(CHANNEL_KEY);
  }

  private set(patch: Partial<AuthState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
}
