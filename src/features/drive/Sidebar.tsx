import { useRef } from "react";
import { Cloud, LogOut } from "lucide-react";
import { SlidingPill } from "../SlidingPill";
import { useGlide } from "../useGlide";
import type { PinnedFolder, Section, StorageUsage } from "@/core/drive/types";
import { formatSize } from "@/core/drive/view";
import { SECTIONS } from "./sections";

interface SidebarProps {
  section: Section;
  folder: string;
  pinned: PinnedFolder[];
  storage: StorageUsage;
  onSection: (section: Section) => void;
  onFolder: (path: string) => void;
  onLogout?: () => void;
  className?: string;
}

// Relative, so items draw above the sliding pill that marks the active one.
const ITEM =
  "relative flex h-10 w-full shrink-0 items-center rounded-full text-left text-sm font-medium transition-colors duration-200";
const ACTIVE = "font-semibold text-(--cg-accent-text)";
// Hover inside the list is a highlight gliding between items (see useGlide).

export function Sidebar(props: SidebarProps) {
  const { section, folder, pinned, storage, onSection, onFolder, onLogout, className = "" } = props;
  const pinnedOpen = section === "my-files" && pinned.some((p) => p.path === folder);
  const used = formatSize(storage.usedBytes);
  const list = useRef<HTMLDivElement>(null);
  const hover = useGlide("nav button", "rounded-full bg-(--cg-hover)");

  return (
    <aside
      className={`cg-panel cg-sidebar w-60 shrink-0 flex-col rounded-[32px] px-[14px] pt-[23px] pb-5 ${className}`}
    >
      <div className="flex items-center gap-2.5 px-2">
        <span className="cg-glow grid size-[34px] place-items-center rounded-xl bg-(--cg-accent) text-(--cg-on-accent)">
          <Cloud className="size-[18px]" strokeWidth={2.2} />
        </span>
        <span className="text-[17px] font-bold tracking-tight">CloudGram</span>
      </div>

      <div
        ref={(node) => {
          list.current = node;
          hover.ref(node);
        }}
        className="relative mt-[21px] min-h-0 flex-1 overflow-y-auto"
      >
        {hover.pill}
        {/* The active item's background, gliding between items. */}
        <SlidingPill
          container={list}
          selector='[aria-current="page"]'
          watch={[section, folder, pinned]}
          className="rounded-full bg-(--cg-nav-active)"
        />
        <nav aria-label="Drive" className="flex flex-col gap-0.5">
          {SECTIONS.map(({ id, label, icon: Icon }) => {
            const active = section === id && !pinnedOpen;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSection(id)}
                className={`${ITEM} gap-3.5 px-3.5 ${active ? ACTIVE : ""}`}
              >
                <Icon className="size-[17px]" strokeWidth={1.8} />
                {label}
              </button>
            );
          })}
        </nav>

        {pinned.length > 0 && (
          <nav aria-label="Folders" className="mt-[22px] flex flex-col gap-0.5">
            <p className="mb-[3px] px-[11px] text-xs leading-5 font-semibold text-(--cg-muted)">
              Folders
            </p>
            {pinned.map(({ path, name, badge }) => {
              const active = pinnedOpen && folder === path;
              return (
                <button
                  key={path}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => onFolder(path)}
                  className={`${ITEM} gap-[13px] px-[13px] ${active ? ACTIVE : ""}`}
                >
                  <span className="size-2 shrink-0 rounded-full bg-(--cg-muted)" />
                  <span className="truncate">{name}</span>
                  {badge ? (
                    <span className="ml-auto grid size-5 shrink-0 place-items-center rounded-full bg-(--cg-accent) text-[11px] font-bold text-(--cg-on-accent)">
                      {badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {onLogout && (
        <button type="button" onClick={onLogout} className={`${ITEM} mt-2 gap-3.5 px-3.5 hover:bg-(--cg-hover)`}>
          <LogOut className="size-[17px]" strokeWidth={1.8} />
          Log out
        </button>
      )}

      <div className="px-2 pt-3 text-xs text-(--cg-muted)">
        <div className="flex justify-between gap-2">
          <span>Storage</span>
          <span>
            {storage.limitBytes ? `${used} / ${formatSize(storage.limitBytes)}` : `${used} used`}
          </span>
        </div>
        {storage.limitBytes ? (
          <progress
            aria-label="Storage used"
            value={storage.usedBytes}
            max={storage.limitBytes}
            className="mt-2 block h-1 w-full appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-(--cg-accent) [&::-webkit-progress-bar]:bg-(--cg-field) [&::-webkit-progress-value]:bg-(--cg-accent)"
          />
        ) : null}
      </div>
    </aside>
  );
}
