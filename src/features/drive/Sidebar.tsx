import { useRef } from "react";
import { Cloud, LogOut, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import * as m from "motion/react-m";
import { GLIDE } from "../motion";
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
  /** Narrowed to icons. Only the desktop sidebar collapses; leave out elsewhere. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  className?: string;
}

const WIDE = 240;
/** Icons only: the 14px side padding plus a 44px column, icons centred. */
const NARROW = 72;

// Relative, so items draw above the sliding pill that marks the active one.
const ITEM =
  "relative flex h-10 w-full shrink-0 items-center overflow-hidden whitespace-nowrap rounded-full text-left text-sm font-medium transition-colors duration-200";
const ACTIVE = "font-semibold text-(--cg-accent-text)";
// Hover inside the list is a highlight gliding between items (see useGlide).

export function Sidebar(props: SidebarProps) {
  const { section, folder, pinned, storage, onSection, onFolder, onLogout, className = "" } = props;
  const { collapsed = false, onCollapsedChange } = props;
  /** Text that fades out as the sidebar narrows. It stays in place, so names are still read out. */
  const fade = `transition-opacity duration-200 ${collapsed ? "opacity-0" : "opacity-100"}`;
  /** The name shown on hover while collapsed. */
  const tip = (label: string) => (collapsed ? label : undefined);
  const pinnedOpen = section === "my-files" && pinned.some((p) => p.path === folder);
  const used = formatSize(storage.usedBytes);
  const list = useRef<HTMLDivElement>(null);
  const hover = useGlide("nav button", "rounded-full bg-(--cg-hover)");

  return (
    <m.aside
      className={`cg-panel cg-sidebar shrink-0 flex-col overflow-hidden rounded-[32px] px-[14px] pt-[23px] pb-5 ${className}`}
      initial={false}
      animate={{ width: collapsed ? NARROW : WIDE }}
      transition={GLIDE}
    >
      <div className="flex items-center gap-2.5 overflow-hidden whitespace-nowrap px-[5px]">
        {collapsed && onCollapsedChange ? (
          // Collapsed, the logo is the way back: it shows the expand icon on hover.
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            aria-expanded={false}
            aria-keyshortcuts="Control+B Meta+B"
            className="group cg-glow grid size-[34px] shrink-0 place-items-center rounded-xl bg-(--cg-accent) text-(--cg-on-accent)"
          >
            <Cloud className="size-[18px] [grid-area:1/1] transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0" strokeWidth={2.2} />
            <PanelLeftOpen className="size-[18px] [grid-area:1/1] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" strokeWidth={2.2} />
          </button>
        ) : (
          <span className="cg-glow grid size-[34px] shrink-0 place-items-center rounded-xl bg-(--cg-accent) text-(--cg-on-accent)">
            <Cloud className="size-[18px]" strokeWidth={2.2} />
          </span>
        )}
        <span className={`text-[17px] font-bold tracking-tight ${fade}`}>CloudGram</span>
        {onCollapsedChange && (
          <button
            type="button"
            onClick={() => onCollapsedChange(true)}
            aria-label="Collapse sidebar"
            title="Collapse sidebar (Ctrl+B)"
            aria-expanded={!collapsed}
            aria-keyshortcuts="Control+B Meta+B"
            tabIndex={collapsed ? -1 : 0}
            className={`ml-auto grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) ${fade}`}
          >
            <PanelLeftClose className="size-[17px]" strokeWidth={1.8} />
          </button>
        )}
      </div>

      <div
        ref={(node) => {
          list.current = node;
          hover.ref(node);
        }}
        className="relative mt-[21px] min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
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
                title={tip(label)}
                className={`${ITEM} gap-3.5 px-3.5 ${active ? ACTIVE : ""}`}
              >
                <Icon className="size-[17px] shrink-0" strokeWidth={1.8} />
                <span className={fade}>{label}</span>
              </button>
            );
          })}
        </nav>

        {pinned.length > 0 && (
          <nav aria-label="Folders" className="mt-[22px] flex flex-col gap-0.5">
            <p className={`mb-[3px] px-[11px] text-xs leading-5 font-semibold whitespace-nowrap text-(--cg-muted) ${fade}`}>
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
                  title={tip(name)}
                  className={`${ITEM} gap-[13px] px-[13px] ${active ? ACTIVE : ""}`}
                >
                  {/* Collapsed, a folder with news shows an accent dot instead of the count. */}
                  <span className={`size-2 shrink-0 rounded-full transition-colors ${collapsed && badge ? "bg-(--cg-accent)" : "bg-(--cg-muted)"}`} />
                  <span className={`truncate ${fade}`}>{name}</span>
                  {badge ? (
                    <span className={`ml-auto grid size-5 shrink-0 place-items-center rounded-full bg-(--cg-accent) text-[11px] font-bold text-(--cg-on-accent) ${fade}`}>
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
        <button type="button" onClick={onLogout} title={tip("Log out")} className={`${ITEM} mt-2 gap-3.5 px-3.5 hover:bg-(--cg-hover)`}>
          <LogOut className="size-[17px] shrink-0" strokeWidth={1.8} />
          <span className={fade}>Log out</span>
        </button>
      )}

      <div className={`overflow-hidden px-2 pt-3 text-xs whitespace-nowrap text-(--cg-muted) ${fade}`} aria-hidden={collapsed}>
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
    </m.aside>
  );
}
