import { FolderPlus, FolderUp, Menu, Moon, Plus, Search, Sun, Upload } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { POP } from "../motion";
import { useGlide } from "../useGlide";
import { MENU_GLIDE, MENU_OPTIONS } from "./menus";

/** An action left undefined is shown disabled. */
export interface NewMenuActions {
  onUpload?: () => void;
  onUploadFolder?: () => void;
  onNewFolder?: () => void;
  note?: string;
}

interface TopBarProps {
  query: string;
  onQuery: (query: string) => void;
  dark: boolean;
  /** `origin` is the centre of the toggle, where the new theme spreads from. */
  onToggleTheme: (origin: { x: number; y: number }) => void;
  /** Opens the sidebar on phones, from where the button is. */
  onOpenMenu: (origin: { x: number; y: number }) => void;
  newMenu: NewMenuActions;
}

const MENU_ITEM =
  "relative flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50";

const ROUND =
  "grid size-11 shrink-0 place-items-center rounded-full border border-(--cg-line) bg-(--cg-field)";

export function TopBar({ query, onQuery, dark, onToggleTheme, onOpenMenu, newMenu }: TopBarProps) {
  const ThemeIcon = dark ? Sun : Moon;
  return (
    <header className="cg-panel flex h-[60px] shrink-0 items-center gap-2 rounded-full pr-[7px] pl-[9px]">
      <button
        type="button"
        aria-label="Open menu"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onOpenMenu({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
        }}
        className={`${ROUND} lg:hidden`}
      >
        <Menu className="size-[18px]" />
      </button>

      <label className="flex h-11 w-full max-w-[520px] min-w-0 items-center gap-3 rounded-full border border-(--cg-line) bg-(--cg-field) px-[17px] focus-within:border-(--cg-accent)">
        <Search className="size-[17px] shrink-0 text-(--cg-muted)" />
        <input
          type="search"
          aria-label="Search files"
          placeholder="Search"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          // 16px on phones: iOS zooms the page into any smaller field.
          className="w-full min-w-0 bg-transparent text-base outline-none! placeholder:text-(--cg-faint) sm:text-sm"
        />
      </label>

      <button
        type="button"
        aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onToggleTheme({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
        }}
        className={`${ROUND} ml-auto`}
      >
        {/* The icons turn into each other, sharing one grid cell. */}
        <AnimatePresence initial={false}>
          <m.span
            key={dark ? "sun" : "moon"}
            className="[grid-area:1/1]"
            initial={{ rotate: -90, scale: 0, opacity: 0 }}
            animate={{ rotate: 0, scale: 1, opacity: 1 }}
            exit={{ rotate: 90, scale: 0, opacity: 0 }}
            transition={POP}
          >
            <ThemeIcon className="size-[18px]" />
          </m.span>
        </AnimatePresence>
      </button>

      {/* On phones it floats at the bottom right instead (NewButton floating). */}
      <NewButton newMenu={newMenu} className="max-sm:hidden" />
    </header>
  );
}

/**
 * The New button and its menu: upload files, upload a folder, new folder.
 * In the top bar on wider screens; on phones a round button floating at the
 * bottom right, in thumb reach, opening upwards.
 */
export function NewButton({ newMenu, floating = false, className = "" }: { newMenu: NewMenuActions; floating?: boolean; className?: string }) {
  const glide = useGlide(MENU_OPTIONS, MENU_GLIDE);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        {floating ? (
          <button
            type="button"
            aria-label="New"
            className={`cg-glow grid size-14 place-items-center rounded-full bg-(--cg-accent) text-(--cg-on-accent) shadow-lg hover:brightness-105 ${className}`}
          >
            <Plus className="size-6" strokeWidth={2.2} />
          </button>
        ) : (
          <button
            type="button"
            aria-label="New"
            className={`cg-glow flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-(--cg-accent) px-[21px] text-sm font-semibold text-(--cg-on-accent) hover:brightness-105 ${className}`}
          >
            <Plus className="size-4" strokeWidth={2.2} />
            New
          </button>
        )}
      </DropdownMenu.Trigger>
      {/* No portal: the menu stays inside .cg so it inherits the theme colours. */}
      <DropdownMenu.Content ref={glide.ref} align="end" side={floating ? "top" : "bottom"} sideOffset={10} className="cg-panel cg-menu relative z-50 w-56 rounded-2xl p-1.5">
        {glide.pill}
        <DropdownMenu.Item className={MENU_ITEM} disabled={!newMenu.onUpload} onSelect={newMenu.onUpload}>
          <Upload className="size-4" />
          Upload files
        </DropdownMenu.Item>
        <DropdownMenu.Item className={MENU_ITEM} disabled={!newMenu.onUploadFolder} onSelect={newMenu.onUploadFolder}>
          <FolderUp className="size-4" />
          Upload folder
        </DropdownMenu.Item>
        <DropdownMenu.Item className={MENU_ITEM} disabled={!newMenu.onNewFolder} onSelect={newMenu.onNewFolder}>
          <FolderPlus className="size-4" />
          New folder
        </DropdownMenu.Item>
        {newMenu.note && (
          <DropdownMenu.Label className="px-3 py-2 text-xs text-(--cg-muted)">
            {newMenu.note}
          </DropdownMenu.Label>
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
