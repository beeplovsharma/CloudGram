import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Cloud, Loader2 } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { GLIDE, RISE } from "../motion";
import { CodeInput } from "./CodeInput";
import { GlassButton, GlassCard, type GlassOptics } from "@/components/liquid-glass";
import { GlassInput } from "@/components/liquid-glass/glass-input";
import "../drive/theme.css";
import type { AuthState } from "@/core/auth/controller";
import type { SentCode } from "@/core/ports/telegramAuth";

export interface LoginActions {
  submitCredentials: (apiId: string, apiHash: string) => void;
  changeCredentials: () => void;
  submitPhone: (phone: string) => void;
  submitCode: (code: string) => void;
  submitPassword: (password: string) => void;
  startQr: () => void;
  backToPhone: () => void;
  allowChannel: () => void;
  logout: () => void;
  retry: () => void;
}

interface LoginScreenProps {
  state: AuthState;
  actions: LoginActions;
  notice?: string;
}

// Tinted glass takes its colour from the button's own background.
const PRIMARY = "w-full bg-(--cg-accent) text-(--cg-on-accent)";
const SECONDARY = "w-full font-medium";
const INPUT = "w-full";
const INPUT_TEXT = "placeholder:text-(--cg-faint)";
// On a dark page the fields take Apple's dark fill (#767680 at 24%), not the default black.
const FIELD_OPTICS: GlassOptics = { dark: { tintColor: "#767680", tint: 0.24 } };

const CODE_SENT: Record<SentCode["delivery"], string> = {
  app: "We sent it to your Telegram app. Open Telegram on a device where you’re signed in.",
  email: "We sent it to your login email",
  sms: "We sent it by SMS.",
  call: "Telegram is calling you with the code.",
  other: "Telegram sent you a code.",
};

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="space-y-1.5 text-center">
      <h1 className="text-[22px] font-bold tracking-tight text-balance">{title}</h1>
      {children && <p className="text-sm leading-6 text-(--cg-muted)">{children}</p>}
    </div>
  );
}

function SubmitButton({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <GlassButton
      material="tinted"
      size="lg"
      type="submit"
      disabled={busy}
      icon={busy ? <Loader2 className="animate-spin" aria-hidden /> : undefined}
      iconPosition="start"
      className={PRIMARY}
    >
      {children}
    </GlassButton>
  );
}

/** A single field with its submit button. */
function FieldForm(props: {
  label: string;
  submit: string;
  busy: boolean;
  onSubmit: (value: string) => void;
  initial?: string;
  input: Pick<React.InputHTMLAttributes<HTMLInputElement>, "type" | "autoComplete" | "placeholder" | "inputMode" | "className">;
}) {
  const [value, setValue] = useState(props.initial ?? "");
  const send = (event: FormEvent) => {
    event.preventDefault();
    props.onSubmit(value);
  };
  return (
    <form onSubmit={send} noValidate className="space-y-3">
      <GlassInput
        {...props.input}
        size="lg"
        aria-label={props.label}
        clearLabel={`Clear ${props.label.toLowerCase()}`}
        autoFocus
        value={value}
        onValueChange={setValue}
        className={INPUT}
        optics={FIELD_OPTICS}
        inputClassName={`${INPUT_TEXT} ${props.input.className ?? ""}`}
      />
      <SubmitButton busy={props.busy}>{props.submit}</SubmitButton>
    </form>
  );
}

function CredentialsForm(props: {
  busy: boolean;
  apiId: number | null;
  onSubmit: LoginActions["submitCredentials"];
}) {
  const [apiId, setApiId] = useState(props.apiId ? String(props.apiId) : "");
  const [apiHash, setApiHash] = useState("");
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit(apiId, apiHash);
      }}
    >
      <GlassInput
        size="lg"
        aria-label="API ID"
        clearLabel="Clear API ID"
        placeholder="api_id"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        value={apiId}
        onValueChange={setApiId}
        className={INPUT}
        optics={FIELD_OPTICS}
        inputClassName={INPUT_TEXT}
      />
      <GlassInput
        size="lg"
        aria-label="API hash"
        clearLabel="Clear API hash"
        placeholder="api_hash"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        value={apiHash}
        onValueChange={setApiHash}
        className={INPUT}
        optics={FIELD_OPTICS}
        inputClassName={INPUT_TEXT}
      />
      <SubmitButton busy={props.busy}>Continue</SubmitButton>
    </form>
  );
}

