import { useEffect, useRef, useState, type HTMLAttributes, type ReactElement } from "react";
import type { DriveItem } from "@/core/drive/types";
import { extensionBadge, formatModified, formatSize, hasPreview } from "@/core/drive/view";

interface FileListProps {
  files: DriveItem[];
  now: Date;
  /** Wraps each file, for example in a right-click menu. */
  wrap?: (file: DriveItem, node: ReactElement) => ReactElement;
  /** Extra attributes for each file, such as drag handlers. */
  itemProps?: (file: DriveItem) => HTMLAttributes<HTMLElement>;
  /** A file's preview as JPEG bytes, or null when it has none. */
  thumbnail?: (file: DriveItem) => Promise<Uint8Array | null>;
  /** Called when a file is clicked, or chosen with Enter. */
  onOpen?: (file: DriveItem) => void;
}

/** Click and keyboard handling for a file that opens. */
function openable(file: DriveItem, onOpen: FileListProps["onOpen"]): HTMLAttributes<HTMLElement> {
  if (!onOpen) return {};
  return {
    tabIndex: 0,
    onClick: () => onOpen(file),
    onKeyDown: (event) => {
      if (event.key === "Enter") onOpen(file);
    },
    style: { cursor: "pointer" },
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
function Preview({ file, load, className }: { file: DriveItem; load: FileListProps["thumbnail"]; className: string }) {
  const { ref, url } = usePreview(file, load);
  return (
    <span ref={ref} className={`relative grid shrink-0 place-items-center overflow-hidden ${className}`}>
      {url ? (
        <img src={url} alt="" draggable={false} className="cg-appear absolute inset-0 size-full object-cover" />
      ) : (
        <Badge name={file.name} />
      )}
    </span>
  );
}

const none = () => ({});

const asIs = (_: DriveItem, node: ReactElement) => node;

const COLUMNS =
  "grid grid-cols-[minmax(0,1fr)_72px] items-center md:grid-cols-[minmax(0,1fr)_156px_120px_96px]";
const META = "truncate text-[13px] text-(--cg-muted)";

function Badge({ name }: { name: string }) {
  return (
    <span className="grid h-7 w-11 shrink-0 place-items-center rounded-full bg-(--cg-accent-soft) text-[10px] font-bold tracking-wide text-(--cg-accent-text)">
      {extensionBadge(name)}
    </span>
  );
}

export function FileTable({ files, now, wrap = asIs, itemProps = none, thumbnail, onOpen }: FileListProps) {
  return (
    <div role="table" aria-label="Files" className="cg-panel rounded-[32px] pb-2">
      <div
        role="row"
        className={`${COLUMNS} h-[43px] px-[25px] pt-[13px] text-xs font-semibold text-(--cg-muted)`}
      >
        <span role="columnheader">Name</span>
        <span role="columnheader" className="hidden md:block">Owner</span>
        <span role="columnheader" className="hidden md:block">Modified</span>
        <span role="columnheader" className="text-right">Size</span>
      </div>
      {files.map((file) => wrap(file,
        <div
          key={file.id}
          {...itemProps(file)}
          {...openable(file, onOpen)}
          role="row"
          className={`cg-row cg-glass-hover ${COLUMNS} mx-2 h-14 rounded-2xl pr-[17px] pl-[10px]`}
        >
          <span role="cell" className="flex min-w-0 items-center gap-3 pr-3">
            <Preview file={file} load={thumbnail} className="h-9 w-11 rounded-xl" />
            <span className="truncate text-sm font-semibold" title={file.name}>{file.name}</span>
          </span>
          <span role="cell" className={`${META} hidden md:block`}>{file.owner ?? "You"}</span>
          <span role="cell" className={`${META} hidden md:block`}>
            {formatModified(file.modifiedAt, now)}
          </span>
          <span role="cell" className={`${META} text-right`}>{formatSize(file.size)}</span>
        </div>
      ))}
    </div>
  );
}

export function FileGrid({ files, now, wrap = asIs, itemProps = none, thumbnail, onOpen }: FileListProps) {
  return (
    <ul
      aria-label="Files"
      className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]"
    >
      {files.map((file) => wrap(file,
        <li key={file.id} {...itemProps(file)} {...openable(file, onOpen)} className="cg-panel cg-tile cg-glass-hover min-w-0 rounded-[26px] p-3">
          <Preview file={file} load={thumbnail} className="h-24 w-full rounded-[18px] bg-(--cg-field)" />
          <p className="mt-2.5 truncate px-1.5 text-sm font-semibold" title={file.name}>
            {file.name}
          </p>
          <p className={`${META} px-1.5 pb-0.5`}>
            {formatSize(file.size)} · {formatModified(file.modifiedAt, now)}
          </p>
        </li>
      ))}
    </ul>
  );
}
