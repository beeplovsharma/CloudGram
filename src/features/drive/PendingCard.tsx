/**
 * After the app closed mid-transfer: what didn't finish, and the choice to
 * carry on. Downloads restart with a tap; uploads need their files picked
 * again, as nothing on the device can be reopened without the user.
 */
import { Download, History, Upload, X } from "lucide-react";
import { formatSize } from "@/core/drive/view";

export interface PendingItem {
  key: string;
  kind: "upload" | "download";
  name: string;
  size: number;
}

export interface PendingCardProps {
  items: PendingItem[];
  /** Restart the downloads; absent where downloads aren't possible. */
  onResumeDownloads?: () => void;
  /** Pick the files to upload again; absent where uploads aren't possible. */
  onChooseUploads?: () => void;
  onDiscard: () => void;
}

const SHOWN = 4;

export function PendingCard({ items, onResumeDownloads, onChooseUploads, onDiscard }: PendingCardProps) {
  if (items.length === 0) return null;
  const uploads = items.filter((item) => item.kind === "upload").length;
  const downloads = items.length - uploads;
  const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
  const what = [uploads && count(uploads, "upload", "uploads"), downloads && count(downloads, "download", "downloads")]
    .filter(Boolean)
    .join(" and ");
  return (
    <section aria-label="Unfinished transfers" className="cg-panel mt-4 rounded-[28px] p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-(--cg-accent-soft) text-(--cg-accent-text)">
          <History className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{what} didn’t finish</h2>
          <p className="mt-0.5 text-xs text-(--cg-muted)">
            CloudGram closed while {items.length === 1 ? "it was" : "they were"} still going. Carry on where you want; each
            starts again from the beginning.
          </p>
        </div>
        <button
          type="button"
          aria-label="Discard"
          onClick={onDiscard}
          className="-mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
        >
          <X className="size-4" />
        </button>
      </div>

      <ul className="mt-3 space-y-1.5 pl-12">
        {items.slice(0, SHOWN).map((item) => (
          <li key={item.key} className="flex min-w-0 items-center gap-2 text-sm">
            {item.kind === "upload" ? (
              <Upload className="size-3.5 shrink-0 text-(--cg-muted)" />
            ) : (
              <Download className="size-3.5 shrink-0 text-(--cg-muted)" />
            )}
            <span className="min-w-0 truncate">{item.name}</span>
            <span className="shrink-0 text-xs text-(--cg-faint)">{formatSize(item.size)}</span>
          </li>
        ))}
        {items.length > SHOWN && <li className="text-xs text-(--cg-muted)">and {items.length - SHOWN} more</li>}
      </ul>

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          onClick={onDiscard}
          className="h-9 rounded-full px-4 text-sm font-semibold text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)"
        >
          Discard
        </button>
        {uploads > 0 && onChooseUploads && (
          <button
            type="button"
            onClick={onChooseUploads}
            className={`flex h-9 items-center gap-2 rounded-full px-4 text-sm font-semibold ${
              downloads > 0 && onResumeDownloads
                ? "bg-(--cg-field) hover:bg-(--cg-hover)"
                : "bg-(--cg-accent) text-(--cg-on-accent) hover:brightness-105"
            }`}
          >
            <Upload className="size-4" />
            Choose files to finish {uploads === 1 ? "the upload" : "uploads"}
          </button>
        )}
        {downloads > 0 && onResumeDownloads && (
          <button
            type="button"
            onClick={onResumeDownloads}
            className="flex h-9 items-center gap-2 rounded-full bg-(--cg-accent) px-4 text-sm font-semibold text-(--cg-on-accent) hover:brightness-105"
          >
            <Download className="size-4" />
            {downloads === 1 ? "Download again" : `Download ${downloads} again`}
          </button>
        )}
      </div>
    </section>
  );
}