function QrImage({ link }: { link: string | null }) {
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    if (!link) return;
    let current = true;
    void import("qrcode")
      .then((qr) => qr.toDataURL(link, { margin: 2, width: 440 }))
      .then((url) => current && setImage(url));
    return () => {
      current = false;
    };
  }, [link]);

  return (
    <div className="mx-auto grid size-[220px] place-items-center overflow-hidden rounded-3xl bg-white">
      {image ? (
        <img src={image} alt="QR code to sign in with Telegram" className="size-full" />
      ) : (
        <Loader2 className="size-6 animate-spin text-slate-500" aria-label="Loading QR code" />
      )}
    </div>
  );
}

function Step({ state, actions }: Omit<LoginScreenProps, "notice">) {
  const { step, busy, phone, sentCode, qrLink } = state;

  switch (step) {
    case "credentials":
      return (
        <>
          <Heading title="Add your Telegram API ID">
            You create it once, for free. You’ll need it before signing in.
          </Heading>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-6 text-(--cg-muted)">
            <li>
              Open{" "}
              <a
                href="https://my.telegram.org"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-(--cg-accent-text) underline"
              >
                my.telegram.org
              </a>{" "}
              and sign in with your Telegram number.
            </li>
            <li>
              Choose “API development tools” and create an app. Any title and short name will do,
              without the word “Telegram”.
            </li>
            <li>Copy the two values here.</li>
          </ol>
          <CredentialsForm busy={busy} apiId={state.apiId} onSubmit={actions.submitCredentials} />
          <p className="text-center text-xs leading-5 text-(--cg-muted)">
            Stored encrypted in this browser and sent only to Telegram.
          </p>
        </>
      );
    case "phone":
      return (
        <>
          <Heading title="Sign in to CloudGram">Enter your Telegram phone number.</Heading>
          <FieldForm
            label="Phone number"
            submit="Send code"
            busy={busy}
            initial={phone}
            onSubmit={actions.submitPhone}
            input={{ type: "tel", autoComplete: "tel", placeholder: "+1 555 123 4567" }}
          />
          <GlassButton size="lg" disabled={busy} onClick={actions.startQr} className={SECONDARY}>
            Sign in with a QR code
          </GlassButton>
          <p className="text-center text-xs text-(--cg-muted)">
            Using API ID {state.apiId}.{" "}
            <button
              type="button"
              disabled={busy}
              onClick={actions.changeCredentials}
              className="font-semibold text-(--cg-accent-text) underline"
            >
              Change API ID
            </button>
          </p>
        </>
      );
    case "code":
      return (
        <>
          <Heading title="Enter the code">
            {CODE_SENT[sentCode?.delivery ?? "other"]}
            {sentCode?.delivery === "email" && ` (${sentCode.emailPattern}).`}
            <span className="mt-1 block font-semibold text-(--cg-text)">{phone}</span>
          </Heading>
          {/* Boxes need the code's length; without it, a plain field. */}
          {sentCode?.length && sentCode.length <= 8 ? (
            <>
              <CodeInput length={sentCode.length} busy={busy} error={state.error} onComplete={actions.submitCode} />
              <p role="status" className="flex h-5 items-center justify-center gap-2 text-xs text-(--cg-muted)">
                {busy && (
                  <>
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    Checking…
                  </>
                )}
              </p>
            </>
          ) : (
            <FieldForm
              label="Login code"
              submit="Continue"
              busy={busy}
              onSubmit={actions.submitCode}
              input={{
                inputMode: "numeric",
                autoComplete: "one-time-code",
                placeholder: "Code",
                className: "text-center tracking-[0.35em]",
              }}
            />
          )}
          <GlassButton size="lg" disabled={busy} onClick={actions.backToPhone} className={SECONDARY}>
            Change number
          </GlassButton>
        </>
      );
    case "password":
      return (
        <>
          <Heading title="Two-step verification">
            This account has a password. Enter it to continue.
          </Heading>
          <FieldForm
            label="Password"
            submit="Continue"
            busy={busy}
            onSubmit={actions.submitPassword}
            input={{ type: "password", autoComplete: "current-password", placeholder: "Password" }}
          />
          <GlassButton size="lg" disabled={busy} onClick={actions.backToPhone} className={SECONDARY}>
            Start over
          </GlassButton>
        </>
      );
    case "qr":
      return (
        <>
          <Heading title="Scan with Telegram">
            On your phone, open Telegram, go to Settings, then Devices, then Link Desktop Device.
          </Heading>
          <QrImage link={qrLink} />
          <GlassButton size="lg" onClick={actions.backToPhone} className={SECONDARY}>
            Use phone number instead
          </GlassButton>
        </>
      );
    case "consent":
      return (
        <>
          <Heading title="Allow a storage channel">
            CloudGram keeps your files in a private channel in your Telegram account, named
            “CloudGram Storage”.
          </Heading>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-6 text-(--cg-muted)">
            <li>It reads your chat list to find that channel, and creates it if it’s missing.</li>
            <li>Deleting the channel in Telegram deletes the files in it.</li>
          </ul>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              actions.allowChannel();
            }}
          >
            <SubmitButton busy={busy}>Allow and continue</SubmitButton>
          </form>
          <GlassButton size="lg" disabled={busy} onClick={actions.logout} className={SECONDARY}>
            Cancel and log out
          </GlassButton>
        </>
      );
    case "offline":
      return (
        <>
          <Heading title="Can’t connect">
            {state.hasSavedLogin && "Your login is saved on this device."}
          </Heading>
          <GlassButton material="tinted" size="lg" disabled={busy} onClick={actions.retry} className={PRIMARY}>
            Try again
          </GlassButton>
          {state.hasSavedLogin && (
            <GlassButton size="lg" disabled={busy} onClick={actions.logout} className={SECONDARY}>
              Log out
            </GlassButton>
          )}
        </>
      );
    default:
      return (
        <p role="status" className="flex items-center justify-center gap-2 py-6 text-sm text-(--cg-muted)">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Connecting to Telegram…
        </p>
      );
  }
}

