import type { HTMLAttributes, ReactElement } from "react";
import type { DriveItem } from "@/core/drive/types";
import { extensionBadge, formatModified, formatSize } from "@/core/drive/view";

interface FileListProps {
  files: DriveItem[];
  now: Date;
  /** Wraps each file, for example in a right-click menu. */
  wrap?: (file: DriveItem, node: ReactElement) => ReactElement;
  /** Extra attributes for each file, such as drag handlers. */
  itemProps?: (file: DriveItem) => HTMLAttributes<HTMLElement>;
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

export function FileTable({ files, now, wrap = asIs, itemProps = none }: FileListProps) {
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
          role="row"
          className={`cg-row cg-glass-hover ${COLUMNS} mx-2 h-14 rounded-2xl pr-[17px] pl-[10px]`}
        >
          <span role="cell" className="flex min-w-0 items-center gap-3 pr-3">
            <Badge name={file.name} />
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

export function FileGrid({ files, now, wrap = asIs, itemProps = none }: FileListProps) {
  return (
    <ul
      aria-label="Files"
      className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]"
    >
      {files.map((file) => wrap(file,
        <li key={file.id} {...itemProps(file)} className="cg-panel cg-tile cg-glass-hover min-w-0 rounded-[26px] p-3">
          <div className="grid h-24 place-items-center rounded-[18px] bg-(--cg-field)">
            <Badge name={file.name} />
          </div>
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
