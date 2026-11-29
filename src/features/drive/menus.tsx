/**
 * Right-click menus and the dialogs they open. Menus and dialogs render into
 * the drive's themed root (see ThemeRoot), so they pick up its colours and are
 * never clipped by a scrolling list.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { Bookmark, Bot, EllipsisVertical, Folder, Home, Megaphone, Search, Users } from "lucide-react";
import type { ChatTarget } from "@/core/ports/storage";
import { folderName, ROOT } from "@/core/drive/view";
import { useGlide } from "../useGlide";

/** Menu options: the highlight glides between them. */
export const MENU_OPTIONS = '[role^="menuitem"]';
/** The look of a menu's gliding highlight. */
export const MENU_GLIDE = "rounded-xl cg-glass";

export const ThemeRoot = createContext<HTMLElement | null>(null);

const MENU = "cg-panel cg-menu relative z-50 min-w-52 rounded-2xl p-1.5 text-sm";
const ITEM =
  "relative flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50";

export interface MenuEntry {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
  /** Shown faded on the right, such as "Soon". */
  hint?: string;
  disabled?: boolean;
}

/** How long a finger rests on an item before it counts as tap and hold. */
const HOLD_MS = 450;
/** A finger that moves this far is scrolling, not holding. */
const HOLD_SLOP_PX = 10;

/**
 * Opens `items` on right-click (or long-press) of `children`. A null entry
 * draws a divider. With `onLongPress`, a finger held on it does that instead,
 * such as selecting a file; its ⋮ button (MoreButton) still opens the menu.
 */
