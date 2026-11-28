/**
 * Runs the adapter against a stand-in client, using the library's real request
 * and response types. Nothing here contacts Telegram.
 */
import { describe, expect, it, vi } from "vitest";
import { Api, type TelegramClient } from "teleproto";
import { CHANNEL_TITLE, createTeleprotoAuth } from "../teleprotoAuth";
import { toAuthError } from "../errors";

const config = { apiId: 1, apiHash: "test-hash" };
const telegramError = (errorMessage: string) => Object.assign(new Error(errorMessage), { errorMessage });

function setup(invoke: (request: any) => unknown, over: Record<string, unknown> = {}) {
  const requests: any[] = [];
  const client = {
    connected: true,
    connect: vi.fn(async () => true),
    destroy: vi.fn(async () => {}),
    session: { save: () => "saved-session" },
    invoke: vi.fn(async (request: any) => {
      requests.push(request);
      return invoke(request);
    }),
    getDialogs: vi.fn(async () => []),
    ...over,
  };
  const make = vi.fn((_config: unknown, _session: string) => client as unknown as TelegramClient);
  return { auth: createTeleprotoAuth(config, make), client, make, requests };
}

const sentCode = (type: Api.auth.TypeSentCodeType) =>
  new Api.auth.SentCode({ type, phoneCodeHash: "hash-1" });
const authorization = () => new Api.auth.Authorization({ user: new Api.UserEmpty({ id: 1 as any }) });

describe("sending a code and signing in", () => {
  it("reports delivery to the Telegram app and signs in with the same hash", async () => {
    const { auth, requests } = setup((request) =>
      request instanceof Api.auth.SendCode
        ? sentCode(new Api.auth.SentCodeTypeApp({ length: 5 }))
        : authorization()
    );
    expect(await auth.sendCode("+15551234567")).toEqual({ delivery: "app", length: 5 });
    expect(requests[0]).toMatchObject({ phoneNumber: "+15551234567", apiId: 1, apiHash: "test-hash" });
    expect(await auth.signIn("12345")).toBe("signed-in");
    expect(requests[1]).toMatchObject({ phoneCodeHash: "hash-1", phoneCode: "12345" });
  });

  it("submits an emailed code as email verification", async () => {
    const { auth, requests } = setup((request) =>
      request instanceof Api.auth.SendCode
        ? sentCode(new Api.auth.SentCodeTypeEmailCode({ emailPattern: "a***@x.com", length: 6 }))
        : authorization()
    );
    expect(await auth.sendCode("+15551234567")).toMatchObject({ delivery: "email", emailPattern: "a***@x.com" });
    await auth.signIn("123456");
    expect(requests[1].emailVerification).toMatchObject({ code: "123456" });
    expect(requests[1].phoneCode).toBeUndefined();
  });

  it("explains that a login email must be set up first", async () => {
    const { auth } = setup(() => sentCode(new Api.auth.SentCodeTypeSetUpEmailRequired({})));
    await expect(auth.sendCode("+15551234567")).rejects.toMatchObject({ code: "email-setup-required" });
  });

  it.each([
    ["SESSION_PASSWORD_NEEDED", "password-needed"],
  ])("treats %s as the password step", async (code, outcome) => {
    const { auth } = setup((request) => {
      if (request instanceof Api.auth.SendCode) return sentCode(new Api.auth.SentCodeTypeApp({ length: 5 }));
      throw telegramError(code);
    });
    await auth.sendCode("+15551234567");
    expect(await auth.signIn("12345")).toBe(outcome);
  });

  it("rejects numbers that have no account", async () => {
    const { auth } = setup((request) =>
      request instanceof Api.auth.SendCode
        ? sentCode(new Api.auth.SentCodeTypeApp({ length: 5 }))
        : new Api.auth.AuthorizationSignUpRequired({})
    );
    await auth.sendCode("+15551234567");
    await expect(auth.signIn("12345")).rejects.toMatchObject({ code: "signup-required" });
  });
});

describe("resuming a saved session", () => {
  it("accepts a session Telegram still knows", async () => {
    const { auth, make } = setup(() => ({}));
    expect(await auth.resume("stored")).toBe(true);
    expect(make).toHaveBeenCalledWith(config, "stored");
  });

  it("reports a revoked session and discards its client", async () => {
    const { auth, client } = setup(() => {
      throw telegramError("AUTH_KEY_UNREGISTERED");
    });
    expect(await auth.resume("stored")).toBe(false);
    expect(client.destroy).toHaveBeenCalled();
    expect(auth.exportSession()).toBe("");
  });

  it("does not treat a connection failure as signed out", async () => {
    const { auth } = setup(() => ({}), { connected: false, connect: vi.fn(async () => false) });
    await expect(auth.resume("stored")).rejects.toMatchObject({ code: "network" });
  });
});

describe("storage channel", () => {
  const channel = (over: Record<string, unknown>) =>
    new Api.Channel({
      id: 99 as any,
      title: CHANNEL_TITLE,
      photo: new Api.ChatPhotoEmpty(),
      date: 0,
      broadcast: true,
      creator: true,
      ...over,
    });

  it("reuses the user's own private channel", async () => {
    const { auth, requests } = setup(() => ({}), {
      getDialogs: vi.fn(async () => [{ entity: channel({}) }]),
    });
    expect(await auth.ensureStorageChannel()).toBe("99");
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["someone else created", { creator: false }],
    ["is public", { username: "public_name" }],
    ["has another title", { title: "Other" }],
  ])("ignores a channel that %s and creates a new one", async (_why, over) => {
    const { auth, requests } = setup(
      () => ({ chats: [channel({ id: 100 as any })] }),
      { getDialogs: vi.fn(async () => [{ entity: channel(over) }]) }
    );
    expect(await auth.ensureStorageChannel()).toBe("100");
    expect(requests[0]).toBeInstanceOf(Api.channels.CreateChannel);
    expect(requests[0]).toMatchObject({ title: CHANNEL_TITLE, broadcast: true });
  });
});

describe("QR sign-in", () => {
  it("turns the token into a login link", async () => {
    const links: string[] = [];
    const { auth } = setup(() => ({}), {
      signInUserWithQrCode: vi.fn(async (_config: unknown, params: any) => {
        await params.qrCode({ token: Buffer.from("token-bytes"), expires: 0 });
      }),
    });
    expect(await auth.signInWithQr((link) => links.push(link), new AbortController().signal)).toBe("signed-in");
    expect(links).toEqual([`tg://login?token=${Buffer.from("token-bytes").toString("base64url")}`]);
  });

  it("hands over to the password step", async () => {
    const { auth } = setup(() => ({}), {
      signInUserWithQrCode: vi.fn(async (_config: unknown, params: any) => {
        await params.password().catch(() => {});
        throw new Error("AUTH_USER_CANCEL");
      }),
    });
    expect(await auth.signInWithQr(() => {}, new AbortController().signal)).toBe("password-needed");
  });
});

describe("errors", () => {
  it("maps Telegram errors to app errors", () => {
    expect(toAuthError(telegramError("PHONE_CODE_INVALID")).code).toBe("invalid-code");
    expect(toAuthError(telegramError("API_ID_PUBLISHED_FLOOD")).code).toBe("api-id");
    expect(toAuthError({ message: "Please wait 30 seconds", seconds: 30 })).toMatchObject({ code: "wait", waitSeconds: 30 });
    expect(toAuthError(new Error("Connection closed")).code).toBe("network");
    expect(toAuthError(telegramError("SOMETHING_NEW"))).toMatchObject({ code: "unknown", message: "SOMETHING_NEW" });
  });
});
