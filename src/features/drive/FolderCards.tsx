import { Folder, type LucideIcon } from "lucide-react";
import type { HTMLAttributes, ReactElement } from "react";
import type { FolderSummary } from "@/core/drive/types";

interface FolderCardsProps {
  folders: FolderSummary[];
  onOpen: (path: string) => void;
  /** Wraps each folder's button, for example in a right-click menu. */
  wrap?: (folder: FolderSummary, node: ReactElement) => ReactElement;
  /** Extra attributes for each folder's button, such as drag and drop handlers. */
  itemProps?: (folder: FolderSummary) => HTMLAttributes<HTMLButtonElement> & { "data-drop"?: string };
  /** Drawn on each card; a folder unless said otherwise. */
  icon?: LucideIcon;
}

export function FolderCards({ folders, onOpen, wrap = (_, node) => node, itemProps = () => ({}), icon: Icon = Folder }: FolderCardsProps) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
      {folders.map((folder) => (
        <li key={folder.path} className="min-w-0">
          {wrap(folder,
          <button
            type="button"
            {...itemProps(folder)}
            onClick={() => onOpen(folder.path)}
            className="cg-panel cg-card cg-glass-hover flex h-[70px] w-full items-center gap-3 rounded-[26px] px-4 text-left sm:gap-[15px] sm:px-[21px] data-[drop]:outline-2 data-[drop]:outline-(--cg-accent) data-[drop]:bg-(--cg-accent-soft)"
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
        </li>
      ))}
    </ul>
  );
}
