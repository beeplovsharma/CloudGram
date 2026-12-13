import { useEffect, useRef, useState, type HTMLAttributes, type ReactElement } from "react";
import type { DriveItem } from "@/core/drive/types";
import { Star } from "lucide-react";
import * as Lightbox from "@ramka/react/lightbox";
import { extensionBadge, fileKind, formatModified, formatSize, hasPreview } from "@/core/drive/view";
import { MoreButton } from "./menus";

interface FileListProps {
  files: DriveItem[];
  now: Date;
  /** Wraps each file, for example in a right-click menu. */
  wrap?: (file: DriveItem, node: ReactElement) => ReactElement;
  /** Extra attributes for each file, such as drag handlers. */
  itemProps?: (file: DriveItem) => HTMLAttributes<HTMLElement>;
  /** A file's preview as JPEG bytes, or null when it has none. */
  thumbnail?: (file: DriveItem) => Promise<Uint8Array | null>;
  /** Called when a file is clicked, with the modifier keys held. */
  onPick?: (file: DriveItem, keys: PickKeys) => void;
  /** Called on double-click, or Enter. */
  onOpen?: (file: DriveItem) => void;
  /** Ids of the selected files. */
  selected?: ReadonlySet<string>;
  /** The image viewer, which opens from (and closes back into) each image's preview. */
  viewer?: Lightbox.LightboxHandle;
}

export interface PickKeys {
  /** ⌘ on a Mac, Ctrl elsewhere: add or remove one file. */
  toggle: boolean;
  /** Shift: select a range. */
  range: boolean;
  /** A tap with a finger, where a selection grows tap by tap. */
  touch: boolean;
}

/** A starred file's mark, beside its name. */
function StarMark() {
  return <Star aria-label="Starred" className="size-3.5 shrink-0 fill-current text-amber-400" />;
}

const nothingSelected: ReadonlySet<string> = new Set();

/** Click, double-click and keyboard handling, and the selected state, for a file. */
function interactive(
  file: DriveItem,
  { onPick, onOpen, selected = nothingSelected }: FileListProps
): HTMLAttributes<HTMLElement> & { "data-file-id": string; "data-selected"?: "" } {
  const isSelected = selected.has(file.id);
  return {
    "data-file-id": file.id,
    "data-selected": isSelected ? "" : undefined,
    "aria-selected": onPick ? isSelected : undefined,
    tabIndex: onPick || onOpen ? 0 : undefined,
    onClick: onPick
      ? (event) =>
          onPick(file, {
            toggle: event.metaKey || event.ctrlKey,
            range: event.shiftKey,
            touch: (event.nativeEvent as PointerEvent).pointerType === "touch",
          })
      : undefined,
    onDoubleClick: onOpen ? () => onOpen(file) : undefined,
    onKeyDown: (event) => {
      if (event.key === "Enter") onOpen?.(file);
      if (event.key === " " && onPick) {
        event.preventDefault();
        onPick(file, { toggle: true, range: event.shiftKey, touch: false });
      }
    },
    style: onPick || onOpen ? { cursor: "default" } : undefined,
  };
}


/** One object URL per preview, kept for the session: the bytes never change. */
const previewUrls = new WeakMap<Uint8Array, string>();

function previewUrl(bytes: Uint8Array): string {
  let url = previewUrls.get(bytes);
  if (!url) {
    url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
    previewUrls.set(bytes, url);
  }
  return url;
}

/** The preview's URL once the element has scrolled near view and it has loaded. */
function usePreview(file: DriveItem, load: FileListProps["thumbnail"]) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const wanted = Boolean(load && file.parts?.length && hasPreview(file));
  const key = file.parts?.[0]?.messageId;
  useEffect(() => {
    setUrl(null);
    const element = ref.current;
    if (!wanted || !load || !element) return;
    let live = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void load(file).then((bytes) => live && bytes && setUrl(previewUrl(bytes)));
      },
      { rootMargin: "200px" }
    );
    observer.observe(element);
    return () => {
      live = false;
      observer.disconnect();
    };
    // Keyed by the stored part: a rename or move keeps the same preview.
  }, [wanted, load, key]);
  return { ref, url };
}

/** The file's preview, or its type badge until one loads (or when it has none). */
function Preview(props: { file: DriveItem; load: FileListProps["thumbnail"]; viewer?: Lightbox.LightboxHandle; className: string }) {
  const { file, load, viewer, className } = props;
  const { ref, url } = usePreview(file, load);
  const image = (imageRef?: (node: HTMLImageElement | null) => void) => (
    <img ref={imageRef} src={url ?? undefined} alt="" draggable={false} className="cg-appear absolute inset-0 size-full object-cover" />
  );
  return (
    <span ref={ref} className={`relative grid shrink-0 place-items-center overflow-hidden ${className}`}>
      {!url ? (
        <Badge name={file.name} />
      ) : viewer && fileKind(file) === "images" ? (
        // Only where the viewer morphs from and back to: clicks pass through to the file, which opens it as before.
        <Lightbox.Trigger
          handle={viewer}
          itemId={file.id}
          render={<span />}
          type={undefined}
          aria-haspopup={undefined}
          aria-expanded={undefined}
          className="pointer-events-none absolute inset-0 rounded-[inherit]"
        >
          {({ imageRef }) => image(imageRef)}
        </Lightbox.Trigger>
      ) : (
        image()
      )}
    </span>
  );
}

