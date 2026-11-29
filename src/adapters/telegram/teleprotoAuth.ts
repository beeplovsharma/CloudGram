import { Api, TelegramClient } from "teleproto";
import type { ResumeStore } from "@/core/ports/resumeStore";
import { computeCheck } from "teleproto/Password";
import { StringSession } from "teleproto/sessions";
import {
  AuthError,
  type ApiCredentials,
  type SentCode,
  type TelegramAuth,
} from "@/core/ports/telegramAuth";
import { toAuthError } from "./errors";
import { createTeleprotoStorage, transferPool } from "./teleprotoStorage";

export const CHANNEL_TITLE = "CloudGram Storage";
const CHANNEL_ABOUT = "Files stored by CloudGram. Deleting this channel deletes them.";

export interface TelegramConfig extends ApiCredentials {
  /** Telegram's separate test environment, for development. */
  testServers?: boolean;
  /** Where upload progress is kept, so uploads carry on after a restart. */
  resume?: ResumeStore;
}

export function createClient(config: TelegramConfig, session: string): TelegramClient {
  return new TelegramClient(new StringSession(session), config.apiId, config.apiHash, {
    connectionRetries: 3,
    // Show rate-limit waits to the user instead of sleeping silently.
    floodSleepThreshold: 0,
    testServers: config.testServers,
    // Upload connections; the speed setting changes it in place.
    downloadPool: transferPool,
    deviceModel: "CloudGram Web",
    appVersion: "0.1.0",
  });
}

const needsPassword = (error: unknown) =>
  (error as { errorMessage?: string } | null)?.errorMessage === "SESSION_PASSWORD_NEEDED";

function describeSentCode(sent: Api.auth.SentCode): SentCode {
  const type = sent.type;
  if (type instanceof Api.auth.SentCodeTypeApp) return { delivery: "app", length: type.length };
  if (type instanceof Api.auth.SentCodeTypeSms) return { delivery: "sms", length: type.length };
  if (type instanceof Api.auth.SentCodeTypeCall) return { delivery: "call", length: type.length };
  if (type instanceof Api.auth.SentCodeTypeEmailCode) {
    return { delivery: "email", length: type.length, emailPattern: type.emailPattern };
  }
  if (type instanceof Api.auth.SentCodeTypeSetUpEmailRequired) {
    throw new AuthError("email-setup-required");
  }
  return { delivery: "other" };
}

export function createTeleprotoAuth(
  config: TelegramConfig,
  makeClient: (config: TelegramConfig, session: string) => TelegramClient = createClient
): TelegramAuth {
  let client: TelegramClient | null = null;
  let pending: { phone: string; hash: string; byEmail: boolean } | null = null;

  /** The connected client, creating one for a fresh login if there is none. */
  async function connected(session = ""): Promise<TelegramClient> {
    client ??= makeClient(config, session);
    if (!client.connected) {
      await client.connect();
      if (!client.connected) throw new AuthError("network");
    }
    return client;
  }

  async function discard(): Promise<void> {
    const old = client;
    client = null;
    pending = null;
    await old?.destroy().catch(() => {});
  }

  /** Reports every failure as an AuthError. */
  async function attempt<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw toAuthError(error);
    }
  }

  return {
    openStorage: (channelId) =>
      createTeleprotoStorage(async () => {
        // Only the signed-in client: a fresh one would have no account.
        if (!client) throw new AuthError("session-expired");
        return attempt(() => connected());
      }, channelId, { resume: config.resume }),

    resume: (session) =>
      attempt(async () => {
        await discard();
        if (!session) {
          await connected();
          return false;
        }
        const active = await connected(session);
        try {
          await active.invoke(new Api.updates.GetState());
          return true;
        } catch (error) {
          if (toAuthError(error).code !== "session-expired") throw error;
          await discard();
          return false;
        }
      }),

    sendCode: (phone) =>
      attempt(async () => {
        const active = await connected();
        const request = () =>
          active.invoke(
            new Api.auth.SendCode({
              phoneNumber: phone,
              apiId: config.apiId,
              apiHash: config.apiHash,
              settings: new Api.CodeSettings({}),
            })
          );
        const sent = await request().catch((error) => {
          // Telegram asks for the same request again.
          if (error?.errorMessage === "AUTH_RESTART") return request();
          throw error;
        });
        if (!(sent instanceof Api.auth.SentCode)) throw new AuthError("unsupported");
        const description = describeSentCode(sent);
        pending = { phone, hash: sent.phoneCodeHash, byEmail: description.delivery === "email" };
        return description;
      }),

    signIn: (code) =>
      attempt(async () => {
        if (!pending) throw new AuthError("expired-code");
        const active = await connected();
        try {
          const result = await active.invoke(
            new Api.auth.SignIn({
              phoneNumber: pending.phone,
              phoneCodeHash: pending.hash,
              ...(pending.byEmail
                ? { emailVerification: new Api.EmailVerificationCode({ code }) }
                : { phoneCode: code }),
            })
          );
          if (result instanceof Api.auth.AuthorizationSignUpRequired) {
            throw new AuthError("signup-required");
          }
          return "signed-in";
        } catch (error) {
          if (needsPassword(error)) return "password-needed";
          throw error;
        }
      }),

    checkPassword: (password) =>
      attempt(async () => {
        const active = await connected();
        const challenge = await active.invoke(new Api.account.GetPassword());
        const proof = await computeCheck(challenge, password);
        await active.invoke(new Api.auth.CheckPassword({ password: proof }));
      }),

    signInWithQr: (onLink, signal) =>
      attempt(async () => {
        const active = await connected();
        let passwordNeeded = false;
        try {
          await active.signInUserWithQrCode(config, {
            abortSignal: signal,
            qrCode: async ({ token }) => {
              onLink(`tg://login?token=${token.toString("base64url")}`);
            },
            // The password is asked for on its own screen, so stop here.
            password: async () => {
              passwordNeeded = true;
              throw new Error("password needed");
            },
            onError: async () => true,
          });
          return "signed-in";
        } catch (error) {
          if (passwordNeeded || needsPassword(error)) return "password-needed";
          throw error;
        }
      }),

    ensureStorageChannel: () =>
      attempt(async () => {
        const active = await connected();
        // Only a private channel this user created counts. Anyone can add a user
        // to a channel with the same title.
        const dialogs = await active.getDialogs({});
        for (const { entity } of dialogs) {
          if (
            entity instanceof Api.Channel &&
            entity.creator &&
            entity.broadcast &&
            !entity.username &&
            entity.title === CHANNEL_TITLE
          ) {
            return String(entity.id);
          }
        }
        const created = await active.invoke(
          new Api.channels.CreateChannel({
            title: CHANNEL_TITLE,
            about: CHANNEL_ABOUT,
            broadcast: true,
          })
        );
        const chats = "chats" in created ? created.chats : [];
        const channel = chats.find((chat) => chat instanceof Api.Channel);
        if (!channel) throw new AuthError("unknown", undefined, "channel was not created");
        return String(channel.id);
      }),

    exportSession: () => (client ? String(client.session.save()) : ""),

    close: discard,

    signOut: () =>
      attempt(async () => {
        try {
          const active = await connected();
          await active.invoke(new Api.auth.LogOut());
        } finally {
          await discard();
        }
      }),
  };
}
