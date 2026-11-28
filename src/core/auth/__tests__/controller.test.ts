import { describe, expect, it, vi } from "vitest";
import type { SecretStore } from "../../ports/secretStore";
import type { StorageChannel } from "../../ports/storage";
import { AuthError, type SignInResult, type TelegramAuth } from "../../ports/telegramAuth";
import {
  AuthController,
  CHANNEL_KEY,
  CREDENTIALS_KEY,
  normalizePhone,
  parseCredentials,
  SESSION_KEY,
} from "../controller";

const HASH = "0123456789abcdef0123456789abcdef";
const STORED = { [CREDENTIALS_KEY]: JSON.stringify({ apiId: 12345, apiHash: HASH }) };

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: SecretStore = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key),
  };
  return { store, values };
}

function fakeTelegram(over: Partial<TelegramAuth> = {}) {
  return {
    resume: vi.fn(async (session: string | null) => session !== null),
    sendCode: vi.fn(async () => ({ delivery: "app" as const, length: 5 })),
    signIn: vi.fn(async (): Promise<SignInResult> => "signed-in"),
    checkPassword: vi.fn(async () => {}),
    signInWithQr: vi.fn(async (): Promise<SignInResult> => "signed-in"),
    ensureStorageChannel: vi.fn(async () => "42"),
    openStorage: vi.fn((): StorageChannel => ({ log: {} as never, files: {} as never })),
    exportSession: vi.fn(() => "session-string"),
    signOut: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    ...over,
  } satisfies TelegramAuth;
}

/** A controller for a browser that already has API credentials stored. */
async function started(
  over: Partial<TelegramAuth> = {},
  saved: Record<string, string> = {},
  credentials: Record<string, string> = STORED
) {
  const telegram = fakeTelegram(over);
  const connect = vi.fn(() => telegram);
  const secrets = memoryStore({ ...credentials, ...saved });
  const auth = new AuthController(connect, secrets.store);
  await auth.start();
  return { auth, telegram, connect, secrets: secrets.values };
}

describe("API credentials", () => {
  const firstVisit = (over: Partial<TelegramAuth> = {}, saved: Record<string, string> = {}) =>
    started(over, saved, {});

  it("accepts only a numeric ID and a 32-character hash", () => {
    expect(parseCredentials(" 12345 ", HASH.toUpperCase())).toEqual({ apiId: 12345, apiHash: HASH });
    expect(parseCredentials("abc", HASH)).toBeNull();
    expect(parseCredentials("0", HASH)).toBeNull();
    expect(parseCredentials("9999999999", HASH)).toBeNull();
    expect(parseCredentials("12345", HASH.slice(1))).toBeNull();
  });

  it("are asked for first, without contacting Telegram", async () => {
    const { auth, connect, secrets } = await firstVisit({}, { [SESSION_KEY]: "stale" });
    expect(auth.getState()).toMatchObject({ step: "credentials", error: null });
    expect(connect).not.toHaveBeenCalled();
    expect(secrets.size).toBe(0);
  });

  it("are checked, stored and used for the connection", async () => {
    const { auth, connect, secrets } = await firstVisit();
    await auth.submitCredentials("12345", "short");
    expect(auth.getState().error).toMatch(/32 characters/);
    expect(connect).not.toHaveBeenCalled();

    await auth.submitCredentials("12345", HASH);
    expect(auth.getState()).toMatchObject({ step: "phone", apiId: 12345, error: null });
    expect(connect).toHaveBeenCalledWith({ apiId: 12345, apiHash: HASH });
    expect(secrets.get(CREDENTIALS_KEY)).toBe(STORED[CREDENTIALS_KEY]);
  });

  it("are asked for again when Telegram rejects them", async () => {
    const { auth, telegram, secrets } = await started({
      sendCode: async () => {
        throw new AuthError("api-id");
      },
    });
    await auth.submitPhone("+15551234567");
    expect(auth.getState()).toMatchObject({ step: "credentials", error: expect.stringMatching(/rejected/) });
    expect(telegram.close).toHaveBeenCalled();
    expect(secrets.size).toBe(0);
  });

  it("are asked for again when a QR login is rejected for them", async () => {
    const { auth } = await started({
      signInWithQr: async () => {
        throw new AuthError("api-id");
      },
    });
    await auth.startQr();
    expect(auth.getState().step).toBe("credentials");
  });

  it("can be changed, which removes them from this browser", async () => {
    const { auth, telegram, connect, secrets } = await started();
    await auth.changeCredentials();
    expect(auth.getState()).toMatchObject({ step: "credentials", apiId: 12345 });
    expect(telegram.close).toHaveBeenCalled();
    expect(secrets.size).toBe(0);
    await auth.submitCredentials("777", HASH);
    expect(connect).toHaveBeenLastCalledWith({ apiId: 777, apiHash: HASH });
  });

  it("survive logout", async () => {
    const { auth, secrets } = await started({}, { [SESSION_KEY]: "old", [CHANNEL_KEY]: "7" });
    await auth.logout();
    expect([...secrets.keys()]).toEqual([CREDENTIALS_KEY]);
    expect(auth.getState()).toMatchObject({ step: "phone", apiId: 12345 });
  });
});