export function RightClickMenu({
  items,
  children,
  onLongPress,
}: {
  items: (MenuEntry | null)[];
  children: ReactElement;
  onLongPress?: () => void;
}) {
  const root = useContext(ThemeRoot);
  const glide = useGlide(MENU_OPTIONS, MENU_GLIDE);
  /** The menu is open, opened by this trigger. */
  const open = useRef(false);
  /** A finger held down for onLongPress: where it started, and its timer. */
  const hold = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** The hold fired: the finger's lifting mustn't tap the item too. */
  const held = useRef(false);
  const endHold = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  const fireHold = () => {
    endHold();
    if (held.current) return;
    held.current = true;
    navigator.vibrate?.(10);
    onLongPress?.();
  };
  useEffect(() => endHold, []);
  return (
    <ContextMenu.Root onOpenChange={(value) => (open.current = value)}>
      <ContextMenu.Trigger
        asChild
        data-menu-trigger=""
        onPointerDown={(event) => {
          if (event.pointerType !== "touch") return;
          // Menus nest (a file's inside the list's). A touch press starts a
          // long-press timer in every trigger it reaches, so the innermost keeps
          // it to itself; otherwise both menus open at once.
          event.stopPropagation();
          if (!onLongPress) return;
          // Our own hold instead of the menu's: cancelling the event keeps the menu's timer from starting.
          event.preventDefault();
          held.current = false;
          endHold();
          hold.current = { x: event.clientX, y: event.clientY, timer: setTimeout(fireHold, HOLD_MS) };
        }}
        onPointerMove={(event) => {
          const start = hold.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_SLOP_PX) endHold();
        }}
        onPointerUp={endHold}
        onPointerCancel={endHold}
        onContextMenu={(event) => {
          // Android opens a menu of its own on a held finger: that's the hold too.
          if (!onLongPress || (event.nativeEvent as PointerEvent).pointerType !== "touch") return;
          event.preventDefault();
          fireHold();
        }}
        // Lifting the finger after a long-press makes the browser send mouse
        // events and a click (iOS Safari does too). They would focus the file
        // under the menu, which closes the menu, and select or open the file.
        // Cancelling the touch's end cancels all of them.
        onTouchEnd={(event) => {
          if (open.current || held.current) event.preventDefault();
          held.current = false;
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal container={root}>
        <ContextMenu.Content ref={glide.ref} className={MENU} collisionPadding={8}>
          {glide.pill}
          {items.map((item, index) =>
            item ? (
              <ContextMenu.Item key={item.label} className={ITEM} disabled={item.disabled || !item.onSelect} onSelect={item.onSelect}>
                <span className="grid size-4 shrink-0 place-items-center text-(--cg-muted)">{item.icon}</span>
                <span className="flex-1">{item.label}</span>
                {item.hint && <span className="text-xs text-(--cg-faint)">{item.hint}</span>}
              </ContextMenu.Item>
            ) : (
              <ContextMenu.Separator key={`divider-${index}`} className="my-1 h-px bg-(--cg-line)" />
            )
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

const FROM_MORE_BUTTON = new WeakSet<Event>();

/**
 * Whether a right-click came from a ⋮ button: it opens the item's menu
 * without selecting it, as a right-click or long-press does.
 */
export function fromMoreButton(event: { nativeEvent: Event }): boolean {
  return FROM_MORE_BUTTON.has(event.nativeEvent);
}

/**
 * The ⋮ button on phones and tablets: opens the right-click menu of the item
 * it belongs to, under itself, as a tap where there's no right-click. The
 * item is the RightClickMenu it sits in, or the one `find` names.
 */
export function MoreButton(props: { label: string; className?: string; find?: (button: HTMLElement) => Element | null }) {
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <button
      type="button"
      aria-label={props.label}
      // The item's own taps (select, open, drag, long-press) stay out of it.
      onPointerDown={stop}
      onTouchStart={stop}
      onDoubleClick={stop}
      onClick={(event) => {
        event.stopPropagation();
        const button = event.currentTarget;
        const target = props.find ? props.find(button) : button.closest("[data-menu-trigger]");
        const box = button.getBoundingClientRect();
        const opening = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: box.left, clientY: box.bottom });
        FROM_MORE_BUTTON.add(opening);
        target?.dispatchEvent(opening);
      }}
      className={`hidden size-9 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-field) hover:text-(--cg-text) max-sm:grid pointer-coarse:grid ${props.className ?? ""}`}
    >
      <EllipsisVertical className="size-[18px]" />
    </button>
  );
}

export function Modal(props: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const root = useContext(ThemeRoot);
  return (
    <Dialog.Root open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal container={root}>
        <Dialog.Overlay className="cg-fade fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content
          aria-describedby={undefined}
          // Near the top on phones, where the keyboard would cover a centred dialog's field and buttons.
          className="cg-panel cg-menu fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(420px,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[28px] p-5 max-sm:top-[max(0.75rem,env(safe-area-inset-top))] max-sm:translate-y-0"
        >
          <Dialog.Title className="text-base font-semibold">{props.title}</Dialog.Title>
          {props.children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const BUTTON = "h-10 rounded-full px-5 text-sm font-semibold disabled:opacity-50";
const PRIMARY = `${BUTTON} bg-(--cg-accent) text-(--cg-on-accent) hover:brightness-105`;
const SECONDARY = `${BUTTON} text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)`;

/** Runs an async action, keeping the dialog open with the error if it fails. */
function useSubmit<T>(action: (value: T) => Promise<void>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (value: T) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action(value);
      onDone();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function Footer({ busy, error, label, onClose, disabled }: { busy: boolean; error: string | null; label: string; onClose: () => void; disabled?: boolean }) {
  return (
    <>
      {error && <p role="alert" className="mt-3 text-sm text-(--cg-danger)">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" onClick={onClose} className={SECONDARY}>Cancel</button>
        <button type="submit" disabled={busy || disabled} className={PRIMARY}>{busy ? "Saving…" : label}</button>
      </div>
    </>
  );
}

export interface SendRequest {
  title: string;
  /** Saved Messages and recent chats, shown before anything is typed. */
  recent: () => Promise<ChatTarget[]>;
  search: (query: string) => Promise<ChatTarget[]>;
  onSend: (to: ChatTarget) => Promise<void>;
}

const SEARCH_DELAY_MS = 300;

function ChatAvatar({ chat }: { chat: ChatTarget }) {
  const Icon = chat.kind === "self" ? Bookmark : chat.kind === "group" ? Users : chat.kind === "channel" ? Megaphone : chat.kind === "bot" ? Bot : null;
  const initials = chat.title
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-(--cg-accent-soft) text-xs font-bold text-(--cg-accent-text)">
      {Icon ? <Icon className="size-4" /> : initials}
    </span>
  );
}

/** Picks a Telegram chat to send files to: recent ones, or search by name, @username or phone number. */
export function SendDialog({ request, onClose }: { request: SendRequest | null; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [chats, setChats] = useState<ChatTarget[] | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ChatTarget | null>(null);
  const { busy, error, submit } = useSubmit((to: ChatTarget) => request!.onSend(to), onClose);
  const glide = useGlide('[role="option"]', MENU_GLIDE);

  useEffect(() => {
    setQuery("");
    setChosen(null);
  }, [request]);

  useEffect(() => {
    if (!request) return;
    let live = true;
    setLookupError(null);
    const text = query.trim();
    const timer = setTimeout(
      () => {
        (text ? request.search(text) : request.recent()).then(
          (found) => live && setChats(found),
          (failure) => live && setLookupError(failure instanceof Error ? failure.message : "Couldn’t load your chats.")
        );
      },
      text ? SEARCH_DELAY_MS : 0
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request, query]);

  const looksLikePhone = /^\+?[\d\s()-]{7,}$/.test(query.trim());

  return (
    <Modal open={request !== null} onClose={onClose} title={request?.title ?? ""}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (chosen) void submit(chosen);
        }}
      >
        <label className="mt-4 flex h-11 items-center gap-2 rounded-full border border-(--cg-line) bg-(--cg-field) px-4 focus-within:border-(--cg-accent)">
          <Search className="size-4 shrink-0 text-(--cg-muted)" />
          <input
            autoFocus
            aria-label="Search chats, or enter a phone number"
            placeholder="Name, @username or +phone number"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-(--cg-faint) sm:text-sm"
          />
        </label>
        <div ref={glide.ref} role="listbox" aria-label="Chats" className="relative mt-3 max-h-[40dvh] min-h-24 overflow-y-auto rounded-2xl border border-(--cg-line) p-1">
          {glide.pill}
          {chats?.map((chat) => (
            <button
              key={chat.id}
              type="button"
              role="option"
              aria-selected={chosen?.id === chat.id}
              onClick={() => setChosen(chat)}
              onDoubleClick={() => void submit(chat)}
              className={`relative flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left text-sm ${chosen?.id === chat.id ? "bg-(--cg-nav-active)" : ""}`}
            >
              <ChatAvatar chat={chat} />
              <span className="min-w-0">
                <span className={`block truncate ${chosen?.id === chat.id ? "font-semibold text-(--cg-accent-text)" : "font-medium"}`}>{chat.title}</span>
                <span className="block truncate text-xs text-(--cg-muted)">
                  {chat.username ?? { self: "Only you", user: "Person", bot: "Bot", group: "Group", channel: "Channel" }[chat.kind]}
                </span>
              </span>
            </button>
          ))}
          {chats?.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-(--cg-muted)">
              {looksLikePhone
                ? "No Telegram account found for that number, or their privacy settings hide it."
                : "No chats match."}
            </p>
          )}
          {chats === null && !lookupError && <p className="px-3 py-6 text-center text-sm text-(--cg-muted)">Loading chats…</p>}
          {lookupError && <p role="alert" className="px-3 py-6 text-center text-sm text-(--cg-danger)">{lookupError}</p>}
        </div>
        <p className="mt-3 text-xs leading-5 text-(--cg-muted)">
          Sent instantly, without uploading again. If they use CloudGram, the files also show under Shared for them.
        </p>
        <Footer busy={busy} error={error} label={chosen ? `Send to ${chosen.title}` : "Send"} onClose={onClose} disabled={!chosen} />
      </form>
    </Modal>
  );
}

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  /** Drawn in the danger colour, for what can't be undone. */
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

/** Asks before doing something that can't be undone. */
export function ConfirmDialog({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  const { busy, error, submit } = useSubmit(() => request!.onConfirm(), onClose);
  return (
    <Modal open={request !== null} onClose={onClose} title={request?.title ?? ""}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(undefined);
        }}
      >
        <p className="mt-3 text-sm text-(--cg-muted)">{request?.message}</p>
        {error && <p role="alert" className="mt-3 text-sm text-(--cg-danger)">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY}>Cancel</button>
          <button
            type="submit"
            autoFocus
            disabled={busy}
            className={request?.danger ? `${BUTTON} bg-(--cg-danger) text-white hover:brightness-105` : PRIMARY}
          >
            {busy ? "Working…" : request?.confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export interface NameRequest {
  title: string;
  /** Starting text. */
  initial: string;
  confirmLabel: string;
  /** Select the name up to its extension, as file managers do when renaming files. */
  keepExtension?: boolean;
  onSubmit: (name: string) => Promise<void>;
}

/** Asks for a name: new folder, or renaming a file or folder. */
export function NameDialog({ request, onClose }: { request: NameRequest | null; onClose: () => void }) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, submit } = useSubmit((name: string) => request!.onSubmit(name), onClose);

  useEffect(() => {
    if (!request) return;
    setValue(request.initial);
    const { initial, keepExtension } = request;
    const dot = keepExtension ? initial.lastIndexOf(".") : -1;
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(0, dot > 0 ? dot : initial.length);
    });
  }, [request]);

  return (
    <Modal open={request !== null} onClose={onClose} title={request?.title ?? ""}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(value);
        }}
      >
        <input
          ref={input}
          aria-label="Name"
          value={value}
          maxLength={255}
          onChange={(event) => setValue(event.target.value)}
          className="mt-4 h-11 w-full rounded-full border border-(--cg-line) bg-(--cg-field) px-4 text-base outline-none focus:border-(--cg-accent) sm:text-sm"
        />
        <Footer busy={busy} error={error} label={request?.confirmLabel ?? "Save"} onClose={onClose} disabled={!value.trim()} />
      </form>
    </Modal>
  );
}

export interface FolderPick {
  title: string;
  confirmLabel: string;
  /** Where the things being moved or copied are now; marked "current". */
  from: string;
  /** Folder chosen at first. */
  initial: string;
  /** Folders that can't be picked, such as the one already holding them. */
  blocked?: (path: string) => boolean;
  onPick: (folder: string) => Promise<void>;
}

/** Every folder, with all its parents, sorted so children follow parents. */
export function folderTree(paths: Iterable<string>): string[] {
  const all = new Set<string>([ROOT]);
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) all.add(`/${parts.slice(0, i).join("/")}`);
  }
  return [...all].sort((a, b) => (a === ROOT ? -1 : b === ROOT ? 1 : a.localeCompare(b)));
}

