import "./theme.css";
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  Archive,
  ArchiveRestore,
  CheckSquare,
  Copy,
  Download,
  FolderInput,
  FolderOpen,
  FolderUp,
  FolderPlus,
  KeyRound,
  LockKeyhole,
  LockKeyholeOpen,
  LayoutGrid,
  List,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  User,
  UserMinus,
  Star,
  StarOff,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { isWithin } from "@/core/drive/catalog";
import { parentOf, type DownloadTask, type FolderRemoval, type UploadTask } from "@/core/drive/controller";
import type { SpeedChoice } from "@/core/drive/autoSpeed";
import type { ChatTarget, TransferSpeed, TransferStats } from "@/core/ports/storage";
import type {
  DriveItem,
  PinnedFolder,
  Section,
  StorageUsage,
  Theme,
  TrashedFolder,
  ViewMode,
} from "@/core/drive/types";
import { canOpen, childFolders, folderName, listFiles, ROOT, sharedFolders } from "@/core/drive/view";
import { FileGrid, FileTable, type PickKeys } from "./FileList";
import {
  ConfirmDialog,
  FolderPickerDialog,
  Modal,
  NameDialog,
  SendDialog,
  RightClickMenu,
  fromMoreButton,
  ThemeRoot,
  type ConfirmRequest,
  type SendRequest,
  type FolderPick,
  type MenuEntry,
  type NameRequest,
} from "./menus";
import { FolderCards, type FolderPickKeys } from "./FolderCards";
import { droppedTree, fromFolderPicker, type FolderFile, type PickedTree } from "./folderUpload";
import { MediaViewer } from "./MediaViewer";
import { createHandle } from "@ramka/react/lightbox";
import { UpdateCard } from "./UpdateCard";
import { PendingCard } from "./PendingCard";
import { AboutDialog } from "./AboutDialog";
import { CircleReveal } from "./CircleReveal";
import { useBackNavigation } from "./useBackNavigation";
import type { SubtitleSource } from "./VideoPlayer";
import type { Remuxer } from "@/adapters/browser/remuxPlayback";
import type { EmbeddedSubtitles } from "@/adapters/browser/embeddedSubtitles";
import { subtitlesFor } from "@/core/drive/subtitles";
import { VaultGate, VaultPasswordForm, VaultRemoveForm } from "./VaultGate";
import { sectionLabel } from "./sections";
import { Sidebar } from "./Sidebar";
import { TopBar, type NewMenuActions, NewButton } from "./TopBar";
import { UploadPanel, type UploadActions } from "./UploadPanel";
import { GLIDE, POP } from "../motion";
import { SlidingPill } from "../SlidingPill";

export interface DriveScreenProps {
  items: DriveItem[];
  /** Folders in the trash, shown there as folders rather than as all their files. */
  trashedFolders?: TrashedFolder[];
  /** Files the user sent from CloudGram, still in their chats; shown under Shared by me. */
  sent?: DriveItem[];
  /** Every folder that exists, so empty ones can be shown. */
  folderPaths: string[];
  pinned: PinnedFolder[];
  storage: StorageUsage;
  newMenu?: NewMenuActions;
  /** Stores picked or dropped files in `folder`. Leave out to disable uploads. */
  onUpload?: (files: File[], folder: string) => void;
  /**
   * Stores a picked or dropped folder in `folder`, keeping its folders. Each
   * file's path starts with the folder's own name. Rejects with a message.
   */
  onUploadFolder?: (files: FolderFile[], folder: string, emptyFolders: string[]) => Promise<void>;
  uploads?: UploadTask[];
  downloads?: DownloadTask[];
  /**
   * Saves a file to the device; called straight from the click. Throws with a
   * message for the user when it can't start.
   */
  onDownload?: (id: string) => void;
  /** Saves several files, asking once where. Rejects with a message for the user. */
  onDownloadMany?: (ids: string[]) => Promise<void>;
  /** Why a file can't be downloaded, or null when it can. */
  downloadBlocked?: (item: DriveItem) => string | null;
  /** A file's preview as JPEG bytes, or null when it has none. */
  thumbnail?: (item: DriveItem) => Promise<Uint8Array | null>;
  /** The encrypted Vault. Leave out where there isn't one. */
  vault?: {
    status: "none" | "locked" | "unlocked";
    setUp: (password: string) => Promise<void>;
    unlock: (password: string) => Promise<void>;
    lock: () => void;
    changePassword: (current: string, next: string) => Promise<void>;
    /** Turns the Vault off, once it's empty. */
    removePassword: (password: string) => Promise<void>;
    /** Encrypts files from the device into the Vault. */
    upload: (files: File[]) => Promise<void>;
    /** Encrypts drive files into the Vault, deleting the originals after. */
    moveIn: (ids: string[]) => Promise<void>;
    /** Decrypts Vault files into `folder`, deleting the encrypted copies after. */
    moveOut: (ids: string[], folder: string) => Promise<void>;
  };
  /** Sending files to Telegram chats, and files others sent from CloudGram. */
  sharing?: {
    recent: () => Promise<ChatTarget[]>;
    search: (query: string) => Promise<ChatTarget[]>;
    send: (ids: string[], to: ChatTarget) => Promise<void>;
    /** Copies files shared with the user into their drive, in `folder`. */
    keep: (ids: string[], folder: string) => Promise<void>;
    /** Sends everything in a folder, keeping its folders for the recipient. */
    sendFolder: (path: string, to: ChatTarget) => Promise<void>;
    /** Deletes sent files from the chats they went to, for everyone there. */
    unshare: (ids: string[]) => Promise<void>;
    /** Unshares everything sent to one chat. */
    unshareChat: (chat: string) => Promise<void>;
    /** Looks again for files shared with the user. */
    refresh: () => void;
    status: "idle" | "loading" | "ready" | "error";
    error: string | null;
  };
  /** Plays images, videos and audio: a URL for the file, or null when it can't. */
  /** Transfers that didn't finish when the app last closed, to offer again. */
  pending?: {
    items: (
      | { kind: "upload"; key: string; name: string; size: number; folder: string; origin?: string }
      | { kind: "download"; key: string; name: string; size: number; fileId: string }
    )[];
    /** These were restarted: stop offering them. */
    resolve: (keys: string[]) => void;
    discard: () => void;
    /**
     * Opens the uploads' files again where they were picked (those with an
     * origin), and carries on with them. From a click: the browser may ask to
     * allow it. Says how many carried on, how many files are gone, and how
     * many still wait to be allowed.
     */
    resumeUploads?: () => Promise<{ resumed: number; missing: number; waiting: number }>;
  };
  /** This platform's own file picker, whose files carry on after a restart; without it, the page's file input. */
  pickUploads?: (folder: string) => void;
  /** Notes a drop's files so they can be opened again after a restart. Called straight from the drop event. */
  noteDrop?: (data: DataTransfer) => void;
  /** The desktop app's updates; absent on the web. */
  appUpdate?: {
    version: string | null;
    /** A newer version on offer. */
    available: string | null;
    checking: boolean;
    progress: number | null | undefined;
    error: string | null;
    upToDate: boolean;
    check: () => void;
    install: () => void;
    dismiss: () => void;
  };
  media?: {
    open: (item: DriveItem) => Promise<string | null>;
    release: (url: string) => void;
    /** A small file's bytes, such as subtitles. */
    read: (item: DriveItem) => Promise<Uint8Array>;
    /** Reads a video's tracks, to play it with another audio track. */
    remux?: (item: DriveItem) => Promise<Remuxer | null>;
    /** Subtitles inside an MKV or WebM video while it's open. */
    embedded?: (item: DriveItem) => EmbeddedSubtitles | null;
  };
  transfer?: TransferStats | null;
  uploadSpeed?: { choice: SpeedChoice; active: TransferSpeed };
  onUploadSpeedChange?: (choice: SpeedChoice) => void;
  uploadActions?: UploadActions;
  /** File actions offered on right-click. Each rejects with a message for the user. */
  fileActions?: {
    onRename: (id: string, name: string) => Promise<void>;
    onMove: (ids: string[], folder: string) => Promise<void>;
    onCopy: (ids: string[], folder: string) => Promise<void>;
    /** Each folder action resolves to the folder's path afterwards. */
    onCreateFolder: (parent: string, name: string) => Promise<string>;
    onRenameFolder: (path: string, name: string) => Promise<string>;
    onMoveFolder: (path: string, parent: string) => Promise<string>;
    onTrash: (ids: string[]) => Promise<void>;
    onRestore: (ids: string[]) => Promise<void>;
    onArchive: (ids: string[]) => Promise<void>;
    onUnarchive: (ids: string[]) => Promise<void>;
    onStar: (ids: string[]) => Promise<void>;
    onUnstar: (ids: string[]) => Promise<void>;
    /** Removes files for good, with their stored messages. */
    onDeleteForever: (ids: string[]) => Promise<void>;
    onEmptyTrash: () => Promise<void>;
    /** A trashed folder, by id: back where it was, or gone for good. */
    onRestoreFolder: (id: string) => Promise<void>;
    onDeleteFolderForever: (id: string) => Promise<void>;
    /** Trashes or archives everything in a folder; the result undoes it. */
    onTrashFolder: (path: string) => Promise<FolderRemoval>;
    onArchiveFolder: (path: string) => Promise<FolderRemoval>;
    onUndoFolder: (removal: FolderRemoval) => Promise<void>;
  };
  /** Reloads the file list. */
  onRefresh?: () => void;
  /** Shown instead of the file list while the catalog loads or fails to. */
  loadState?: { status: "loading" | "error"; message: string; onRetry?: () => void };
  theme: Theme;
  /** `origin` is the point the change was made from, for the theme reveal. */
  onThemeChange: (theme: Theme, origin?: { x: number; y: number }) => void;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  /** The desktop sidebar narrowed to icons. Ctrl+B or ⌘B toggles it. */
  sidebarCollapsed?: boolean;
  onSidebarCollapsedChange?: (collapsed: boolean) => void;
  onLogout?: () => void;
}

interface Notice {
  text: string;
  error: boolean;
  /** Offered as an Undo button. */
  undo?: () => void;
}

