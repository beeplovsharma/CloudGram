/**
 * Setting up the vault, or unlocking it. Shown in place of the vault's files
 * while it's closed, and in a dialog when another action needs it open.
 */
import { useState, type FormEvent } from "react";
import { KeyRound, Loader2, LockKeyhole, LockKeyholeOpen, ShieldCheck } from "lucide-react";

/** Matches the controller's VAULT_PASSWORD_MIN. */
const MIN_LENGTH = 8;

const FIELD =
  "h-12 w-full rounded-full border border-(--cg-line) bg-(--cg-field) px-5 text-base outline-none placeholder:text-(--cg-faint) focus:border-(--cg-accent) sm:text-sm";
const PRIMARY =
  "cg-glow flex h-12 w-full items-center justify-center gap-2 rounded-full bg-(--cg-accent) text-sm font-semibold text-(--cg-on-accent) hover:brightness-105 disabled:opacity-50";

export interface VaultGateProps {
  /** "none" sets one up; "locked" asks for the password. */
  mode: "none" | "locked";
  onSetUp: (password: string) => Promise<void>;
  onUnlock: (password: string) => Promise<void>;
  /** Drawn without a panel of its own, inside a dialog. */
  bare?: boolean;
}

export function VaultGate({ mode, onSetUp, onUnlock, bare }: VaultGateProps) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settingUp = mode === "none";
  const mismatch = settingUp && confirm.length > 0 && confirm !== password;
  const ready = settingUp ? password.length >= MIN_LENGTH && confirm === password && understood : password.length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await (settingUp ? onSetUp(password) : onUnlock(password));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Please try again.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  const Icon = settingUp ? ShieldCheck : LockKeyhole;
  return (
    <form
      onSubmit={submit}
      className={bare ? "space-y-4" : "cg-panel mx-auto mt-2 max-w-[420px] space-y-4 rounded-[32px] px-6 py-8 sm:px-8"}
    >
      <span className="cg-glow mx-auto grid size-12 place-items-center rounded-2xl bg-(--cg-accent) text-(--cg-on-accent)">
        <Icon className="size-6" strokeWidth={2.2} aria-hidden />
      </span>
      <div className="space-y-1.5 text-center">
        <h2 className="text-lg font-bold">{settingUp ? "Set up your Vault" : "Vault is locked"}</h2>
        <p className="text-sm leading-6 text-(--cg-muted)">
          {settingUp
            ? "Files in the Vault are encrypted on this device before they reach Telegram. Without the password, no one can read them, not even in Telegram itself."
            : "Enter your Vault password. It locks again after 5 minutes without use."}
        </p>
      </div>

      <input
        type="password"
        aria-label={settingUp ? "New Vault password" : "Vault password"}
        placeholder={settingUp ? `Password, at least ${MIN_LENGTH} characters` : "Password"}
        autoComplete={settingUp ? "new-password" : "current-password"}
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        className={FIELD}
      />
      {settingUp && (
        <>
          <input
            type="password"
            aria-label="Repeat the password"
            placeholder="Repeat the password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            aria-invalid={mismatch}
            className={`${FIELD} ${mismatch ? "border-(--cg-danger)" : ""}`}
          />
          {mismatch && <p className="text-xs text-(--cg-danger)">The passwords don’t match.</p>}
          <label className="flex cursor-pointer items-start gap-3 rounded-2xl bg-(--cg-accent-soft) px-4 py-3 text-xs leading-5 text-(--cg-accent-text)">
            <input
              type="checkbox"
              checked={understood}
              onChange={(event) => setUnderstood(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-(--cg-accent)"
            />
            <span>
              <strong className="font-semibold">There’s no way to reset this password.</strong> If it’s forgotten, files in
              the Vault are lost for good. Keep it somewhere safe.
            </span>
          </label>
        </>
      )}

      {error && (
        <p role="alert" className="text-center text-sm text-(--cg-danger)">
          {error}
        </p>
      )}
      <button type="submit" disabled={!ready || busy} className={PRIMARY}>
        {busy ? (
          <>
            {/* Deriving the key takes a moment, on purpose: it makes guessing slow. */}
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {settingUp ? "Creating…" : "Unlocking…"}
          </>
        ) : (
          <>
            <KeyRound className="size-4" aria-hidden />
            {settingUp ? "Create Vault" : "Unlock"}
          </>
        )}
      </button>
    </form>
  );
}

/** Changes the Vault password. Files aren't encrypted again; only the key that opens them is. */
export function VaultPasswordForm({ onChange, onDone }: { onChange: (current: string, next: string) => Promise<void>; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready = current.length > 0 && next.length >= MIN_LENGTH && confirm === next;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChange(current, next);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 space-y-3">
      <input type="password" aria-label="Current password" placeholder="Current password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} className={FIELD} />
      <input type="password" aria-label="New password" placeholder={`New password, at least ${MIN_LENGTH} characters`} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={FIELD} />
      <input type="password" aria-label="Repeat the new password" placeholder="Repeat the new password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} className={`${FIELD} ${mismatch ? "border-(--cg-danger)" : ""}`} />
      {mismatch && <p className="text-xs text-(--cg-danger)">The new passwords don’t match.</p>}
      <p className="text-xs leading-5 text-(--cg-muted)">There’s still no way to reset it, so keep the new one somewhere safe.</p>
      {error && <p role="alert" className="text-sm text-(--cg-danger)">{error}</p>}
      <button type="submit" disabled={!ready || busy} className={PRIMARY}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <KeyRound className="size-4" aria-hidden />}
        {busy ? "Changing…" : "Change password"}
      </button>
    </form>
  );
}

/**
 * Removes the Vault password, turning the Vault off. Only once it's empty:
 * encrypted files can't be read without the password.
 */
export function VaultRemoveForm({
  files,
  onRemove,
  onDone,
}: {
  /** How many files are still in the Vault. */
  files: number;
  onRemove: (password: string) => Promise<void>;
  onDone: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = files === 0 && password.length > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRemove(password);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Please try again.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 space-y-3">
      {files > 0 ? (
        <p className="rounded-2xl bg-(--cg-accent-soft) px-4 py-3 text-xs leading-5 text-(--cg-accent-text)">
          The Vault still holds {files === 1 ? "1 file" : `${files} files`}. Files in it can’t be read without the password,
          so move them out of the Vault (or delete them) first.
        </p>
      ) : (
        <p className="text-xs leading-5 text-(--cg-muted)">
          This turns the Vault off. You can set it up again later with a new password.
        </p>
      )}
      <input
        type="password"
        aria-label="Current password"
        placeholder="Current password"
        autoComplete="current-password"
        autoFocus
        disabled={files > 0}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className={FIELD}
      />
      {error && <p role="alert" className="text-sm text-(--cg-danger)">{error}</p>}
      <button type="submit" disabled={!ready || busy} className={PRIMARY}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LockKeyholeOpen className="size-4" aria-hidden />}
        {busy ? "Removing…" : "Remove password"}
      </button>
    </form>
  );
}