describe("normalizePhone", () => {
  it("needs a country code and ignores spacing", () => {
    expect(normalizePhone("+1 (555) 123-4567")).toBe("+15551234567");
    expect(normalizePhone("5551234567")).toBeNull();
    expect(normalizePhone("+0 555 123 4567")).toBeNull();
    expect(normalizePhone("+12")).toBeNull();
  });
});

describe("sign-in flow", () => {
  it("goes phone, code, consent, ready", async () => {
    const { auth, telegram, secrets } = await started();
    expect(auth.getState().step).toBe("phone");

    await auth.submitPhone("+1 555 123 4567");
    expect(auth.getState()).toMatchObject({ step: "code", phone: "+15551234567" });

    await auth.submitCode("12 345");
    expect(telegram.signIn).toHaveBeenCalledWith("12345");
    expect(auth.getState().step).toBe("consent");
    expect(secrets.get(SESSION_KEY)).toBe("session-string");
    expect(telegram.ensureStorageChannel).not.toHaveBeenCalled();

    await auth.allowChannel();
    expect(auth.getState()).toMatchObject({ step: "ready", channelId: "42" });
    expect(secrets.get(CHANNEL_KEY)).toBe("42");
  });

  it("asks for the password only when Telegram does", async () => {
    const { auth, secrets } = await started({
      signIn: async () => "password-needed",
      checkPassword: async (password) => {
        if (password !== "right") throw new AuthError("invalid-password");
      },
    });
    await auth.submitPhone("+15551234567");
    await auth.submitCode("12345");
    expect(auth.getState().step).toBe("password");
    expect(secrets.has(SESSION_KEY)).toBe(false);

    await auth.submitPassword("wrong");
    expect(auth.getState()).toMatchObject({ step: "password", error: "That password isn’t right." });
    await auth.submitPassword("right");
    expect(auth.getState()).toMatchObject({ step: "consent", error: null });
  });

  it("does not contact Telegram for a number without a country code", async () => {
    const { auth, telegram } = await started();
    await auth.submitPhone("5551234567");
    expect(telegram.sendCode).not.toHaveBeenCalled();
    expect(auth.getState().error).toMatch(/country code/);
  });

  it("stays on the code step after a wrong code", async () => {
    const { auth } = await started({
      signIn: async () => {
        throw new AuthError("invalid-code");
      },
    });
    await auth.submitPhone("+15551234567");
    await auth.submitCode("00000");
    expect(auth.getState()).toMatchObject({ step: "code", error: "That code isn’t right.", busy: false });
  });

  it("returns to the phone step when the code expired", async () => {
    const { auth } = await started({
      signIn: async () => {
        throw new AuthError("expired-code");
      },
    });
    await auth.submitPhone("+15551234567");
    await auth.submitCode("12345");
    expect(auth.getState()).toMatchObject({ step: "phone", error: expect.stringMatching(/expired/) });
  });

  it("shows how long to wait after too many attempts", async () => {
    const { auth } = await started({
      sendCode: async () => {
        throw new AuthError("wait", 7200);
      },
    });
    await auth.submitPhone("+15551234567");
    expect(auth.getState().error).toBe("Too many attempts. Try again in 2 hours.");
  });

  it("ignores a second submit while the first is running", async () => {
    const { auth, telegram } = await started();
    await Promise.all([auth.submitPhone("+15551234567"), auth.submitPhone("+15551234567")]);
    expect(telegram.sendCode).toHaveBeenCalledTimes(1);
  });
});

