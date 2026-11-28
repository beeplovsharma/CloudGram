import { Check, Pause, Play, RotateCw, X } from "lucide-react";
import type { UploadTask } from "@/core/drive/controller";
import { formatSize, formatSpeed, formatTimeLeft } from "@/core/drive/view";

export interface UploadActions {
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearFinished: () => void;
}

interface UploadPanelProps extends UploadActions {
  uploads: UploadTask[];
}

const ICON_BUTTON =
  "grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) disabled:pointer-events-none disabled:opacity-40";
const TEXT_BUTTON = "text-xs font-semibold text-(--cg-accent-text) hover:underline";

const isActive = (task: UploadTask) =>
  task.status === "queued" || task.status === "uploading" || task.status === "saving";

function statusText(task: UploadTask): string {
  const progress = `${formatSize(task.sentBytes)} of ${formatSize(task.size)}`;
  switch (task.status) {
    case "queued":
      return task.sentBytes > 0 ? `Waiting · ${progress}` : `Waiting · ${formatSize(task.size)}`;
    case "uploading": {
      if (task.bytesPerSecond === null) return progress;
      const left = formatTimeLeft(task.size - task.sentBytes, task.bytesPerSecond);
      return [progress, formatSpeed(task.bytesPerSecond), left].filter(Boolean).join(" · ");
    }
    case "paused":
      return `Paused · ${progress}`;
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

function TaskButtons({ task, actions }: { task: UploadTask; actions: UploadActions }) {
  const { status, id, name } = task;
  if (status === "done") return <Check aria-label="Uploaded" className="size-4 shrink-0 text-(--cg-accent-text)" />;
  if (status === "failed" || status === "cancelled") {
    return (
      <button type="button" aria-label={`Retry ${name}`} onClick={() => actions.onRetry(id)} className={ICON_BUTTON}>
        <RotateCw className="size-4" />
      </button>
    );
  }
  const paused = status === "paused";
  const saving = status === "saving";
  return (
    <>
      <button
        type="button"
        aria-label={paused ? `Resume ${name}` : `Pause ${name}`}
        disabled={saving}
        onClick={() => (paused ? actions.onResume(id) : actions.onPause(id))}
        className={ICON_BUTTON}
      >
        {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
      </button>
      <button type="button" aria-label={`Cancel ${name}`} disabled={saving} onClick={() => actions.onCancel(id)} className={ICON_BUTTON}>
        <X className="size-4" />
      </button>
    </>
  );
}

/** Uploads in progress and recently finished, pinned to the corner. */
export function UploadPanel({ uploads, ...actions }: UploadPanelProps) {
  if (uploads.length === 0) return null;
  const active = uploads.filter(isActive);
  const paused = uploads.filter((t) => t.status === "paused");
  const finished = uploads.length - active.length - paused.length;
  const speed = uploads.reduce((sum, t) => sum + (t.status === "uploading" ? (t.bytesPerSecond ?? 0) : 0), 0);
  const title =
    active.length > 0
      ? `Uploading ${active.length} ${active.length === 1 ? "file" : "files"}`
      : paused.length > 0
        ? `${paused.length} paused`
        : "Uploads";

  return (
    <section
      aria-label="Uploads"
      className="cg-panel cg-menu fixed right-4 bottom-4 z-30 flex max-h-[50dvh] w-[min(380px,calc(100vw-2rem))] flex-col rounded-[24px] p-2"
    >
      <header className="flex items-center gap-3 px-3 py-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {speed > 0 && <span className="text-xs text-(--cg-muted)" aria-label="Upload speed">{formatSpeed(speed)}</span>}
        <span className="ml-auto flex items-center gap-3">
          {active.some((t) => t.status !== "saving") && (
            <button type="button" onClick={actions.onPauseAll} className={TEXT_BUTTON}>Pause all</button>
          )}
          {paused.length > 0 && (
            <button type="button" onClick={actions.onResumeAll} className={TEXT_BUTTON}>Resume all</button>
          )}
          {finished > 0 && (
            <button type="button" onClick={actions.onClearFinished} className={TEXT_BUTTON}>Clear finished</button>
          )}
        </span>
      </header>
      <ul className="min-h-0 overflow-y-auto">
        {uploads.map((task) => {
          const fraction = task.size > 0 ? task.sentBytes / task.size : 0;
          const showBar = task.status === "uploading" || task.status === "saving" || task.status === "paused";
          return (
            <li key={task.id} className="rounded-2xl px-3 py-2">
              <div className="flex items-center gap-1">
                <div className="min-w-0 flex-1 pr-1">
                  <p className="truncate text-sm font-medium" title={task.name}>{task.name}</p>
                  <p
                    className={`truncate text-xs tabular-nums ${task.status === "failed" ? "text-(--cg-danger)" : "text-(--cg-muted)"}`}
                    title={task.error ?? undefined}
                  >
                    {statusText(task)}
                  </p>
                </div>
                <TaskButtons task={task} actions={actions} />
              </div>
              {showBar && (
                <div
                  role="progressbar"
                  aria-label={`${task.name} progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(fraction * 100)}
                  className="mt-2 h-1 overflow-hidden rounded-full bg-(--cg-field)"
                >
                  <div
                    className={`h-full rounded-full transition-[width] ${task.status === "paused" ? "bg-(--cg-muted)" : "bg-(--cg-accent)"}`}
                    style={{ width: `${fraction * 100}%` }}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
