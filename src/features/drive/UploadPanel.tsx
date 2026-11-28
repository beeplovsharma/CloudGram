import { Check, ChevronDown, Pause, Play, RotateCw, X } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { FOLLOW, GLIDE, POP } from "../motion";
import { useGlide } from "../useGlide";
import { MENU_GLIDE, MENU_OPTIONS } from "./menus";
import { SLOW_CHUNK_MS, type SpeedChoice } from "@/core/drive/autoSpeed";
import type { UploadTask } from "@/core/drive/controller";
import type { TransferSpeed, TransferStats } from "@/core/ports/storage";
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
  transfer: TransferStats | null;
  speed: { choice: SpeedChoice; active: TransferSpeed };
  onSpeedChange?: (choice: SpeedChoice) => void;
}

const LEVEL_LABEL: Record<TransferSpeed, string> = { standard: "Standard", fast: "Fast", max: "Max" };

const CHOICES: { id: SpeedChoice; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Finds the fastest setting for you" },
  { id: "standard", label: "Standard", hint: "Like the official apps" },
  { id: "fast", label: "Fast", hint: "For fast broadband" },
  { id: "max", label: "Max", hint: "Big uploads, very fast line" },
];

const MENU_ITEM =
  "relative flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50";

/** "8/16 chunks · 8 connections · 0.9 s each", with a note when Telegram throttles. */
function transferSummary(transfer: TransferStats): { line: string; throttled: boolean } {
  const parts = [`${transfer.chunksInFlight}/${transfer.chunkLimit} chunks`];
  if (transfer.connections !== null) parts.push(`${transfer.connections} connections`);
  if (transfer.chunkMs !== null) parts.push(`${(transfer.chunkMs / 1000).toFixed(1)} s each`);
  return { line: parts.join(" · "), throttled: transfer.chunkMs !== null && transfer.chunkMs > SLOW_CHUNK_MS };
}