export function LoginScreen({ state, actions, notice }: LoginScreenProps) {
  return (
    <div className="cg flex h-dvh overflow-y-auto overscroll-contain p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]">
      <main className="m-auto w-full max-w-[400px] space-y-4">
        <GlassCard className="space-y-5 rounded-[32px] px-6 py-8 sm:px-8">
          <span className="cg-glow mx-auto grid size-12 place-items-center rounded-2xl bg-(--cg-accent) text-(--cg-on-accent)">
            <Cloud className="size-6" strokeWidth={2.2} aria-hidden />
          </span>
          {/* Keyed by step so each screen starts with an empty field. */}
          <AnimatePresence mode="wait" initial={false}>
            <m.div key={state.step} className="space-y-4" {...RISE} transition={GLIDE}>
              <Step state={state} actions={actions} />
            </m.div>
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {state.error && (
              <m.p
                key="error"
                role="alert"
                className="text-center text-sm leading-6 text-(--cg-danger)"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={GLIDE}
              >
                {state.error}
              </m.p>
            )}
          </AnimatePresence>
        </GlassCard>
        {notice && (
          <p className="rounded-2xl bg-(--cg-accent-soft) px-4 py-3 text-center text-xs leading-5 text-(--cg-accent-text)">
            {notice}
          </p>
        )}
        <p className="text-center text-xs leading-5 text-(--cg-muted)">
          CloudGram uses the Telegram API. It isn’t affiliated with Telegram.
        </p>
      </main>
    </div>
  );
}