const none = () => ({});

const asIs = (_: DriveItem, node: ReactElement) => node;

/** One column on phones, where size and date sit under the name; four from md up. */
const COLUMNS = "grid grid-cols-[minmax(0,1fr)] items-center md:grid-cols-[minmax(0,1fr)_156px_120px_96px]";
const META = "truncate text-[13px] text-(--cg-muted)";

function Badge({ name }: { name: string }) {
  return (
    <span className="grid h-7 w-11 shrink-0 place-items-center rounded-full bg-(--cg-accent-soft) text-[10px] font-bold tracking-wide text-(--cg-accent-text)">
      {extensionBadge(name)}
    </span>
  );
}

export function FileTable(props: FileListProps) {
  const { files, now, wrap = asIs, itemProps = none, thumbnail, viewer } = props;
  return (
    <div
      role={props.onPick ? "grid" : "table"}
      aria-label="Files"
      aria-multiselectable={props.onPick ? true : undefined}
      className="cg-panel rounded-[32px] pb-2"
    >
      <div
        role="row"
        className={`${COLUMNS} h-[43px] px-[25px] pt-[13px] text-xs font-semibold text-(--cg-muted)`}
      >
        <span role="columnheader">Name</span>
        <span role="columnheader" className="hidden md:block">Owner</span>
        <span role="columnheader" className="hidden md:block">Modified</span>
        <span role="columnheader" className="hidden text-right md:block">Size</span>
      </div>
      {files.map((file) => wrap(file,
        <div
          key={file.id}
          {...itemProps(file)}
          {...interactive(file, props)}
          role="row"
          className={`cg-row cg-glass-hover ${COLUMNS} mx-2 h-14 rounded-2xl pr-[17px] pl-[10px] select-none`}
        >
          <span role="cell" className="flex min-w-0 items-center gap-3 pr-3 max-sm:pr-0">
            <Preview file={file} load={thumbnail} viewer={viewer} className="h-9 w-11 rounded-xl" />
            <span className="min-w-0">
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold" title={file.name}>
                <span className="truncate">{file.name}</span>
                {file.starred && <StarMark />}
              </span>
              {/* Phones drop the columns; the details go under the name. */}
              <span className="block truncate text-xs text-(--cg-muted) md:hidden">
                {[formatSize(file.size), formatModified(file.modifiedAt, now), file.owner, inFolder(file)].filter(Boolean).join(" · ")}
              </span>
              {file.sharedFolder && (
                <span className="hidden truncate text-xs text-(--cg-muted) md:block">{inFolder(file)}</span>
              )}
            </span>
            {props.wrap && <MoreButton label={`More for ${file.name}`} className="ml-auto -mr-2" />}
          </span>
          <span role="cell" className={`${META} hidden md:block`}>{file.owner ?? "You"}</span>
          <span role="cell" className={`${META} hidden md:block`}>
            {formatModified(file.modifiedAt, now)}
          </span>
          <span role="cell" className={`${META} hidden text-right md:block`}>{formatSize(file.size)}</span>
        </div>
      ))}
    </div>
  );
}

export function FileGrid(props: FileListProps) {
  const { files, now, wrap = asIs, itemProps = none, thumbnail, viewer } = props;
  return (
    <ul
      aria-label="Files"
      role={props.onPick ? "listbox" : undefined}
      aria-multiselectable={props.onPick ? true : undefined}
      className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]"
    >
      {files.map((file) => wrap(file,
        <li key={file.id} {...itemProps(file)} {...interactive(file, props)} role={props.onPick ? "option" : undefined} className={`cg-panel cg-tile cg-glass-hover min-w-0 rounded-[26px] p-3 select-none`}>
          <Preview file={file} load={thumbnail} viewer={viewer} className="h-24 w-full rounded-[18px] bg-(--cg-field)" />
          <p className="mt-2.5 flex min-w-0 items-center gap-1.5 px-1.5 text-sm font-semibold" title={file.name}>
            <span className="truncate">{file.name}</span>
            {file.starred && <StarMark />}
            {props.wrap && <MoreButton label={`More for ${file.name}`} className="-my-2 -mr-2 ml-auto" />}
          </p>
          <p className={`${META} px-1.5 pb-0.5`}>
            {[formatSize(file.size), formatModified(file.modifiedAt, now), inFolder(file)].filter(Boolean).join(" · ")}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** Where a file sent as part of a folder sits in it: "in Trip/Day 1". */
function inFolder(file: DriveItem): string | undefined {
  return file.sharedFolder ? `in ${file.sharedFolder}` : undefined;
}
