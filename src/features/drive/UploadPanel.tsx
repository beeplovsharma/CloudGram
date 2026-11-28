import { Check, RotateCw, X } from "lucide-react";
import type { UploadTask } from "@/core/drive/controller";
import { formatSize } from "@/core/drive/view";

export interface UploadActions {
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onClearFinished: () => void;
}

interface UploadPanelProps extends UploadActions {
  uploads: UploadTask[];
}

const ICON_BUTTON =
  "grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text)";

function statusText(task: UploadTask): string {
  switch (task.status) {
    case "queued":
      return `Waiting · ${formatSize(task.size)}`;
    case "uploading":
      return `${formatSize(task.sentBytes)} of ${formatSize(task.size)}`;
    case "saving":
      return "Saving to catalog…";
    case "done":
      return `Uploaded · ${formatSize(task.size)}`;
    case "cancelled":
      return "Cancelled";
    case "failed":
      return task.error ?? "Failed";
  }
}

/** Uploads in progress and recently finished, pinned to the corner. */
export function UploadPanel({ uploads, onCancel, onRetry, onClearFinished }: UploadPanelProps) {
  if (uploads.length === 0) return null;
  const active = uploads.filter((t) => t.status === "queued" || t.status === "uploading" || t.status === "saving");
  const title = active.length > 0 ? `Uploading ${active.length} ${active.length === 1 ? "file" : "files"}` : "Uploads";

  return (
    <section
      aria-label="Uploads"
      className="cg-panel cg-menu fixed right-4 bottom-4 z-30 flex max-h-[50dvh] w-[min(360px,calc(100vw-2rem))] flex-col rounded-[24px] p-2"
    >
      <header className="flex items-center justify-between gap-2 px-3 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {active.length < uploads.length && (
          <button type="button" onClick={onClearFinished} className="text-xs font-semibold text-(--cg-accent-text) hover:underline">
            Clear finished
          </button>
        )}
      </header>
      <ul className="min-h-0 overflow-y-auto">
        {uploads.map((task) => {
          const fraction = task.size > 0 ? task.sentBytes / task.size : 0;
          const running = task.status === "uploading" || task.status === "saving";
          return (
            <li key={task.id} className="rounded-2xl px-3 py-2">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" title={task.name}>{task.name}</p>
                  <p
                    className={`truncate text-xs ${task.status === "failed" ? "text-(--cg-danger)" : "text-(--cg-muted)"}`}
                    title={task.error ?? undefined}
                  >
                    {statusText(task)}
                  </p>
                </div>
                {task.status === "done" ? (
                  <Check aria-label="Uploaded" className="size-4 shrink-0 text-(--cg-accent-text)" />
                ) : task.status === "failed" || task.status === "cancelled" ? (
                  <button type="button" aria-label={`Retry ${task.name}`} onClick={() => onRetry(task.id)} className={ICON_BUTTON}>
                    <RotateCw className="size-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Cancel ${task.name}`}
                    disabled={task.status === "saving"}
                    onClick={() => onCancel(task.id)}
                    className={`${ICON_BUTTON} disabled:opacity-40`}
                  >
                    <X className="size-4" />
                  </button>
                )}
              </div>
              {running && (
                <div
                  role="progressbar"
                  aria-label={`${task.name} progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(fraction * 100)}
                  className="mt-2 h-1 overflow-hidden rounded-full bg-(--cg-field)"
                >
                  <div className="h-full rounded-full bg-(--cg-accent) transition-[width]" style={{ width: `${fraction * 100}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