export function FolderPickerDialog(props: { pick: FolderPick | null; folders: string[]; onClose: () => void }) {
  const { pick, folders, onClose } = props;
  const [chosen, setChosen] = useState<string>(ROOT);
  const { busy, error, submit } = useSubmit((folder: string) => pick!.onPick(folder), onClose);
  const glide = useGlide('[role="option"]', MENU_GLIDE);
  useEffect(() => setChosen(pick?.initial ?? ROOT), [pick]);
  const tree = useMemo(() => folderTree(folders), [folders]);
  if (!pick) return null;
  const blocked = (path: string) => pick.blocked?.(path) ?? false;

  return (
    <Modal open onClose={onClose} title={pick.title}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit(chosen);
        }}
      >
        <div ref={glide.ref} role="listbox" aria-label="Folders" className="relative mt-4 max-h-[45dvh] overflow-y-auto rounded-2xl border border-(--cg-line) p-1">
          {glide.pill}
          {tree.map((path) => {
            const depth = path === ROOT ? 0 : path.split("/").length - 1;
            const selected = chosen === path;
            const off = blocked(path);
            return (
              <button
                key={path}
                type="button"
                role="option"
                aria-selected={selected}
                aria-disabled={off}
                disabled={off}
                onClick={() => setChosen(path)}
                onDoubleClick={() => {
                  setChosen(path);
                  void submit(path);
                }}
                style={{ paddingLeft: `${12 + depth * 16}px` }}
                className={`relative flex h-9 w-full items-center gap-2 rounded-xl pr-3 text-left text-sm disabled:opacity-40 ${selected ? "bg-(--cg-nav-active) font-semibold text-(--cg-accent-text)" : ""}`}
              >
                {path === ROOT ? <Home className="size-4 shrink-0" /> : <Folder className="size-4 shrink-0" />}
                <span className="truncate">{path === ROOT ? "My Drive" : folderName(path)}</span>
                {path === pick.from && <span className="ml-auto text-xs text-(--cg-faint)">current</span>}
              </button>
            );
          })}
        </div>
        <Footer busy={busy} error={error} label={pick.confirmLabel} onClose={onClose} disabled={blocked(chosen)} />
      </form>
    </Modal>
  );
}