/** The speed setting, plus what the transfers are doing, tucked in one small menu. */
function SpeedMenu(props: {
  speed: UploadPanelProps["speed"];
  onSpeedChange: (choice: SpeedChoice) => void;
  transfer: TransferStats | null;
  bulk: { label: string; onSelect: () => void }[];
}) {
  const { speed, onSpeedChange, transfer, bulk } = props;
  const summary = transfer && transferSummary(transfer);
  const glide = useGlide(MENU_OPTIONS, MENU_GLIDE);
  const label = speed.choice === "auto" ? `Auto · ${LEVEL_LABEL[speed.active]}` : LEVEL_LABEL[speed.active];
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`Upload speed: ${label}`}
          className="flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) data-[state=open]:bg-(--cg-hover)"
        >
          {label}
          {summary?.throttled && <span aria-hidden className="size-1.5 rounded-full bg-(--cg-danger)" />}
          <ChevronDown className="size-3.5" />
        </button>
      </DropdownMenu.Trigger>
      {/* No portal: the menu stays inside .cg so it inherits the theme colours. */}
      <DropdownMenu.Content ref={glide.ref} align="end" side="top" sideOffset={6} className="cg-panel cg-menu relative z-50 w-64 rounded-2xl p-1.5">
        {glide.pill}
        <DropdownMenu.RadioGroup value={speed.choice} onValueChange={(value) => onSpeedChange(value as SpeedChoice)}>
          {CHOICES.map(({ id, label: name, hint }) => (
            <DropdownMenu.RadioItem key={id} value={id} className={MENU_ITEM}>
              <span className="grid size-4 shrink-0 place-items-center pt-0.5">
                <DropdownMenu.ItemIndicator>
                  <Check className="size-4 text-(--cg-accent-text)" />
                </DropdownMenu.ItemIndicator>
              </span>
              <span className="min-w-0">
                <span className="block font-medium">{name}</span>
                <span className="block text-xs text-(--cg-muted)">{hint}</span>
              </span>
            </DropdownMenu.RadioItem>
          ))}
        </DropdownMenu.RadioGroup>
        {summary && (
          <DropdownMenu.Label className="px-3 pt-2 pb-1 text-[11px] leading-4 text-(--cg-faint) tabular-nums">
            {summary.line}
            {summary.throttled && (
              <span className="block text-(--cg-muted)">Telegram is limiting speed; a higher setting won’t help.</span>
            )}
          </DropdownMenu.Label>
        )}
        {bulk.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-(--cg-line)" />}
        {bulk.map(({ label: name, onSelect }) => (
          <DropdownMenu.Item key={name} onSelect={onSelect} className={MENU_ITEM}>
            {name}
          </DropdownMenu.Item>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}

const ICON_BUTTON =
  "grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) disabled:pointer-events-none disabled:opacity-40";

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
  if (status === "done") {
    return (
      <m.span initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={POP} className="grid size-8 place-items-center">
        <Check aria-label="Uploaded" className="size-4 shrink-0 text-(--cg-accent-text)" />
      </m.span>
    );
  }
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

/** Uploads in progress and recently finished, pinned to the corner. Slides in and out. */
export function UploadPanel(props: UploadPanelProps) {
  return <AnimatePresence>{props.uploads.length > 0 && <Panel key="uploads" {...props} />}</AnimatePresence>;
}

function Panel({ uploads, transfer, speed, onSpeedChange, ...actions }: UploadPanelProps) {
  const active = uploads.filter(isActive);
  const paused = uploads.filter((t) => t.status === "paused");
  const finished = uploads.length - active.length - paused.length;
  const totalSpeed = uploads.reduce((sum, t) => sum + (t.status === "uploading" ? (t.bytesPerSecond ?? 0) : 0), 0);
  const bulk = [
    ...(active.some((t) => t.status !== "saving") ? [{ label: "Pause all", onSelect: actions.onPauseAll }] : []),
    ...(paused.length > 0 ? [{ label: "Resume all", onSelect: actions.onResumeAll }] : []),
    ...(finished > 0 ? [{ label: "Clear finished", onSelect: actions.onClearFinished }] : []),
  ];
  const title =
    active.length > 0
      ? `Uploading ${active.length} ${active.length === 1 ? "file" : "files"}`
      : paused.length > 0
        ? `${paused.length} paused`
        : "Uploads";

  return (
    <m.section
      aria-label="Uploads"
      className="cg-panel cg-menu fixed right-4 bottom-4 z-30 flex max-h-[50dvh] w-[min(380px,calc(100vw-2rem))] flex-col rounded-[24px] p-2"
      initial={{ opacity: 0, y: 24, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 16, scale: 0.98 }}
      transition={GLIDE}
    >
      <header className="flex items-center gap-2 py-1 pr-1 pl-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {totalSpeed > 0 && (
          <span className="text-xs text-(--cg-muted) tabular-nums" aria-label="Upload speed">{formatSpeed(totalSpeed)}</span>
        )}
        <span className="ml-auto" />
        {onSpeedChange ? (
          <SpeedMenu speed={speed} onSpeedChange={onSpeedChange} transfer={transfer} bulk={bulk} />
        ) : (
          bulk.map(({ label, onSelect }) => (
            <button key={label} type="button" onClick={onSelect} className="px-1 text-xs font-semibold text-(--cg-accent-text) hover:underline">
              {label}
            </button>
          ))
        )}
      </header>
      <ul className="min-h-0 overflow-y-auto">
        <AnimatePresence initial={false}>
        {uploads.map((task) => {
          const fraction = task.size > 0 ? task.sentBytes / task.size : 0;
          const showBar = task.status === "uploading" || task.status === "saving" || task.status === "paused";
          return (
            <m.li
              key={task.id}
              className="overflow-hidden rounded-2xl"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={GLIDE}
            >
              <div className="px-3 py-2">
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
                  <m.div
                    className={`h-full rounded-full transition-colors ${task.status === "paused" ? "bg-(--cg-muted)" : "bg-(--cg-accent)"}`}
                    initial={false}
                    animate={{ width: `${fraction * 100}%` }}
                    transition={FOLLOW}
                  />
                </div>
              )}
              </div>
            </m.li>
          );
        })}
        </AnimatePresence>
      </ul>
    </m.section>
  );
}
