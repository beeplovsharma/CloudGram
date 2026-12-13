import { Folder, type LucideIcon } from "lucide-react";
import type { HTMLAttributes, ReactElement } from "react";
import type { FolderSummary } from "@/core/drive/types";
import { MoreButton } from "./menus";

interface FolderCardsProps {
  folders: FolderSummary[];
  onOpen: (path: string) => void;
  /** Wraps each folder's button, for example in a right-click menu. */
  wrap?: (folder: FolderSummary, node: ReactElement) => ReactElement;
  /** Extra attributes for each folder's button, such as drag and drop handlers. */
  itemProps?: (folder: FolderSummary) => HTMLAttributes<HTMLButtonElement> & { "data-drop"?: string };
  /** Drawn on each card; a folder unless said otherwise. */
  icon?: LucideIcon;
  /**
   * Makes folders selectable: a click goes here, which opens or picks it
   * (⌘ or Ctrl). Without it, a click opens.
   */
  onPick?: (path: string, keys: FolderPickKeys) => void;
  /** Selected folders, by path. */
  selected?: ReadonlySet<string>;
}

export interface FolderPickKeys {
  /** ⌘ or Ctrl held: add or remove it. */
  toggle: boolean;
  /** A finger, not a mouse. */
  touch: boolean;
}

const NONE: ReadonlySet<string> = new Set();

export function FolderCards(props: FolderCardsProps) {
  const { folders, onOpen, wrap, itemProps = () => ({}), icon: Icon = Folder, onPick, selected = NONE } = props;
  /** Folders with a menu get a ⋮ button on touch screens. */
  const hasMenu = Boolean(wrap);
  const wrapped = wrap ?? ((_: FolderSummary, node: ReactElement) => node);
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
      {folders.map((folder) => (
        <li key={folder.path} className="relative min-w-0">
          {wrapped(folder,
          <button
            type="button"
            {...itemProps(folder)}
            data-folder-path={folder.path}
            data-selected={selected.has(folder.path) ? "" : undefined}
            aria-pressed={onPick ? selected.has(folder.path) : undefined}
            onClick={(event) => {
              // A double-click's second click lands in the folder just opened: ignore it.
              if (event.detail > 1) return;
              // Enter or Space on the card (no pointer) opens it.
              if (!onPick || event.detail === 0) return onOpen(folder.path);
              onPick(folder.path, {
                toggle: event.metaKey || event.ctrlKey,
                touch: (event.nativeEvent as PointerEvent).pointerType === "touch",
              });
            }}
            className={`cg-panel cg-card cg-glass-hover flex h-[70px] w-full items-center gap-3 rounded-[26px] px-4 text-left sm:gap-[15px] sm:px-[21px] data-[drop]:outline-2 data-[drop]:outline-(--cg-accent) data-[drop]:bg-(--cg-accent-soft) ${
              hasMenu ? "max-sm:pr-11 pointer-coarse:pr-11" : ""
            }`}
          >
            <Icon className="size-[18px] shrink-0 text-(--cg-muted)" strokeWidth={1.8} />
            <span className="min-w-0">
              <span className="block truncate text-sm leading-5 font-semibold">{folder.name}</span>
              <span className="block text-xs leading-4 text-(--cg-muted)">
                {folder.fileCount} {folder.fileCount === 1 ? "file" : "files"}
              </span>
            </span>
          </button>
          )}
          {hasMenu && (
            <MoreButton
              label={`More for ${folder.name}`}
              className="absolute top-1/2 right-1.5 -translate-y-1/2"
              find={(button) => button.parentElement?.querySelector("[data-menu-trigger]") ?? null}
            />
          )}
        </li>
      ))}
    </ul>
  );
}
