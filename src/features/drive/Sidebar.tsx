import { useRef } from "react";
import { Cloud, Info, LogOut, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import * as m from "motion/react-m";
import { GLIDE } from "../motion";
import { SlidingPill } from "../SlidingPill";
import { useGlide } from "../useGlide";
import type { FileKind, PinnedFolder, Section, StorageUsage } from "@/core/drive/types";
import { formatSize } from "@/core/drive/view";
import { SECTIONS } from "./sections";

export interface AppVersionInfo {
  version: string | null;
  checking: boolean;
  /** "You're up to date", or what went wrong; null otherwise. */
  status: string | null;
  onCheck: () => void;
}

interface SidebarProps {
  section: Section;
  folder: string;
  pinned: PinnedFolder[];
  storage: StorageUsage;
  onSection: (section: Section) => void;
  onFolder: (path: string) => void;
  onLogout?: () => void;
  /** Opens About: the app, who makes it, links. */
  onAbout?: () => void;
  /** The desktop app's version, and checking for a newer one. */
  app?: AppVersionInfo;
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
  const { section, folder, pinned, storage, onSection, onFolder, onLogout, onAbout, app, className = "" } = props;
  const { collapsed = false, onCollapsedChange } = props;
  /** Text that fades out as the sidebar narrows. It stays in place, so names are still read out. */
  const fade = `transition-opacity duration-200 ${collapsed ? "opacity-0" : "opacity-100"}`;
  /** The name shown on hover while collapsed. */
  const tip = (label: string) => (collapsed ? label : undefined);
  const pinnedOpen = section === "my-files" && pinned.some((p) => p.path === folder);
  const used = formatSize(storage.usedBytes);
  const list = useRef<HTMLDivElement>(null);
  const hover = useGlide("nav button", "rounded-full bg-(--cg-hover)", { menu: false });

  return (
    <m.aside
      className={`cg-panel cg-sidebar shrink-0 flex-col overflow-hidden rounded-[32px] px-[14px] pt-[23px] pb-5 ${className}`}
      initial={false}
      animate={{ width: collapsed ? NARROW : WIDE }}
      transition={GLIDE}
    >
      {/* Not clipped: the logo's glow spreads past its box. The sidebar clips at its own edge. */}
      <div className="flex items-center gap-2.5 whitespace-nowrap px-[5px]">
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
        // Still scrolls on short screens, without a scrollbar; the faded edge says there's more.
        className="relative mt-[21px] min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:none] [mask-image:linear-gradient(to_bottom,black_calc(100%-28px),transparent)] [&::-webkit-scrollbar]:hidden"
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

      <div className={`overflow-hidden px-2 pt-3 pb-1 whitespace-nowrap ${fade}`} aria-hidden={collapsed}>
        <div className="flex items-center gap-2.5 text-sm font-semibold">
          <Cloud className="size-[18px] shrink-0 text-(--cg-accent-text)" strokeWidth={1.8} />
          <span>Storage</span>
        </div>
        <StorageBar storage={storage} />
        <p className="mt-2.5 text-xs text-(--cg-muted)">
          <span className="font-semibold text-(--cg-text)">{used}</span> of{" "}
          {storage.limitBytes ? formatSize(storage.limitBytes) : "Unlimited"} used
        </p>
        <StorageLegend storage={storage} />
      </div>

      {onAbout && (
        <button type="button" onClick={onAbout} title={tip("About")} className={`${ITEM} mt-2 gap-3.5 px-3.5 hover:bg-(--cg-hover)`}>
          <Info className="size-[17px] shrink-0" strokeWidth={1.8} />
          <span className={fade}>About</span>
        </button>
      )}
      {onLogout && (
        <button type="button" onClick={onLogout} title={tip("Log out")} className={`${ITEM} ${onAbout ? "" : "mt-2"} gap-3.5 px-3.5 hover:bg-(--cg-hover)`}>
          <LogOut className="size-[17px] shrink-0" strokeWidth={1.8} />
          <span className={fade}>Log out</span>
        </button>
      )}
      {app && (
        <p className={`mt-1 truncate px-3.5 text-[11px] text-(--cg-faint) ${fade}`} aria-hidden={collapsed}>
          CloudGram {app.version ?? ""} ·{" "}
          {app.status ? (
            <span role="status">{app.status}</span>
          ) : (
            <button type="button" onClick={app.onCheck} disabled={app.checking} className="hover:text-(--cg-text) hover:underline disabled:no-underline">
              {app.checking ? "Checking…" : "Check for updates"}
            </button>
          )}
        </p>
      )}
    </m.aside>
  );
}

const KIND_LABEL: Record<FileKind, string> = {
  videos: "Videos",
  images: "Images",
  documents: "Documents",
  audio: "Audio",
  archives: "Archives",
  other: "Other",
};

const kindColor = (kind: FileKind) => `var(--cg-kind-${kind})`;

/**
 * A thin bar split by kind of file. With a quota the parts fill their share of
 * it; without one they share the whole bar.
 */
function StorageBar({ storage }: { storage: StorageUsage }) {
  const parts = storage.byKind ?? [];
  const limit = storage.limitBytes;
  const percent = (bytes: number) => (storage.usedBytes > 0 ? Math.round((bytes / storage.usedBytes) * 100) : 0);
  const label = parts.map((p) => `${KIND_LABEL[p.kind]} ${formatSize(p.bytes)}`).join(", ") || "nothing stored yet";
  return (
    <div role="img" aria-label={`Storage used: ${label}`} className="mt-3 flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-(--cg-field)">
      {parts.map(({ kind, bytes }) => (
        <div
          key={kind}
          title={`${KIND_LABEL[kind]} · ${formatSize(bytes)} · ${percent(bytes)}%`}
          className="h-full min-w-1 rounded-full"
          // The 2px gaps come out of the bar, so without a quota the parts grow into what's left.
          style={{ background: kindColor(kind), ...(limit ? { width: `${(bytes / limit) * 100}%` } : { flex: `${bytes} 1 0` }) }}
        />
      ))}
    </div>
  );
}

/** Each kind of file in the bar's order; its size shows on hover. */
function StorageLegend({ storage }: { storage: StorageUsage }) {
  const parts = storage.byKind ?? [];
  if (parts.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-2.5 gap-y-1 text-[11px] leading-4 text-(--cg-muted)">
      {parts.map(({ kind, bytes }) => (
        <li key={kind} title={formatSize(bytes)} className="flex items-center gap-1">
          <span aria-hidden className="size-1.5 rounded-full" style={{ background: kindColor(kind) }} />
          {KIND_LABEL[kind]}
          <span className="sr-only">{formatSize(bytes)}</span>
        </li>
      ))}
    </ul>
  );
}
