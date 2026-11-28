import "./theme.css";
import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { LayoutGrid, List } from "lucide-react";
import type { UploadTask } from "@/core/drive/controller";
import type { SpeedChoice } from "@/core/drive/autoSpeed";
import type { TransferSpeed, TransferStats } from "@/core/ports/storage";
import type {
  DriveItem,
  PinnedFolder,
  Section,
  StorageUsage,
  Theme,
  ViewMode,
} from "@/core/drive/types";
import { childFolders, folderName, listFiles, ROOT } from "@/core/drive/view";
import { FileGrid, FileTable } from "./FileList";
import { FolderCards } from "./FolderCards";
import { sectionLabel } from "./sections";
import { Sidebar } from "./Sidebar";
import { TopBar, type NewMenuActions } from "./TopBar";
import { UploadPanel, type UploadActions } from "./UploadPanel";

export interface DriveScreenProps {
  items: DriveItem[];
  /** Every folder that exists, so empty ones can be shown. */
  folderPaths: string[];
  pinned: PinnedFolder[];
  storage: StorageUsage;
  newMenu?: NewMenuActions;
  /** Stores picked or dropped files in `folder`. Leave out to disable uploads. */
  onUpload?: (files: File[], folder: string) => void;
  uploads?: UploadTask[];
  transfer?: TransferStats | null;
  uploadSpeed?: { choice: SpeedChoice; active: TransferSpeed };
  onUploadSpeedChange?: (choice: SpeedChoice) => void;
  uploadActions?: UploadActions;
  /** Shown instead of the file list while the catalog loads or fails to. */
  loadState?: { status: "loading" | "error"; message: string; onRetry?: () => void };
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  onLogout?: () => void;
}

const LABEL = "mt-[30px] mb-2.5 text-[13px] leading-5 font-semibold text-(--cg-muted)";

const VIEWS = [
  { id: "list", label: "List view", icon: List },
  { id: "grid", label: "Grid view", icon: LayoutGrid },
] as const;

export function DriveScreen(props: DriveScreenProps) {
  const { items, folderPaths, pinned, storage, newMenu: menu = {} } = props;
  const { onUpload, uploads = [], uploadActions, loadState } = props;
  const { transfer = null, uploadSpeed = { choice: "auto", active: "standard" }, onUploadSpeedChange } = props;
  const { theme, onThemeChange, view, onViewChange, onLogout } = props;
  const dark = theme === "dark";
  const [section, setSection] = useState<Section>("my-files");
  const [folder, setFolder] = useState(ROOT);
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const searching = query.trim() !== "";
  const browsing = section === "my-files" && !searching;
  const files = useMemo(
    () => listFiles(items, { section, folder, query }),
    [items, section, folder, query]
  );
  const folders = useMemo(
    () => (browsing ? childFolders(items, folderPaths, folder) : []),
    [browsing, items, folderPaths, folder]
  );

  const open = (nextSection: Section, nextFolder: string = ROOT) => {
    setSection(nextSection);
    setFolder(nextFolder);
    setQuery("");
    setMenuOpen(false);
  };
  const openFolder = (path: string) => open("my-files", path);

  // Files go into the folder being browsed, or the top level from other views.
  const uploadFolder = browsing ? folder : ROOT;
  const newMenu: NewMenuActions = onUpload ? { ...menu, onUpload: () => picker.current?.click() } : menu;
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const dropHandlers = onUpload
    ? {
        onDragOver: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: (event: DragEvent) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (event: DragEvent) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          setDragging(false);
          const files = [...event.dataTransfer.files];
          if (files.length) onUpload(files, uploadFolder);
        },
      }
    : {};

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
    : section === "shared"
      ? "Sharing isn’t available yet."
      : section === "trash"
        ? "Trash is empty."
        : section === "starred"
          ? "No starred files."
          : onUpload
          ? "No files here yet. Drop files here, or choose New > Upload files."
          : "No files here yet.";

  const sidebar = {
    section,
    folder,
    pinned,
    storage,
    onSection: (next: Section) => open(next),
    onFolder: openFolder,
    onLogout,
  };
  const FilesView = view === "grid" ? FileGrid : FileTable;

  return (
    <div className="cg flex h-dvh gap-4 overflow-hidden p-4">
      <Sidebar {...sidebar} className="hidden lg:flex" />
      {menuOpen && (
        <div className="fixed inset-0 z-40 flex p-3 lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
            className="absolute inset-0 bg-black/55"
          />
          <Sidebar {...sidebar} className="cg-drawer relative flex" />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          query={query}
          onQuery={setQuery}
          dark={dark}
          onToggleTheme={() => onThemeChange(dark ? "light" : "dark")}
          onOpenMenu={() => setMenuOpen(true)}
          newMenu={newMenu}
        />

        <main
          {...dropHandlers}
          className={`relative min-h-0 flex-1 overflow-y-auto px-1 pb-4 lg:-ml-4 lg:pr-10 lg:pl-6 ${dragging ? "rounded-[32px] outline-2 outline-dashed outline-(--cg-accent) -outline-offset-4" : ""}`}
        >
          <div className="mt-6 flex min-h-[46px] items-center justify-between gap-3">
            <h1 className="min-w-0 truncate text-[22px] font-bold tracking-tight">
              {browsing && folder !== ROOT ? (
                <>
                  <button type="button" onClick={() => open("my-files")} className="text-(--cg-muted) hover:text-(--cg-text)">
                    My files
                  </button>
                  {trail.map((path) => (
                    <Fragment key={path}>
                      <span className="px-2 text-(--cg-faint)">/</span>
                      {path === folder ? (
                        folderName(path)
                      ) : (
                        <button type="button" onClick={() => openFolder(path)} className="text-(--cg-muted) hover:text-(--cg-text)">
                          {folderName(path)}
                        </button>
                      )}
                    </Fragment>
                  ))}
                </>
              ) : searching ? (
                "Search results"
              ) : (
                sectionLabel(section)
              )}
            </h1>

            <div role="group" aria-label="View" className="cg-panel flex h-11 shrink-0 items-center gap-0.5 rounded-full p-[3px]">
              {VIEWS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-pressed={view === id}
                  onClick={() => onViewChange(id)}
                  className={`grid h-9 w-10 place-items-center rounded-full ${view === id ? "bg-(--cg-field)" : "text-(--cg-muted) hover:bg-(--cg-hover)"}`}
                >
                  <Icon className="size-[17px]" strokeWidth={1.8} />
                </button>
              ))}
            </div>
          </div>

          {folders.length > 0 && (
            <section aria-label="Folders">
              <h2 className={LABEL}>Folders</h2>
              <FolderCards folders={folders} onOpen={openFolder} />
            </section>
          )}

          <section aria-label="Files" className={browsing ? "" : "mt-6"}>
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
              <FilesView files={files} now={new Date()} />
            ) : (
              <p className="cg-panel rounded-[32px] px-6 py-12 text-center text-sm text-(--cg-muted)">
                {emptyMessage}
              </p>
            )}
          </section>
        </main>
      </div>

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
            if (files.length) onUpload(files, uploadFolder);
          }}
        />
      )}
      {uploadActions && (
        <UploadPanel
          uploads={uploads}
          transfer={transfer}
          speed={uploadSpeed}
          onSpeedChange={onUploadSpeedChange}
          {...uploadActions}
        />
      )}
    </div>
  );
}
