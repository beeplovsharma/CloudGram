import { Folder } from "lucide-react";
import type { FolderSummary } from "@/core/drive/types";

interface FolderCardsProps {
  folders: FolderSummary[];
  onOpen: (path: string) => void;
}

export function FolderCards({ folders, onOpen }: FolderCardsProps) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]">
      {folders.map((folder) => (
        <li key={folder.path} className="min-w-0">
          <button
            type="button"
            onClick={() => onOpen(folder.path)}
            className="cg-panel cg-card flex h-[70px] w-full items-center gap-3 rounded-[26px] px-4 text-left sm:gap-[15px] sm:px-[21px]"
          >
            <Folder className="size-[18px] shrink-0 text-(--cg-muted)" strokeWidth={1.8} />
            <span className="min-w-0">
              <span className="block truncate text-sm leading-5 font-semibold">{folder.name}</span>
              <span className="block text-xs leading-4 text-(--cg-muted)">
                {folder.fileCount} {folder.fileCount === 1 ? "file" : "files"}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