const CRUMB =
  "rounded-lg px-1 -mx-1 text-(--cg-muted) hover:text-(--cg-text) data-[drop]:bg-(--cg-accent-soft) data-[drop]:text-(--cg-accent-text)";
const LABEL = "mt-[30px] mb-2.5 text-[13px] leading-5 font-semibold text-(--cg-muted)";

/** Drag types for moving within the drive, apart from files dragged in from the computer. */
const FILE_DRAG = "application/x-cloudgram-file";
const FOLDER_DRAG = "application/x-cloudgram-folder";

/** Files carry every folder they come from: a selection can span several, in search. */
type Dragged = { kind: "file"; ids: string[]; name: string; from: string[] } | { kind: "folder"; path: string };

/** Pixels the pointer moves before a press on empty space becomes a selection box. */
const MARQUEE_THRESHOLD = 4;
/** Within this distance of the list's top or bottom edge, a selection box scrolls it. */
const MARQUEE_SCROLL_EDGE = 48;

const VIEWS = [
  { id: "list", label: "List view", icon: List },
  { id: "grid", label: "Grid view", icon: LayoutGrid },
] as const;

export function DriveScreen(props: DriveScreenProps) {
  const { items, folderPaths, pinned, storage, newMenu: menu = {} } = props;
  const { onUpload: onUploadToDrive, onUploadFolder: onUploadTreeToDrive, uploads = [], uploadActions, loadState } = props;
  const { vault } = props;
  const { downloads = [], onDownload, onDownloadMany, downloadBlocked, thumbnail, media, sharing } = props;
  const { fileActions, onRefresh } = props;
  const { transfer = null, uploadSpeed = { choice: "auto", active: "standard" }, onUploadSpeedChange } = props;
  const { theme, onThemeChange, view, onViewChange, onLogout } = props;
  const { sidebarCollapsed = false, onSidebarCollapsedChange } = props;
  const dark = theme === "dark";
  const [section, setSection] = useState<Section>("my-files");
  /** The trashed folder open in Trash, by id. */
  const [openTrashed, setOpenTrashed] = useState<string | null>(null);
  /** Shared: what others sent the user, or what the user sent, by person. */
  const [sharedView, setSharedView] = useState<"with-me" | "by-me">("with-me");
  /** The chat open under Shared by me, by id. */
  const [openPerson, setOpenPerson] = useState<string | null>(null);
  const [folder, setFolder] = useState(ROOT);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  /** Where the menu button is: on phones the sidebar opens out of it in a circle, and closes back into it. */
  const [menuOrigin, setMenuOrigin] = useState({ x: 32, y: 40 });
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const viewToggle = useRef<HTMLDivElement>(null);
  const [themeRoot, setThemeRoot] = useState<HTMLElement | null>(null);
  const [naming, setNaming] = useState<NameRequest | null>(null);
  const [picking, setPicking] = useState<FolderPick | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirming, setConfirming] = useState<ConfirmRequest | null>(null);
  const [sending, setSending] = useState<SendRequest | null>(null);
  /** Asking for the Vault password (or to set one up), then doing what needed it. */
  const [vaultPrompt, setVaultPrompt] = useState<{ then: () => void } | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [removingPassword, setRemovingPassword] = useState(false);
  const inVault = section === "vault";
  const vaultOpen = vault?.status === "unlocked";
  /** Uploads go into the Vault while it's open on screen, and nowhere while it's closed. */
  const onUpload =
    inVault
      ? vaultOpen
        ? (files: File[]) => void vault.upload(files).catch(reportError)
        : undefined
      : onUploadToDrive;
  /** Folders keep their tree in the drive; the Vault has no folders, so they go in as their files. */
  const onUploadTree: ((tree: PickedTree, folder: string) => void) | undefined = inVault
    ? onUpload && ((tree) => onUpload(tree.files.map((entry) => entry.file), ROOT))
    : onUploadTreeToDrive &&
      ((tree, folder) => {
        const count = tree.files.length;
        void onUploadTreeToDrive(tree.files, folder, tree.emptyFolders).then(
          () => count === 0 && setNotice({ text: "Folder added. It has no files.", error: false }),
          reportError
        );
      });
  const [dropOver, setDropOver] = useState<string | null>(null);
  const [viewing, setViewing] = useState<DriveItem | null>(null);
  /** The image viewer, which opens out of the image's preview in the list. */
  const [imageViewer] = useState(() => createHandle());
  /** Selected files, by id. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Selected folders, by path: the folder cards in My Drive. */
  const [selectedFolders, setSelectedFolders] = useState<ReadonlySet<string>>(() => new Set());
  /** Where a Shift+click range starts: the last file clicked on its own. */
  const anchor = useRef<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  /**
   * A mouse or pen. On touch screens, dragging a row would hijack long-press,
   * which opens the menu there; moving goes through Move to… instead.
   */
  const finePointer = useMemo(() => typeof matchMedia !== "function" || matchMedia("(pointer: fine)").matches, []);
  /** The selection box being drawn, in viewport coordinates. */
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  /** What is being dragged inside the drive. Drag data can't be read until the drop. */
  const dragged = useRef<Dragged | null>(null);
  /** Folder the file picker uploads into; set just before it opens. */
  const uploadTarget = useRef<string>(ROOT);

  const searching = query.trim() !== "";
  const browsing = section === "my-files" && !searching;
  const trashedFolders = useMemo(() => props.trashedFolders ?? [], [props.trashedFolders]);
  const inTrash = section === "trash";
  const trashedOpen = inTrash ? (trashedFolders.find((dir) => dir.id === openTrashed) ?? null) : null;
  const sent = useMemo(() => props.sent ?? [], [props.sent]);
  const byMe = section === "shared" && sharedView === "by-me";
  /** Shared with me keeps the folders files were sent in, browsed with `folder`. */
  const browsingShared = section === "shared" && !byMe && !searching;
  /** People and chats the user sent files to, with how many are still there, most recent first. */
  const people = useMemo(() => {
    const byChat = new Map<string, { chat: string; title: string; count: number }>();
    for (const file of sent) {
      if (!file.sentTo) continue;
      const entry = byChat.get(file.sentTo.chat) ?? { chat: file.sentTo.chat, title: file.sentTo.title, count: 0 };
      entry.count++;
      byChat.set(file.sentTo.chat, entry);
    }
    return [...byChat.values()];
  }, [sent]);
  const personOpen = byMe ? (people.find((person) => person.chat === openPerson) ?? null) : null;
  const files = useMemo(() => {
    if (!byMe) return listFiles(items, { section, folder, query, trashedDir: trashedOpen?.id });
    const needle = query.trim().toLocaleLowerCase();
    if (needle) return sent.filter((file) => file.name.toLocaleLowerCase().includes(needle));
    return personOpen ? sent.filter((file) => file.sentTo?.chat === personOpen.chat) : [];
  }, [byMe, items, sent, section, folder, query, trashedOpen?.id, personOpen]);
  /** People shown as cards under Shared by me. */
  const personCards = byMe && !searching && !personOpen ? people : [];
  /** Trashed folders, shown as folders at the top of Trash. */
  const trashCards = inTrash && !searching && !trashedOpen ? trashedFolders : [];
  const folders = useMemo(
    () => (browsing ? childFolders(items, folderPaths, folder) : []),
    [browsing, items, folderPaths, folder]
  );
  const sharedCards = useMemo(
    () => (browsingShared ? sharedFolders(items, folder) : []),
    [browsingShared, items, folder]
  );

  const open = (nextSection: Section, nextFolder: string = ROOT) => {
    if (nextSection === "shared") sharing?.refresh();
    setSection(nextSection);
    setOpenTrashed(null);
    setOpenPerson(null);
    setFolder(nextFolder);
    setQuery("");
    setMenuOpen(false);
  };
  const openFolder = (path: string) => open("my-files", path);

  // Files go into the folder being browsed, or the top level from other views.
  const uploadFolder = browsing ? folder : ROOT;
  const pickFilesFor = (target: string) => {
    if (props.pickUploads) return props.pickUploads(target);
    uploadTarget.current = target;
    picker.current?.click();
  };
  const pickFolderFor = (target: string) => {
    uploadTarget.current = target;
    folderPicker.current?.click();
  };
  const newMenu: NewMenuActions = {
    ...menu,
    ...(onUpload ? { onUpload: () => pickFilesFor(uploadFolder) } : {}),
    ...(onUploadTree ? { onUploadFolder: () => pickFolderFor(uploadFolder) } : {}),
    ...(fileActions ? { onNewFolder: () => startNewFolder(uploadFolder) } : {}),
  };

  const allFolders = useMemo(
    () => [...folderPaths, ...items.filter((item) => !item.trashed).map((item) => item.folderPath)],
    [folderPaths, items]
  );

  useEffect(() => {
    if (!notice) return;
    // Longer when there's something to read or undo.
    const timer = setTimeout(() => setNotice(null), notice.error || notice.undo ? 6000 : 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const reportError = (error: unknown) =>
    setNotice({ text: error instanceof Error ? error.message : "Something went wrong.", error: true });

  /** Does `action` once the Vault is open: right away, or after asking for its password. */
  const withVault = (action: () => void) => {
    if (!vault) return;
    if (vault.status === "unlocked") action();
    else setVaultPrompt({ then: action });
  };

  /** Encrypts files into the Vault (asking for its password first if need be). */
  const moveIntoVault = (chosen: DriveItem[]) =>
    withVault(() => {
      const ids = chosen.map((file) => file.id);
      const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
      clearSelection();
      vault!
        .moveIn(ids)
        .then(() => setNotice({ text: `Moving ${what} into the Vault…`, error: false }), reportError);
    });

  const vaultEntry = (chosen: DriveItem[]): MenuEntry[] =>
    vault && chosen.every((file) => !file.shared && !file.vault && file.parts?.length)
      ? [{ label: "Move to Vault", icon: <LockKeyhole className="size-4" />, onSelect: () => moveIntoVault(chosen) }]
      : [];

  /** What can be done to Vault files: open, save, rename, take out, or delete. */
  const vaultFileEntries = (chosen: DriveItem[]): MenuEntry[] => {
    if (!vault) return [];
    const ids = chosen.map((file) => file.id);
    const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
    return [
      {
        label: "Move out of Vault",
        icon: <LockKeyholeOpen className="size-4" />,
        onSelect: () =>
          setPicking({
            title: `Move ${what} out of the Vault to…`,
            confirmLabel: "Decrypt here",
            from: "",
            initial: ROOT,
            onPick: async (target) => {
              await vault.moveOut(ids, target);
              clearSelection();
              setNotice({ text: `Decrypting ${what} into ${label(target)}…`, error: false });
            },
          }),
      },
      ...(fileActions
        ? [
            {
              label: "Delete forever",
              icon: <Trash2 className="size-4" />,
              onSelect: () =>
                setConfirming({
                  title: "Delete forever?",
                  message: `${what} will be deleted from your Telegram channel. This can’t be undone.`,
                  confirmLabel: "Delete forever",
                  danger: true,
                  onConfirm: async () => {
                    await fileActions.onDeleteForever(ids);
                    clearSelection();
                  },
                }),
            },
          ]
        : []),
    ];
  };

  /** Runs an action started without a dialog, such as a drop, and reports how it went. */
  const report = (action: Promise<unknown>, done: string, undo?: () => Promise<unknown>) =>
    action.then(
      () => setNotice({ text: done, error: false, undo: undo && (() => void report(undo(), "Undone")) }),
      (error) => setNotice({ text: error instanceof Error ? error.message : "Something went wrong.", error: true })
    );

  /** Keeps the view on a folder that was just renamed or moved, or that is inside one. */
  const follow = (from: string, to: string) => {
    if (section === "my-files" && isWithin(folder, from)) setFolder(to + folder.slice(from.length));
  };

  const label = (path: string) => (path === ROOT ? "My Drive" : folderName(path));

  /** Trashes or archives a folder, stepping out of it first if it's open, with Undo. */
  const removeFolder = (path: string, remove: (path: string) => Promise<FolderRemoval>, done: string) => {
    if (!fileActions) return;
    remove(path).then(
      (removal) => {
        if (section === "my-files" && isWithin(folder, path)) setFolder(parentOf(path));
        const count = removal.ids.length;
        const contents = count ? ` and ${count === 1 ? "1 file" : `${count} files`} in it` : "";
        setNotice({
          text: `${done} “${folderName(path)}”${contents}`,
          error: false,
          undo: () => void report(fileActions.onUndoFolder(removal), "Undone"),
        });
      },
      (error) => setNotice({ text: error instanceof Error ? error.message : "Something went wrong.", error: true })
    );
  };

  const startNewFolder = (parent: string) =>
    fileActions &&
    setNaming({
      title: "New folder",
      initial: "Untitled folder",
      confirmLabel: "Create",
      onSubmit: async (name) => void (await fileActions.onCreateFolder(parent, name)),
    });

  /** Starts a download, reporting why if it can't. */
  const startDownload = (id: string) => {
    try {
      onDownload?.(id);
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Couldn’t start the download.", error: true });
    }
  };

  const openFile = media ? (file: DriveItem) => canOpen(file) && setViewing(file) : undefined;
  /** What the viewer steps through: the openable files in view, in order. */
  const viewable = useMemo(() => (media ? files.filter(canOpen) : []), [media, files]);
  /** Subtitle files beside a video, wherever it was opened from. */
  const videoSubtitles = useMemo(
    () =>
      media &&
      ((video: DriveItem): SubtitleSource[] =>
        subtitlesFor(video, video.sentTo ? sent : items).map(({ file, tag, matched }) => ({
          id: file.id,
          fileName: file.name,
          tag,
          matched,
          read: () => media.read(file),
        }))),
    [media, items, sent]
  );

  // Locking the Vault closes any of its files on screen.
  useEffect(() => {
    if (!vaultOpen && viewing?.vault) setViewing(null);
  }, [vaultOpen, viewing]);

  // A selection belongs to one place; moving elsewhere clears it.
  useEffect(() => {
    setSelected(new Set());
    setSelectedFolders(new Set());
    anchor.current = null;
  }, [section, folder, query]);
  /** The selected files still in view, in list order. */
  const selectedFiles = useMemo(() => files.filter((file) => selected.has(file.id)), [files, selected]);
  /** Folders can be selected where they can be moved and trashed: My Drive. */
  const foldersSelectable = Boolean(fileActions) && browsing;
  /** The selected folders still in view, in order. */
  const selectedFolderPaths = useMemo(
    () => (foldersSelectable ? folders.filter((summary) => selectedFolders.has(summary.path)).map((summary) => summary.path) : []),
    [foldersSelectable, folders, selectedFolders]
  );
  /** Everything selected: files and folders. */
  const selectedCount = selectedFiles.length + selectedFolderPaths.length;
  const clearSelection = () => {
    setSelected(new Set());
    setSelectedFolders(new Set());
  };

  // Back (Android's button, the browser's) closes what's open, then returns to the previous place.
  useBackNavigation(
    { section, folder, trashed: openTrashed, person: openPerson, shared: sharedView },
    (place) => {
      setSection(place.section);
      setFolder(place.folder);
      setOpenTrashed(place.trashed);
      setOpenPerson(place.person);
      setSharedView(place.shared);
      setQuery("");
    },
    [
      { id: "selection", open: selectedCount > 0, close: clearSelection, resetsOnNav: true },
      { id: "menu", open: menuOpen, close: () => setMenuOpen(false) },
      { id: "viewer", open: viewing !== null, close: () => setViewing(null) },
      { id: "name", open: naming !== null, close: () => setNaming(null) },
      { id: "pick", open: picking !== null, close: () => setPicking(null) },
      { id: "confirm", open: confirming !== null, close: () => setConfirming(null) },
      { id: "send", open: sending !== null, close: () => setSending(null) },
      { id: "vault", open: vaultPrompt !== null, close: () => setVaultPrompt(null) },
      { id: "password", open: changingPassword, close: () => setChangingPassword(false) },
      { id: "remove-password", open: removingPassword, close: () => setRemovingPassword(false) },
      { id: "about", open: aboutOpen, close: () => setAboutOpen(false) },
    ]
  );

  /** Re-picking files for uploads that didn't finish. */
  const pendingPicker = useRef<HTMLInputElement>(null);
  const pending = props.pending;
  /** Downloads that didn't finish: again, for those still in the drive. */
  const resumePendingDownloads = () => {
    if (!pending || !onDownloadMany) return;
    const wanted = pending.items.filter((entry) => entry.kind === "download");
    const present = new Set(items.map((item) => item.id));
    const ids = wanted.flatMap((entry) => (entry.kind === "download" && present.has(entry.fileId) ? [entry.fileId] : []));
    pending.resolve(wanted.map((entry) => entry.key));
    const gone = wanted.length - ids.length;
    if (gone) setNotice({ text: `${gone === 1 ? "1 file is" : `${gone} files are`} no longer in your drive.`, error: false });
    if (ids.length) void onDownloadMany(ids).catch(reportError);
  };
  /** Uploads that didn't finish, carried on from their files where they were picked. */
  const resumePendingUploads = () => {
    if (!pending?.resumeUploads) return;
    void pending.resumeUploads().then(({ missing, waiting }) => {
      if (missing) {
        setNotice({
          text: `${missing === 1 ? "1 file wasn’t" : `${missing} files weren’t`} found where ${missing === 1 ? "it was" : "they were"}. Choose ${missing === 1 ? "it" : "them"} to finish.`,
          error: false,
        });
      } else if (waiting) {
        setNotice({ text: "Allow CloudGram to open the files to carry on.", error: false });
      }
    }, reportError);
  };
  /** Files picked again for uploads that didn't finish: matched by name and size, each back to its folder. */
  const finishPendingUploads = (picked: File[]) => {
    if (!pending || !onUploadToDrive) return;
    const byFolder = new Map<string, File[]>();
    const matched: string[] = [];
    const left = [...picked];
    for (const entry of pending.items) {
      if (entry.kind !== "upload") continue;
      const index = left.findIndex((file) => file.name === entry.name && file.size === entry.size);
      if (index < 0) continue;
      const [file] = left.splice(index, 1);
      byFolder.set(entry.folder, [...(byFolder.get(entry.folder) ?? []), file]);
      matched.push(entry.key);
    }
    for (const [target, files] of byFolder) onUploadToDrive(files, target);
    pending.resolve(matched);
    if (left.length) {
      setNotice({
        text: `${left.length === 1 ? "1 file doesn’t" : `${left.length} files don’t`} match an unfinished upload, so ${left.length === 1 ? "it was" : "they were"} left out.`,
        error: false,
      });
    }
  };

  /**
   * A click or tap on a folder card opens it. ⌘ or Ctrl, or a tap while
   * something is selected, adds or removes it instead.
   */
  const pickFolder = (path: string, keys: FolderPickKeys) => {
    const toggle = keys.toggle || (keys.touch && (selected.size > 0 || selectedFolders.size > 0));
    if (!toggle) return openFolder(path);
    setSelectedFolders((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  };
  /** Tap and hold on a folder: selects it (or unselects it). */
  const holdFolder = (path: string) =>
    setSelectedFolders((current) => {
      const next = new Set(current);
      if (next.has(path) && next.size + selected.size > 1) next.delete(path);
      else next.add(path);
      return next;
    });

  /** Tap and hold on a phone: selects the file (or unselects it), after which each tap adds or removes one. */
  const holdToSelect = (file: DriveItem) => {
    anchor.current = file.id;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(file.id) && next.size + selectedFolders.size > 1) next.delete(file.id);
      else next.add(file.id);
      return next;
    });
  };
  /** A click on a file: select it alone (and open media), toggle it, or select a range. */
  const pick = (file: DriveItem, keys: PickKeys) => {
    // On a phone, once something is selected, each tap adds or removes a file.
    const toggle = keys.toggle || (keys.touch && (selected.size > 0 || selectedFolders.size > 0));
    const { range } = keys;
    if (!toggle) setSelectedFolders(new Set());
    const from = range && anchor.current ? files.findIndex((f) => f.id === anchor.current) : -1;
    const to = files.findIndex((f) => f.id === file.id);
    if (from >= 0 && to >= 0) {
      const ids = files.slice(Math.min(from, to), Math.max(from, to) + 1).map((f) => f.id);
      setSelected((current) => new Set([...(toggle ? current : []), ...ids]));
      return;
    }
    // On a phone, a plain tap never selects: it opens what can be opened. Tap and hold selects.
    if (keys.touch && !toggle && !range) {
      if (openFile && canOpen(file)) openFile(file);
      return;
    }
    anchor.current = file.id;
    if (toggle) {
      setSelected((current) => {
        const next = new Set(current);
        if (!next.delete(file.id)) next.add(file.id);
        return next;
      });
      return;
    }
    setSelected(new Set([file.id]));
    if (openFile && canOpen(file)) openFile(file);
  };

  /** "Send to…" and, for files shared with the user, "Add to My Drive". */
  const sharingEntries = (chosen: DriveItem[]): MenuEntry[] => {
    if (!sharing || chosen.some((file) => !file.parts?.length)) return [];
    const ids = chosen.map((file) => file.id);
    const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
    const entries: MenuEntry[] = [];
    if (chosen.every((file) => file.shared)) {
      entries.push({
        label: "Add to My Drive",
        icon: <FolderPlus className="size-4" />,
        onSelect: () => {
          clearSelection();
          void report(sharing.keep(ids, ROOT), `Added ${what} to My Drive`);
        },
      });
    }
    if (chosen.every((file) => !file.trashed)) {
      entries.push({
        label: "Send to…",
        icon: <Send className="size-4" />,
        onSelect: () =>
          setSending({
            title: `Send ${what} to…`,
            recent: sharing.recent,
            search: sharing.search,
            onSend: async (to) => {
              await sharing.send(ids, to);
              clearSelection();
              setNotice({ text: `Sent ${what} to ${to.title}`, error: false });
            },
          }),
      });
    }
    return entries;
  };

  /** Add to Starred, or Remove when every file chosen is starred already. */
  const starEntry = (chosen: DriveItem[]): MenuEntry => {
    const ids = chosen.map((file) => file.id);
    const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
    const starred = chosen.every((file) => file.starred);
    return starred
      ? {
          label: "Remove from Starred",
          icon: <StarOff className="size-4" />,
          onSelect: () => {
            clearSelection();
            void report(fileActions!.onUnstar(ids), `Removed ${what} from Starred`, () => fileActions!.onStar(ids));
          },
        }
      : {
          label: "Add to Starred",
          icon: <Star className="size-4" />,
          onSelect: () => {
            clearSelection();
            void report(fileActions!.onStar(ids), `Starred ${what}`, () => fileActions!.onUnstar(ids));
          },
        };
  };

  /** What can be done to several files at once: the selection bar and its right-click menu. */
  const bulkEntries = (chosen: DriveItem[]): MenuEntry[] => {
    const ids = chosen.map((file) => file.id);
    const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
    const done = (action: Promise<unknown>, text: string, undo?: () => Promise<unknown>) => {
      clearSelection();
      void report(action, text, undo);
    };
    const entries: MenuEntry[] = [];
    if (chosen.some((file) => file.vault)) {
      const download: MenuEntry[] = onDownloadMany
        ? [
            {
              label: "Download",
              icon: <Download className="size-4" />,
              onSelect: () => void onDownloadMany(ids).catch(reportError),
            },
          ]
        : [];
      return [...download, ...vaultFileEntries(chosen)];
    }
    if (chosen.some((file) => file.sentTo)) {
      const download: MenuEntry[] = onDownloadMany
        ? [{ label: "Download", icon: <Download className="size-4" />, onSelect: () => void onDownloadMany(ids).catch(reportError) }]
        : [];
      return [...download, ...unshareEntries(chosen)];
    }
    // Files shared with the user can't be moved or trashed: they live in someone else's chat.
    if (chosen.some((file) => file.shared)) {
      if (onDownloadMany) {
        entries.push({
          label: "Download",
          icon: <Download className="size-4" />,
          onSelect: () =>
            void onDownloadMany(ids).catch((error) =>
              setNotice({ text: error instanceof Error ? error.message : "Couldn’t start the download.", error: true })
            ),
        });
      }
      return [...entries, ...sharingEntries(chosen)];
    }
    if (!fileActions) return entries;
    if (chosen.every((file) => file.trashed)) {
      return [
        {
          label: "Restore",
          icon: <RotateCcw className="size-4" />,
          onSelect: () => done(fileActions.onRestore(ids), `Restored ${what}`, () => fileActions.onTrash(ids)),
        },
        {
          label: "Delete forever",
          icon: <Trash2 className="size-4" />,
          onSelect: () =>
            setConfirming({
              title: "Delete forever?",
              message: `${what} will be deleted from your Telegram channel. This can’t be undone.`,
              confirmLabel: "Delete forever",
              danger: true,
              onConfirm: async () => {
                await fileActions.onDeleteForever(ids);
                clearSelection();
              },
            }),
        },
      ];
    }
    if (onDownloadMany) {
      entries.push({
        label: "Download",
        icon: <Download className="size-4" />,
        onSelect: () =>
          void onDownloadMany(ids).catch((error) =>
            setNotice({ text: error instanceof Error ? error.message : "Couldn’t start the download.", error: true })
          ),
      });
    }
    entries.push(...sharingEntries(chosen));
    entries.push({
      label: "Move to…",
      icon: <FolderInput className="size-4" />,
      onSelect: () =>
        setPicking({
          title: `Move ${what} to…`,
          confirmLabel: "Move here",
          from: chosen.every((file) => file.folderPath === chosen[0].folderPath) ? chosen[0].folderPath : "",
          initial: ROOT,
          blocked: (path) => chosen.every((file) => file.folderPath === path),
          onPick: async (target) => {
            await fileActions.onMove(ids, target);
            clearSelection();
          },
        }),
    });
    entries.push(starEntry(chosen), ...vaultEntry(chosen));
    entries.push(
      chosen.every((file) => file.archived)
        ? {
            label: "Unarchive",
            icon: <ArchiveRestore className="size-4" />,
            onSelect: () => done(fileActions.onUnarchive(ids), `Moved ${what} back to My Drive`, () => fileActions.onArchive(ids)),
          }
        : {
            label: "Archive",
            icon: <Archive className="size-4" />,
            onSelect: () => done(fileActions.onArchive(ids), `Archived ${what}`, () => fileActions.onUnarchive(ids)),
          },
      {
        label: "Move to trash",
        icon: <Trash2 className="size-4" />,
        onSelect: () => done(fileActions.onTrash(ids), `Moved ${what} to the trash`, () => fileActions.onRestore(ids)),
      }
    );
    return entries;
  };

  /**
   * What can be done to folders, with files or without: move, archive, trash,
   * each with undo. Files inside a chosen folder go with it, not on their own.
   */
  const mixedEntries = (chosenFiles: DriveItem[], paths: string[]): MenuEntry[] => {
    if (!fileActions) return [];
    const actions = fileActions;
    const looseFiles = chosenFiles.filter((file) => !paths.some((path) => isWithin(file.folderPath, path)));
    const ids = looseFiles.map((file) => file.id);
    const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
    const what =
      paths.length === 1 && ids.length === 0
        ? `“${folderName(paths[0])}”`
        : [paths.length && count(paths.length, "folder", "folders"), ids.length && count(ids.length, "file", "files")]
            .filter(Boolean)
            .join(" and ");
    /** Archives or trashes it all, then offers to put it all back. */
    const removeAll = async (
      removeFolderAt: (path: string) => Promise<FolderRemoval>,
      removeFiles: (ids: string[]) => Promise<unknown>,
      restoreFiles: (ids: string[]) => Promise<unknown>,
      done: string
    ) => {
      clearSelection();
      try {
        const removals: FolderRemoval[] = [];
        for (const path of paths) removals.push(await removeFolderAt(path));
        if (ids.length) await removeFiles(ids);
        setNotice({
          text: `${done} ${what}`,
          error: false,
          undo: () =>
            void report(
              Promise.all([...removals.map((removal) => actions.onUndoFolder(removal)), ids.length ? restoreFiles(ids) : null]),
              "Undone"
            ),
        });
      } catch (error) {
        setNotice({ text: error instanceof Error ? error.message : "Something went wrong.", error: true });
      }
    };
    const parents = new Set([...paths.map(parentOf), ...looseFiles.map((file) => file.folderPath)]);
    return [
      {
        label: "Move to…",
        icon: <FolderInput className="size-4" />,
        onSelect: () =>
          setPicking({
            title: `Move ${what} to…`,
            confirmLabel: "Move here",
            from: parents.size === 1 ? [...parents][0] : "",
            initial: ROOT,
            // Not into a folder being moved, nor where everything already is.
            blocked: (target) => paths.some((path) => isWithin(target, path)) || (parents.size === 1 && parents.has(target)),
            onPick: async (target) => {
              for (const path of paths) await actions.onMoveFolder(path, target);
              if (ids.length) await actions.onMove(ids, target);
              clearSelection();
            },
          }),
      },
      {
        label: "Archive",
        icon: <Archive className="size-4" />,
        onSelect: () => void removeAll(actions.onArchiveFolder, actions.onArchive, actions.onUnarchive, "Archived"),
      },
      {
        label: "Move to trash",
        icon: <Trash2 className="size-4" />,
        onSelect: () => void removeAll(actions.onTrashFolder, actions.onTrash, actions.onRestore, "Moved to the trash:"),
      },
    ];
  };
  /** The actions for everything selected. */
  const selectionEntries = (): MenuEntry[] =>
    selectedFolderPaths.length ? mixedEntries(selectedFiles, selectedFolderPaths) : bulkEntries(selectedFiles);

  /** Draws a selection box from a press on empty space; a plain click there clears the selection. */
  const startMarquee = (event: ReactPointerEvent<HTMLElement>) => {
    const main = mainRef.current;
    const target = event.target as HTMLElement;
    // A finger on empty space scrolls; selecting by touch is tap and hold.
    if (event.button !== 0 || !main || event.pointerType !== "mouse") return;
    // Menus and dialogs render elsewhere in the page, but React still bubbles
    // their presses through here. Treating a menu click as a click on empty
    // space would clear the selection, and swap the menu, under the pointer.
    if (!main.contains(target)) return;
    if (target.closest("button, a, input, label, textarea, [data-file-id], [draggable='true']")) return;
    // Otherwise the browser selects text as the box is drawn.
    event.preventDefault();
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    const base = additive ? new Set(selected) : new Set<string>();
    const baseFolders = additive ? new Set(selectedFolders) : new Set<string>();
    // Kept in the list's own coordinates, so scrolling while drawing keeps the start put.
    const start = { x: event.clientX, y: event.clientY + main.scrollTop };
    let pointer = { x: event.clientX, y: event.clientY };
    let drawing = false;
    let scroller = 0;

    const update = () => {
      const top = Math.min(start.y - main.scrollTop, pointer.y);
      const bottom = Math.max(start.y - main.scrollTop, pointer.y);
      const left = Math.min(start.x, pointer.x);
      const right = Math.max(start.x, pointer.x);
      setBox({ left, top, width: right - left, height: bottom - top });
      const hits = new Set(base);
      for (const element of main.querySelectorAll<HTMLElement>("[data-file-id]")) {
        const r = element.getBoundingClientRect();
        if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) hits.add(element.dataset.fileId!);
      }
      setSelected(hits);
      if (foldersSelectable) {
        const folderHits = new Set(baseFolders);
        for (const element of main.querySelectorAll<HTMLElement>("[data-folder-path]")) {
          const r = element.getBoundingClientRect();
          if (r.left < right && r.right > left && r.top < bottom && r.bottom > top) folderHits.add(element.dataset.folderPath!);
        }
        setSelectedFolders(folderHits);
      }
    };
    const autoScroll = () => {
      const r = main.getBoundingClientRect();
      const by = pointer.y < r.top + MARQUEE_SCROLL_EDGE ? -12 : pointer.y > r.bottom - MARQUEE_SCROLL_EDGE ? 12 : 0;
      if (by) {
        main.scrollTop += by;
        update();
      }
      scroller = requestAnimationFrame(autoScroll);
    };
    const onMove = (move: PointerEvent) => {
      pointer = { x: move.clientX, y: move.clientY };
      if (!drawing && Math.hypot(pointer.x - start.x, pointer.y + main.scrollTop - start.y) < MARQUEE_THRESHOLD) return;
      if (!drawing) {
        drawing = true;
        scroller = requestAnimationFrame(autoScroll);
      }
      update();
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      cancelAnimationFrame(scroller);
      setBox(null);
      if (!drawing && !additive) clearSelection();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // ⌘A / Ctrl+A selects every file in view, Delete trashes the selection, Esc clears it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey) && (files.length || (foldersSelectable && folders.length))) {
        event.preventDefault();
        setSelected(new Set(files.map((file) => file.id)));
        if (foldersSelectable) setSelectedFolders(new Set(folders.map((summary) => summary.path)));
      } else if (event.key === "Escape" && (selected.size || selectedFolders.size)) {
        clearSelection();
      } else if ((event.key === "Delete" || event.key === "Backspace") && selectedCount && fileActions) {
        event.preventDefault();
        // The first bulk action is Restore in the trash; delete from there needs the menu.
        const trash = selectionEntries().find((entry) => entry.label === "Move to trash" || entry.label === "Delete forever");
        trash?.onSelect?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Takes files the user sent back out of the chats they went to. */
  const unshareEntries = (chosen: DriveItem[]): MenuEntry[] => {
    if (!sharing) return [];
    const ids = chosen.map((file) => file.id);
    const what = chosen.length === 1 ? `“${chosen[0].name}”` : `${chosen.length} files`;
    const titles = [...new Set(chosen.map((file) => file.sentTo?.title ?? "them"))];
    const whom = titles.length === 1 ? titles[0] : `${titles.length} chats`;
    return [
      {
        label: "Unshare",
        icon: <UserMinus className="size-4" />,
        onSelect: () =>
          setConfirming({
            title: "Unshare?",
            message: `${what} will be deleted from your chat with ${whom}, for everyone in it. A copy they already added to their own CloudGram stays theirs.`,
            confirmLabel: "Unshare",
            danger: true,
            onConfirm: async () => {
              await sharing.unshare(ids);
              clearSelection();
              setNotice({ text: `Unshared ${what}`, error: false });
            },
          }),
      },
    ];
  };

  /** Unshares everything sent to one person or chat. */
  const unshareChat = (person: { chat: string; title: string; count: number }) =>
    sharing &&
    setConfirming({
      title: `Unshare everything with ${person.title}?`,
      message: `${person.count === 1 ? "1 file" : `${person.count} files`} will be deleted from your chat with ${person.title}, for everyone in it. Copies they already added to their own CloudGram stay theirs.`,
      confirmLabel: "Unshare all",
      danger: true,
      onConfirm: async () => {
        await sharing.unshareChat(person.chat);
        setOpenPerson(null);
        setNotice({ text: `Unshared everything with ${person.title}`, error: false });
      },
    });

  const fileMenu = (file: DriveItem): (MenuEntry | null)[] => {
    if (selected.has(file.id) && selectedFolderPaths.length > 0) return mixedEntries(selectedFiles, selectedFolderPaths);
    if (selected.has(file.id) && selectedFiles.length > 1) return bulkEntries(selectedFiles);
    if (file.sentTo) {
      return [
        ...(openFile && canOpen(file) ? [{ label: "Open", icon: <Play className="size-4" />, onSelect: () => openFile(file) }] : []),
        ...(onDownload ? [{ label: "Download", icon: <Download className="size-4" />, onSelect: () => startDownload(file.id) }] : []),
        null,
        ...unshareEntries([file]),
      ];
    }
    if (file.vault) {
      const rename: MenuEntry[] = fileActions
        ? [
            {
              label: "Rename",
              icon: <Pencil className="size-4" />,
              onSelect: () =>
                setNaming({
                  title: "Rename",
                  initial: file.name,
                  confirmLabel: "Rename",
                  keepExtension: true,
                  onSubmit: (name) => fileActions.onRename(file.id, name),
                }),
            },
          ]
        : [];
      return [
        ...(openFile && canOpen(file) ? [{ label: "Open", icon: <Play className="size-4" />, onSelect: () => openFile(file) }] : []),
        ...(onDownload ? [{ label: "Download", icon: <Download className="size-4" />, onSelect: () => startDownload(file.id) }] : []),
        ...rename,
        null,
        ...vaultFileEntries([file]),
      ];
    }
    const blocked = onDownload ? (downloadBlocked?.(file) ?? null) : "Downloads aren’t available here.";
    const download: MenuEntry = {
      label: "Download",
      icon: <Download className="size-4" />,
      disabled: blocked !== null,
      hint: blocked && file.parts?.length ? "Too large" : undefined,
      onSelect: onDownload ? () => startDownload(file.id) : undefined,
    };
    const open: MenuEntry[] = [
      ...(openFile && canOpen(file) ? [{ label: "Open", icon: <Play className="size-4" />, onSelect: () => openFile(file) }] : []),
      {
        // Selecting from the menu; on a phone, tap and hold does it too.
        label: "Select",
        icon: <CheckSquare className="size-4" />,
        onSelect: () => {
          anchor.current = file.id;
          setSelected((current) => new Set([...current, file.id]));
        },
      },
    ];
    const share = sharingEntries([file]);
    if (file.shared || !fileActions) return [...open, download, ...share];
    const ids = [file.id];
    const quoted = `“${file.name}”`;
    const deleteForever: MenuEntry = {
      label: "Delete forever",
      icon: <Trash2 className="size-4" />,
      onSelect: () =>
        setConfirming({
          title: "Delete forever?",
          message: `${quoted} will be deleted from your Telegram channel. This can’t be undone.`,
          confirmLabel: "Delete forever",
          danger: true,
          onConfirm: () => fileActions.onDeleteForever(ids),
        }),
    };
    if (file.trashed) {
      return [
        {
          label: "Restore",
          icon: <RotateCcw className="size-4" />,
          onSelect: () => void report(fileActions.onRestore(ids), `Restored ${quoted}`, () => fileActions.onTrash(ids)),
        },
        deleteForever,
      ];
    }
    const archiveEntry: MenuEntry = file.archived
      ? {
          label: "Unarchive",
          icon: <ArchiveRestore className="size-4" />,
          onSelect: () => void report(fileActions.onUnarchive(ids), `Moved ${quoted} back to My Drive`, () => fileActions.onArchive(ids)),
        }
      : {
          label: "Archive",
          icon: <Archive className="size-4" />,
          onSelect: () => void report(fileActions.onArchive(ids), `Archived ${quoted}`, () => fileActions.onUnarchive(ids)),
        };
    const trashEntry: MenuEntry = {
      label: "Move to trash",
      icon: <Trash2 className="size-4" />,
      onSelect: () => void report(fileActions.onTrash(ids), `Moved ${quoted} to the trash`, () => fileActions.onRestore(ids)),
    };
    return [
      ...open,
      download,
      ...share,
      starEntry([file]),
      null,
      {
        label: "Rename",
        icon: <Pencil className="size-4" />,
        onSelect: () =>
          setNaming({
            title: "Rename",
            initial: file.name,
            confirmLabel: "Rename",
            keepExtension: true,
            onSubmit: (name) => fileActions.onRename(file.id, name),
          }),
      },
      {
        label: "Move to…",
        icon: <FolderInput className="size-4" />,
        onSelect: () =>
          setPicking({
            title: `Move “${file.name}” to…`,
            confirmLabel: "Move here",
            from: file.folderPath,
            initial: ROOT,
            blocked: (path) => path === file.folderPath,
            onPick: (target) => fileActions.onMove([file.id], target),
          }),
      },
      {
        label: "Copy to…",
        icon: <Copy className="size-4" />,
        onSelect: () =>
          setPicking({
            title: `Copy “${file.name}” to…`,
            confirmLabel: "Copy here",
            from: file.folderPath,
            initial: file.folderPath,
            onPick: (target) => fileActions.onCopy([file.id], target),
          }),
      },
      null,
      archiveEntry,
      ...vaultEntry([file]),
      trashEntry,
    ];
  };

  const uploadEntry = (target: string, label = "Upload files"): MenuEntry => ({
    label,
    icon: <Upload className="size-4" />,
    onSelect: onUpload ? () => pickFilesFor(target) : undefined,
  });

  const uploadFolderEntry = (target: string, label = "Upload folder"): MenuEntry => ({
    label,
    icon: <FolderUp className="size-4" />,
    onSelect: onUploadTree ? () => pickFolderFor(target) : undefined,
  });

  /** Sends a folder, and the folders in it, to a Telegram chat. */
  const sendFolderEntry = (path: string): MenuEntry[] =>
    sharing
      ? [
          {
            label: "Send to…",
            icon: <Send className="size-4" />,
            onSelect: () =>
              setSending({
                title: `Send “${folderName(path)}” to…`,
                recent: sharing.recent,
                search: sharing.search,
                onSend: async (to) => {
                  await sharing.sendFolder(path, to);
                  setNotice({ text: `Sent “${folderName(path)}” to ${to.title}`, error: false });
                },
              }),
          },
        ]
      : [];

  /** Counts a trashed folder's files, as in “Trip” and 3 files in it. */
  const trashedWhat = (dir: TrashedFolder) =>
    `“${dir.name}”${dir.fileCount ? ` and ${dir.fileCount === 1 ? "1 file" : `${dir.fileCount} files`} in it` : ""}`;

  const trashedFolderMenu = (dir: TrashedFolder): (MenuEntry | null)[] =>
    fileActions
      ? [
          { label: "Open", icon: <FolderOpen className="size-4" />, onSelect: () => setOpenTrashed(dir.id) },
          null,
          {
            label: "Restore",
            icon: <RotateCcw className="size-4" />,
            onSelect: () => void report(fileActions.onRestoreFolder(dir.id), `Restored ${trashedWhat(dir)}`),
          },
          {
            label: "Delete forever",
            icon: <Trash2 className="size-4" />,
            onSelect: () =>
              setConfirming({
                title: "Delete forever?",
                message: `${trashedWhat(dir)} will be deleted from your Telegram channel. This can’t be undone.`,
                confirmLabel: "Delete forever",
                danger: true,
                onConfirm: () => fileActions.onDeleteFolderForever(dir.id),
              }),
          },
        ]
      : [];

  const folderMenu = (path: string): (MenuEntry | null)[] =>
    selectedFolders.has(path) && selectedCount > 1 ? mixedEntries(selectedFiles, selectedFolderPaths) : singleFolderMenu(path);
  const singleFolderMenu = (path: string): (MenuEntry | null)[] => [
    { label: "Open", icon: <FolderOpen className="size-4" />, onSelect: () => openFolder(path) },
    uploadEntry(path, "Upload files here"),
    uploadFolderEntry(path, "Upload folder here"),
    ...sendFolderEntry(path),
    ...(fileActions
      ? [
          null,
          {
            label: "Rename",
            icon: <Pencil className="size-4" />,
            onSelect: () =>
              setNaming({
                title: "Rename folder",
                initial: folderName(path),
                confirmLabel: "Rename",
                onSubmit: async (name) => follow(path, await fileActions.onRenameFolder(path, name)),
              }),
          },
          {
            label: "Move to…",
            icon: <FolderInput className="size-4" />,
            onSelect: () =>
              setPicking({
                title: `Move “${folderName(path)}” to…`,
                confirmLabel: "Move here",
                from: parentOf(path),
                initial: ROOT,
                // Not into itself, and not where it already is.
                blocked: (target) => isWithin(target, path) || target === parentOf(path),
                onPick: async (target) => follow(path, await fileActions.onMoveFolder(path, target)),
              }),
          },
          null,
          {
            label: "Archive",
            icon: <Archive className="size-4" />,
            onSelect: () => removeFolder(path, fileActions.onArchiveFolder, "Archived"),
          },
          {
            label: "Move to trash",
            icon: <Trash2 className="size-4" />,
            onSelect: () => removeFolder(path, fileActions.onTrashFolder, "Trashed"),
          },
        ]
      : []),
  ];

  const backgroundMenu: (MenuEntry | null)[] = [
    uploadEntry(uploadFolder, browsing && folder !== ROOT ? `Upload to ${folderName(folder)}` : "Upload files"),
    uploadFolderEntry(uploadFolder, browsing && folder !== ROOT ? `Upload folder to ${folderName(folder)}` : "Upload folder"),
    {
      label: "New folder",
      icon: <FolderPlus className="size-4" />,
      onSelect: fileActions ? () => startNewFolder(uploadFolder) : undefined,
    },
    ...(onRefresh ? [null, { label: "Refresh", icon: <RefreshCw className="size-4" />, onSelect: onRefresh }] : []),
  ];

  // Dragging within the drive: files and folders move onto folders and breadcrumbs.
  const canDropOn = (item: Dragged | null, target: string): boolean => {
    if (!item || !fileActions) return false;
    if (item.kind === "file") return item.from.some((from) => from !== target);
    return !isWithin(target, item.path) && target !== parentOf(item.path);
  };

  const dragFrom = (item: Dragged) => (event: DragEvent) => {
    dragged.current = item;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(item.kind === "file" ? FILE_DRAG : FOLDER_DRAG, item.kind === "file" ? item.ids.join(",") : item.path);
  };
  const dragEnd = () => {
    dragged.current = null;
    setDropOver(null);
  };

  /**
   * Whether a drag really left the element, not just moved onto one inside it.
   * WebKit (Safari, the macOS app) often gives no relatedTarget then, so the
   * pointer says: still over the element means still inside it. Without this
   * the drop highlight flickers off and on as the drag crosses its children.
   */
  const dragLeft = (event: DragEvent) => {
    const into = event.relatedTarget as Node | null;
    if (into) return !event.currentTarget.contains(into);
    const box = event.currentTarget.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    return x <= box.left || x >= box.right || y <= box.top || y >= box.bottom;
  };

  /** Lets a folder take drops: items from the drive move there, files from the computer upload there. */
  const dropOnto = (target: string) => ({
    "data-drop": dropOver === target ? "" : undefined,
    onDragOver: (event: DragEvent) => {
      const types = event.dataTransfer.types;
      const inside = types.includes(FILE_DRAG) || types.includes(FOLDER_DRAG);
      if (inside ? !canDropOn(dragged.current, target) : !(types.includes("Files") && onUpload)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = inside ? "move" : "copy";
      setDropOver(target);
    },
    onDragLeave: (event: DragEvent) => {
      if (dragLeft(event)) setDropOver((current) => (current === target ? null : current));
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDropOver(null);
      setDragging(false);
      const item = dragged.current;
      dragged.current = null;
      if (item && fileActions && canDropOn(item, target)) {
        if (item.kind === "file") {
          const what = item.ids.length === 1 ? `“${item.name}”` : `${item.ids.length} files`;
          clearSelection();
          void report(fileActions.onMove(item.ids, target), `Moved ${what} to ${label(target)}`);
        } else {
          void report(
            fileActions.onMoveFolder(item.path, target).then((to) => follow(item.path, to)),
            `Moved “${folderName(item.path)}” to ${label(target)}`
          );
        }
        return;
      }
      props.noteDrop?.(event.dataTransfer);
      if (uploadDrop(event.dataTransfer, target)) return;
      const dropped = [...event.dataTransfer.files];
      if (dropped.length && onUpload) onUpload(dropped, target);
    },
  });

  /** Uploads a dropped folder, tree and all. False when the drop holds only files. */
  const uploadDrop = (data: DataTransfer, target: string): boolean => {
    const tree = onUploadTree ? droppedTree(data) : null;
    if (!tree) return false;
    tree.then((picked) => onUploadTree!(picked, target), reportError);
    return true;
  };

  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const dropHandlers = onUpload
    ? {
        onDragOver: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: (event: DragEvent) => {
          if (dragLeft(event)) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          setDragging(false);
          props.noteDrop?.(event.dataTransfer);
          if (uploadDrop(event.dataTransfer, uploadFolder)) return;
          const files = [...event.dataTransfer.files];
          if (files.length) onUpload(files, uploadFolder);
        },
      }
    : {};

  // Ctrl+B / ⌘B collapses or expands the sidebar, except while typing.
  useEffect(() => {
    if (!onSidebarCollapsedChange) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "b" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      onSidebarCollapsedChange(!sidebarCollapsed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarCollapsed, onSidebarCollapsedChange]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  /** "/A/B" becomes ["/A", "/A/B"]. */
  const trail = folder
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => `/${parts.slice(0, i + 1).join("/")}`);

  const emptyMessage = searching
    ? `No files match “${query.trim()}”.`
    : byMe
      ? sharing?.status === "loading" || sharing?.status === "idle"
        ? "Looking for files you shared…"
        : personOpen
          ? "Nothing is shared with them any more."
          : "You haven’t shared anything yet. Right-click a file or folder and choose Send to…."
    : section === "shared"
      ? !sharing
        ? "Sharing isn’t available here."
        : sharing.status === "loading" || sharing.status === "idle"
          ? "Looking for files shared with you…"
          : sharing.status === "error"
            ? (sharing.error ?? "Couldn’t look for shared files.")
            : "Nothing shared with you yet. Files people send you from CloudGram show up here."
      : section === "trash"
        ? trashedOpen
          ? "No files left in this folder."
          : "Trash is empty."
        : section === "vault"
        ? "Your Vault is empty. Upload files here, or choose Move to Vault on any file."
        : section === "archive"
        ? "No archived files. Archive files to keep them out of the way without deleting them."
        : section === "starred"
          ? "No starred files yet. Right-click a file, or tap ⋮ beside it on a phone, and choose Add to Starred."
          : onUpload
          ? "No files here yet. Drop files here, or choose New > Upload files."
          : "No files here yet.";

  const appUpdate = props.appUpdate;
  const sidebar = {
    section,
    folder,
    pinned,
    storage,
    onSection: (next: Section) => open(next),
    onFolder: openFolder,
    onLogout,
    onAbout: () => {
      setMenuOpen(false);
      setAboutOpen(true);
    },
    app: appUpdate && {
      version: appUpdate.version,
      checking: appUpdate.checking,
      status: appUpdate.upToDate
        ? "You’re up to date"
        : !appUpdate.available && appUpdate.error
          ? "Couldn’t check"
          : null,
      onCheck: appUpdate.check,
    },
  };
  const FilesView = view === "grid" ? FileGrid : FileTable;

  return (
    <ThemeRoot.Provider value={themeRoot}>
    <div
      ref={setThemeRoot}
      className="cg flex h-dvh gap-4 overflow-hidden p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4"
    >
      <Sidebar
        {...sidebar}
        collapsed={sidebarCollapsed}
        onCollapsedChange={onSidebarCollapsedChange}
        className="hidden lg:flex"
      />
      <CircleReveal open={menuOpen} origin={menuOrigin} className="flex p-3 lg:hidden">
        <button
          type="button"
          aria-label="Close menu"
          onClick={() => setMenuOpen(false)}
          className="absolute inset-0 bg-black/55"
        />
        <Sidebar {...sidebar} className="cg-drawer relative flex" />
      </CircleReveal>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          query={query}
          onQuery={setQuery}
          dark={dark}
          onToggleTheme={(origin) => onThemeChange(dark ? "light" : "dark", origin)}
          onOpenMenu={(origin) => {
            setMenuOrigin(origin);
            setMenuOpen((open) => !open);
          }}
          newMenu={newMenu}
        />

        <RightClickMenu items={backgroundMenu}>
        <main
          ref={mainRef}
          onPointerDown={startMarquee}
          {...dropHandlers}
          className={`relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1 pb-4 lg:-ml-4 lg:pr-10 lg:pl-6 max-sm:pb-24 ${dragging ? "rounded-[32px] outline-2 outline-dashed outline-(--cg-accent) -outline-offset-4" : ""}`}
        >
          <div className="mt-6 flex min-h-[46px] items-center justify-between gap-3">
            {selectedCount > 0 && (
              // In the header on wider screens; along the bottom, in thumb reach, on phones.
              <div
                role="toolbar"
                aria-label="Selected files"
                className="cg-panel cg-menu flex h-11 min-w-0 items-center gap-1 rounded-full pr-1.5 pl-1 max-sm:fixed max-sm:inset-x-3 max-sm:bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-sm:z-40 max-sm:h-14 max-sm:overflow-x-auto"
              >
                <button type="button" aria-label="Clear selection" onClick={clearSelection} className="grid size-9 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) pointer-coarse:size-11">
                  <X className="size-4" />
                </button>
                <span className="mr-2 shrink-0 text-sm font-semibold tabular-nums" aria-live="polite">
                  {selectedCount} selected
                </span>
                {selectionEntries().map((entry) => (
                  <button
                    key={entry.label}
                    type="button"
                    title={entry.label}
                    aria-label={entry.label}
                    onClick={entry.onSelect}
                    className={`grid size-9 shrink-0 place-items-center rounded-full hover:bg-(--cg-hover) pointer-coarse:size-11 ${entry.label === "Delete forever" ? "text-(--cg-danger)" : "text-(--cg-muted) hover:text-(--cg-text)"}`}
                  >
                    {entry.icon}
                  </button>
                ))}
              </div>
            )}
            <h1 className={`min-w-0 truncate text-[22px] font-bold tracking-tight ${selectedCount > 0 ? "sm:hidden" : ""}`}>
              {(browsing || browsingShared) && folder !== ROOT ? (
                <>
                  {browsing ? (
                    <button type="button" onClick={() => open("my-files")} {...dropOnto(ROOT)} className={CRUMB}>
                      My Drive
                    </button>
                  ) : (
                    <button type="button" onClick={() => setFolder(ROOT)} className={CRUMB}>
                      Shared with me
                    </button>
                  )}
                  {trail.map((path) => (
                    <Fragment key={path}>
                      <span className="px-2 text-(--cg-faint)">/</span>
                      {path === folder ? (
                        folderName(path)
                      ) : browsingShared ? (
                        <button type="button" onClick={() => setFolder(path)} className={CRUMB}>
                          {folderName(path)}
                        </button>
                      ) : (
                        <button type="button" onClick={() => openFolder(path)} {...dropOnto(path)} className={CRUMB}>
                          {folderName(path)}
                        </button>
                      )}
                    </Fragment>
                  ))}
                </>
              ) : personOpen && !searching ? (
                <>
                  <button type="button" onClick={() => setOpenPerson(null)} className={CRUMB}>
                    Shared by me
                  </button>
                  <span className="px-2 text-(--cg-faint)">/</span>
                  {personOpen.title}
                </>
              ) : trashedOpen && !searching ? (
                <>
                  <button type="button" onClick={() => setOpenTrashed(null)} className={CRUMB}>
                    Trash
                  </button>
                  <span className="px-2 text-(--cg-faint)">/</span>
                  {trashedOpen.name}
                </>
              ) : searching ? (
                "Search results"
              ) : (
                sectionLabel(section)
              )}
            </h1>

            {inVault && vaultOpen && selectedFiles.length === 0 && (
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title="Change Vault password"
                  aria-label="Change Vault password"
                  onClick={() => setChangingPassword(true)}
                  className="grid size-11 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
                >
                  <KeyRound className="size-[18px]" />
                </button>
                <button
                  type="button"
                  title="Remove Vault password"
                  aria-label="Remove Vault password"
                  onClick={() => setRemovingPassword(true)}
                  className="grid size-11 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
                >
                  <LockKeyholeOpen className="size-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={vault.lock}
                  className="flex h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-(--cg-accent-text) hover:bg-(--cg-hover)"
                >
                  <LockKeyhole className="size-4" />
                  Lock
                </button>
              </div>
            )}
            {personOpen && !searching && sharing && selectedFiles.length === 0 && (
              <button
                type="button"
                onClick={() => unshareChat(personOpen)}
                className="ml-auto flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold text-(--cg-danger) hover:bg-(--cg-hover)"
              >
                <UserMinus className="size-4" />
                Unshare all
              </button>
            )}
            {trashedOpen && !searching && fileActions && selectedFiles.length === 0 && (
              <button
                type="button"
                onClick={() => {
                  const dir = trashedOpen;
                  setOpenTrashed(null);
                  void report(fileActions.onRestoreFolder(dir.id), `Restored ${trashedWhat(dir)}`);
                }}
                className="ml-auto flex h-11 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold text-(--cg-accent-text) hover:bg-(--cg-hover)"
              >
                <RotateCcw className="size-4" />
                Restore folder
              </button>
            )}
            {section === "trash" && !searching && !trashedOpen && files.length + trashCards.length > 0 && fileActions && selectedFiles.length === 0 && (
              <button
                type="button"
                onClick={() =>
                  setConfirming({
                    title: "Empty trash?",
                    message: `${[
                      trashCards.length ? (trashCards.length === 1 ? "1 folder" : `${trashCards.length} folders`) : "",
                      files.length ? (files.length === 1 ? "1 file" : `${files.length} files`) : "",
                    ]
                      .filter(Boolean)
                      .join(" and ")} will be deleted from your Telegram channel, with everything in them. This can’t be undone.`,
                    confirmLabel: "Empty trash",
                    danger: true,
                    onConfirm: fileActions.onEmptyTrash,
                  })
                }
                className="ml-auto h-11 shrink-0 rounded-full px-4 text-sm font-semibold text-(--cg-danger) hover:bg-(--cg-hover)"
              >
                Empty trash
              </button>
            )}
            <div ref={viewToggle} role="group" aria-label="View" className="cg-panel relative flex h-11 shrink-0 items-center gap-0.5 rounded-full p-[3px]">
              <SlidingPill container={viewToggle} selector='[aria-pressed="true"]' watch={[view]} className="rounded-full bg-(--cg-field)" />
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-pressed={view === id}
                  onClick={() => onViewChange(id)}
                  className={`relative grid h-9 w-10 place-items-center rounded-full transition-colors duration-200 ${view === id ? "" : "text-(--cg-muted) hover:text-(--cg-text)"}`}
                >
                  <Icon className="size-[17px]" strokeWidth={1.8} />
                </button>
              ))}
            </div>
          </div>

          {/* Each folder or section opened fades in; keyed so only a change of place animates. */}
          <m.div
            key={`${section}:${browsing || browsingShared ? folder : ""}:${searching}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={GLIDE}
          >
          {inVault && vault && !vaultOpen ? (
            <VaultGate key={vault.status} mode={vault.status === "none" ? "none" : "locked"} onSetUp={vault.setUp} onUnlock={vault.unlock} />
          ) : (
          <>
          {pending && section === "my-files" && !searching && (
            <PendingCard
              items={pending.items}
              onResumeDownloads={onDownloadMany ? resumePendingDownloads : undefined}
              onChooseUploads={onUploadToDrive ? () => pendingPicker.current?.click() : undefined}
              onResumeUploads={pending.resumeUploads ? resumePendingUploads : undefined}
              onDiscard={pending.discard}
            />
          )}
          {folders.length > 0 && (
            <section aria-label="Folders">
              <h2 className={LABEL}>Folders</h2>
              <FolderCards
                folders={folders}
                onOpen={openFolder}
                onPick={foldersSelectable ? pickFolder : undefined}
                selected={selectedFolders}
                itemProps={(summary) => ({
                  // Right-clicking outside the selection acts on that folder alone, as with files.
                  onContextMenu: (event: React.MouseEvent) => {
                    if (!foldersSelectable || selectedFolders.has(summary.path) || fromMoreButton(event)) return;
                    setSelected(new Set());
                    setSelectedFolders(new Set([summary.path]));
                  },
                  draggable: Boolean(fileActions) && finePointer,
                  onDragStart: dragFrom({ kind: "folder", path: summary.path }),
                  onDragEnd: dragEnd,
                  ...dropOnto(summary.path),
                })}
                wrap={(summary, node) => (
                  <RightClickMenu
                    key={summary.path}
                    items={folderMenu(summary.path)}
                    onLongPress={foldersSelectable ? () => holdFolder(summary.path) : undefined}
                  >
                    {node}
                  </RightClickMenu>
                )}
              />
            </section>
          )}

          {section === "shared" && sharing && !personOpen && folder === ROOT && (
            <div role="tablist" aria-label="Shared" className="cg-panel mt-6 inline-flex rounded-full p-[3px]">
              {(
                [
                  ["with-me", "Shared with me"],
                  ["by-me", "Shared by me"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={sharedView === id}
                  onClick={() => {
                    setSharedView(id);
                    setOpenPerson(null);
                    setFolder(ROOT);
                    clearSelection();
                  }}
                  className={`h-9 rounded-full px-4 text-sm font-semibold transition-colors ${sharedView === id ? "bg-(--cg-field) text-(--cg-text)" : "text-(--cg-muted) hover:text-(--cg-text)"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {sharedCards.length > 0 && (
            <section aria-label="Shared folders" className="mt-6">
              <h2 className={LABEL}>Folders</h2>
              <FolderCards
                folders={sharedCards}
                onOpen={setFolder}
                wrap={(summary, node) => {
                  // "Add to My Drive" and "Send to…" act on every file in it, keeping its folders.
                  const actions = sharingEntries(items.filter((item) => item.shared && isWithin(`/${item.sharedFolder ?? ""}`, summary.path)));
                  return (
                    <RightClickMenu
                      key={summary.path}
                      items={[
                        { label: "Open", icon: <FolderOpen className="size-4" />, onSelect: () => setFolder(summary.path) },
                        ...(actions.length ? [null, ...actions] : []),
                      ]}
                    >
                      {node}
                    </RightClickMenu>
                  );
                }}
              />
            </section>
          )}

          {personCards.length > 0 && (
            <section aria-label="People you shared with">
              <h2 className={LABEL}>People and chats</h2>
              <FolderCards
                icon={User}
                folders={personCards.map((person) => ({ path: person.chat, name: person.title, fileCount: person.count }))}
                onOpen={setOpenPerson}
                wrap={(summary, node) => {
                  const person = personCards.find((p) => p.chat === summary.path)!;
                  return (
                    <RightClickMenu
                      key={person.chat}
                      items={[
                        { label: "Open", icon: <FolderOpen className="size-4" />, onSelect: () => setOpenPerson(person.chat) },
                        null,
                        { label: "Unshare all", icon: <UserMinus className="size-4" />, onSelect: () => unshareChat(person) },
                      ]}
                    >
                      {node}
                    </RightClickMenu>
                  );
                }}
              />
            </section>
          )}

          {trashCards.length > 0 && (
            <section aria-label="Trashed folders" className="mt-6">
              <h2 className={LABEL}>Folders</h2>
              <FolderCards
                folders={trashCards.map((dir) => ({ path: dir.id, name: dir.name, fileCount: dir.fileCount }))}
                onOpen={setOpenTrashed}
                wrap={(summary, node) => {
                  const dir = trashCards.find((d) => d.id === summary.path)!;
                  return <RightClickMenu key={dir.id} items={trashedFolderMenu(dir)}>{node}</RightClickMenu>;
                }}
              />
            </section>
          )}

          {!((trashCards.length > 0 || personCards.length > 0 || sharedCards.length > 0) && files.length === 0) && (
          <section aria-label="Files" className={browsing ? "" : "mt-6"}>
            {(trashCards.length > 0 || sharedCards.length > 0) && <h2 className={LABEL}>Files</h2>}
            {browsing && <h2 className={LABEL}>{folder === ROOT ? "Recent files" : "Files"}</h2>}
            {loadState && items.length === 0 ? (
              <div className="cg-panel rounded-[32px] px-6 py-12 text-center text-sm text-(--cg-muted)" role={loadState.status === "error" ? "alert" : "status"}>
                <p>{loadState.message}</p>
                {loadState.onRetry && (
                  <button type="button" onClick={loadState.onRetry} className="mt-3 font-semibold text-(--cg-accent-text) hover:underline">
                    Try again
                  </button>
                )}
              </div>
            ) : files.length > 0 ? (
              <FilesView
                files={files}
                thumbnail={thumbnail}
                viewer={media ? imageViewer : undefined}
                onOpen={openFile}
                onPick={pick}
                selected={selected}
                now={new Date()}
                itemProps={(file) => ({
                  // Right-clicking outside the selection acts on that file alone, as file managers do.
                  onContextMenu: (event: React.MouseEvent) => {
                    if (selected.has(file.id) || fromMoreButton(event)) return;
                    anchor.current = file.id;
                    setSelectedFolders(new Set());
                    setSelected(new Set([file.id]));
                  },
                  ...(fileActions && !file.trashed && !file.shared && !file.vault && finePointer
                    ? {
                        draggable: true,
                        // Dragging a selected file takes the whole selection along.
                        onDragStart: (event: DragEvent) => {
                          const moving = selected.has(file.id) ? selectedFiles : [file];
                          dragFrom({
                            kind: "file",
                            ids: moving.map((f) => f.id),
                            name: file.name,
                            from: moving.map((f) => f.folderPath),
                          })(event);
                        },
                        onDragEnd: dragEnd,
                      }
                    : {}),
                })}
                wrap={(file, node) => (
                  <RightClickMenu key={file.id} items={fileMenu(file)} onLongPress={() => holdToSelect(file)}>
                    {node}
                  </RightClickMenu>
                )}
              />
            ) : (
              <p className="cg-panel rounded-[32px] px-6 py-12 text-center text-sm text-(--cg-muted)">
                {emptyMessage}
              </p>
            )}
          </section>
          )}
          </>
          )}
          </m.div>
        </main>
        </RightClickMenu>
      </div>

      {appUpdate && (
        <UpdateCard
          version={appUpdate.available}
          progress={appUpdate.progress}
          error={appUpdate.error}
          onInstall={appUpdate.install}
          onDismiss={appUpdate.dismiss}
        />
      )}

      {/* New, in thumb reach on phones; the selection's toolbar takes its place while files are selected. */}
      {selectedCount === 0 && (
        <NewButton
          newMenu={newMenu}
          floating
          className="fixed right-4 bottom-[max(1.25rem,calc(env(safe-area-inset-bottom)+0.75rem))] z-30 sm:hidden"
        />
      )}

      {pending && onUploadToDrive && (
        <input
          ref={pendingPicker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            finishPendingUploads(files);
          }}
        />
      )}
      {onUpload && (
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            // Cleared so that picking the same file again still fires a change.
            event.target.value = "";
            if (files.length) onUpload(files, uploadTarget.current);
          }}
        />
      )}
      {onUploadTree && (
        <input
          ref={folderPicker}
          type="file"
          hidden
          // Picks a whole folder; each file then knows its path inside it.
          {...{ webkitdirectory: "", directory: "" }}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            if (files.length) onUploadTree(fromFolderPicker(files), uploadTarget.current);
          }}
        />
      )}
      {fileActions && (
        <>
          <NameDialog request={naming} onClose={() => setNaming(null)} />
          <ConfirmDialog request={confirming} onClose={() => setConfirming(null)} />
          <SendDialog request={sending} onClose={() => setSending(null)} />
          {vault && (
            <>
              <Modal open={vaultPrompt !== null} onClose={() => setVaultPrompt(null)} title="Vault">
                <VaultGate
                  bare
                  mode={vault.status === "none" ? "none" : "locked"}
                  onSetUp={async (password) => {
                    await vault.setUp(password);
                    const then = vaultPrompt?.then;
                    setVaultPrompt(null);
                    then?.();
                  }}
                  onUnlock={async (password) => {
                    await vault.unlock(password);
                    const then = vaultPrompt?.then;
                    setVaultPrompt(null);
                    then?.();
                  }}
                />
              </Modal>
              <Modal open={changingPassword} onClose={() => setChangingPassword(false)} title="Change Vault password">
                <VaultPasswordForm
                  onChange={vault.changePassword}
                  onDone={() => {
                    setChangingPassword(false);
                    setNotice({ text: "Vault password changed", error: false });
                  }}
                />
              </Modal>
              <Modal open={removingPassword} onClose={() => setRemovingPassword(false)} title="Remove Vault password">
                <VaultRemoveForm
                  files={items.filter((item) => item.vault).length}
                  onRemove={vault.removePassword}
                  onDone={() => {
                    setRemovingPassword(false);
                    setNotice({ text: "Vault password removed. The Vault is off.", error: false });
                  }}
                />
              </Modal>
            </>
          )}
          <FolderPickerDialog pick={picking} folders={allFolders} onClose={() => setPicking(null)} />
        </>
      )}
      {box && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-30 rounded-md border border-(--cg-accent) bg-(--cg-accent-soft)"
          style={box}
        />
      )}
      <AnimatePresence>
        {notice && (
          <m.div
            key={notice.text}
            role={notice.error ? "alert" : "status"}
            className={`cg-panel cg-menu fixed left-1/2 z-50 flex w-max max-w-[min(420px,calc(100vw-1.5rem))] -translate-x-1/2 items-center gap-4 rounded-full px-5 py-2.5 text-sm max-sm:top-[calc(4.75rem+env(safe-area-inset-top))] sm:bottom-4 ${notice.error ? "text-(--cg-danger)" : ""}`}
            initial={{ opacity: 0, y: 16, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={POP}
          >
            <span className="min-w-0 truncate">{notice.text}</span>
            {notice.undo && (
              <button
                type="button"
                onClick={() => {
                  notice.undo?.();
                  setNotice(null);
                }}
                className="shrink-0 font-semibold text-(--cg-accent-text) hover:underline"
              >
                Undo
              </button>
            )}
          </m.div>
        )}
      </AnimatePresence>
      {media && (
        <MediaViewer
          files={viewable}
          current={viewing}
          onChange={setViewing}
          open={media.open}
          release={media.release}
          thumbnail={thumbnail}
          onDownload={onDownload ? startDownload : undefined}
          subtitles={videoSubtitles}
          remux={media.remux}
          embedded={media.embedded}
          viewer={imageViewer}
        />
      )}
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} version={appUpdate?.version} />
      {uploadActions && (
        <UploadPanel
          uploads={uploads}
          downloads={downloads}
          transfer={transfer}
          speed={uploadSpeed}
          onSpeedChange={onUploadSpeedChange}
          {...uploadActions}
        />
      )}
    </div>
    </ThemeRoot.Provider>
  );
}