describe("QR sign-in", () => {
  it("shows the link, then moves on to the password if needed", async () => {
    const links: (string | null)[] = [];
    const { auth } = await started({
      signInWithQr: async (onLink) => {
        onLink("tg://login?token=abc");
        return "password-needed";
      },
    });
    auth.subscribe(() => links.push(auth.getState().qrLink));
    await auth.startQr();
    expect(links).toContain("tg://login?token=abc");
    expect(auth.getState().step).toBe("password");
  });

  it("stops when the user goes back", async () => {
    const { auth, telegram } = await started({
      signInWithQr: (_onLink, signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    const waiting = auth.startQr();
    expect(auth.getState().step).toBe("qr");
    auth.backToPhone();
    await waiting;
    expect(auth.getState()).toMatchObject({ step: "phone", error: null });
    expect(telegram.signOut).not.toHaveBeenCalled();
  });

  it("drops a login that completes after the user left", async () => {
    let scan!: () => void;
    const { auth, telegram, secrets } = await started({
      signInWithQr: () => new Promise((resolve) => (scan = () => resolve("signed-in"))),
    });
    const waiting = auth.startQr();
    auth.backToPhone();
    scan();
    await waiting;
    expect(telegram.signOut).toHaveBeenCalled();
    expect(secrets.has(SESSION_KEY)).toBe(false);
  });
});

describe("saved login", () => {
  const saved = { [SESSION_KEY]: "old", [CHANNEL_KEY]: "7" };

  it("opens the drive directly", async () => {
    const { auth } = await started({}, saved);
    expect(auth.getState()).toMatchObject({ step: "ready", channelId: "7" });
  });

  it("asks for consent if it was never given", async () => {
    const { auth } = await started({}, { [SESSION_KEY]: "old" });
    expect(auth.getState().step).toBe("consent");
  });

  it("is removed when Telegram no longer accepts it", async () => {
    const { auth, secrets } = await started({ resume: async () => false }, saved);
    expect(auth.getState()).toMatchObject({ step: "phone", error: expect.stringMatching(/signed out/) });
    expect([...secrets.keys()]).toEqual([CREDENTIALS_KEY]);
  });

  it("is kept while offline, and works on retry", async () => {
    const resume = vi
      .fn<TelegramAuth["resume"]>()
      .mockRejectedValueOnce(new AuthError("network"))
      .mockResolvedValue(true);
    const { auth, secrets } = await started({ resume }, saved);
    expect(auth.getState()).toMatchObject({ step: "offline", hasSavedLogin: true });
    expect(secrets.size).toBe(3);
    await auth.retry();
    expect(auth.getState().step).toBe("ready");
  });

  it("is not claimed when offline on a first visit", async () => {
    const { auth } = await started({
      resume: async () => {
        throw new AuthError("network");
      },
    });
    expect(auth.getState()).toMatchObject({ step: "offline", hasSavedLogin: false });
  });

  it("is removed if the session ends while creating the channel", async () => {
    const { auth, secrets } = await started(
      {
        ensureStorageChannel: async () => {
          throw new AuthError("session-expired");
        },
      },
      { [SESSION_KEY]: "old" }
    );
    await auth.allowChannel();
    expect(auth.getState().step).toBe("phone");
    expect([...secrets.keys()]).toEqual([CREDENTIALS_KEY]);
  });

  it("restores only once", async () => {
    const { auth, telegram } = await started();
    await auth.start();
    expect(telegram.resume).toHaveBeenCalledTimes(1);
  });

  it("works when the browser blocks storage", async () => {
    const blocked = async (): Promise<never> => {
      throw new Error("blocked");
    };
    const telegram = fakeTelegram();
    const auth = new AuthController(() => telegram, { get: blocked, set: blocked, delete: blocked });
    await auth.start();
    await auth.submitCredentials("12345", HASH);
    await auth.submitPhone("+15551234567");
    await auth.submitCode("12345");
    await auth.allowChannel();
    expect(auth.getState().step).toBe("ready");
  });
});

describe("logout", () => {
  const saved = { [SESSION_KEY]: "old", [CHANNEL_KEY]: "7" };

  it("ends the session and forgets everything", async () => {
    const { auth, telegram, secrets } = await started({}, saved);
    await auth.logout();
    expect(telegram.signOut).toHaveBeenCalled();
    expect([...secrets.keys()]).toEqual([CREDENTIALS_KEY]);
    expect(auth.getState()).toMatchObject({ step: "phone", error: null, busy: false, channelId: null });
  });

  it("still forgets locally if Telegram cannot be reached, and says so", async () => {
    const { auth, secrets } = await started(
      {
        signOut: async () => {
          throw new AuthError("network");
        },
      },
      saved
    );
    await auth.logout();
    expect([...secrets.keys()]).toEqual([CREDENTIALS_KEY]);
    expect(auth.getState().error).toMatch(/Settings > Devices/);
  });
});
