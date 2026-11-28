import { Check, ChevronDown, Download, Pause, Play, RotateCw, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { FOLLOW, GLIDE, POP } from "../motion";
import { useGlide } from "../useGlide";
import { MENU_GLIDE, MENU_OPTIONS } from "./menus";
import { SLOW_CHUNK_MS, type SpeedChoice } from "@/core/drive/autoSpeed";
import type { DownloadTask, UploadTask } from "@/core/drive/controller";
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
  onCancelDownload?: (id: string) => void;
  onPauseDownload?: (id: string) => void;
  onResumeDownload?: (id: string) => void;
  onRetryDownload?: (id: string) => void;
}

interface UploadPanelProps extends UploadActions {
  uploads: UploadTask[];
  downloads?: DownloadTask[];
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

/**
 * "8/16 · 8 conn · 0.9s", with the long form as a tooltip, and whether
 * Telegram is throttling.
 */
function transferSummary(transfer: TransferStats): { line: string; detail: string; throttled: boolean } {
  const short = [`${transfer.chunksInFlight}/${transfer.chunkLimit}`];
  const long = [`${transfer.chunksInFlight} of ${transfer.chunkLimit} chunks in flight`];
  if (transfer.connections !== null) {
    short.push(`${transfer.connections} conn`);
    long.push(`${transfer.connections} connections`);
  }
  if (transfer.chunkMs !== null) {
    const seconds = (transfer.chunkMs / 1000).toFixed(1);
    short.push(`${seconds}s`);
    long.push(`${seconds} s per chunk`);
  }
  const throttled = transfer.chunkMs !== null && transfer.chunkMs > SLOW_CHUNK_MS;
  if (throttled) long.push("Telegram is limiting speed; a higher setting won’t help");
  return { line: short.join(" · "), detail: long.join(" · "), throttled };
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
          <DropdownMenu.Label
            title={summary.detail}
            aria-label={summary.detail}
            className="flex items-center gap-1.5 px-3 pt-2 pb-1 text-[11px] leading-4 text-(--cg-faint) tabular-nums"
          >
            {summary.line}
            {summary.throttled && (
              <span className="ml-auto flex items-center gap-1 text-(--cg-danger)">
                <span aria-hidden className="size-1.5 rounded-full bg-current" />
                Throttled
              </span>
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
  "grid size-8 shrink-0 place-items-center rounded-full text-(--cg-muted) hover:bg-(--cg-hover) hover:text-(--cg-text) disabled:pointer-events-none disabled:opacity-40 pointer-coarse:size-10";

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

function downloadStatusText(task: DownloadTask): string {
  const progress = `${formatSize(task.receivedBytes)} of ${formatSize(task.size)}`;
  switch (task.status) {
    case "queued":
      return `Waiting · ${formatSize(task.size)}`;
    case "downloading": {
      if (task.bytesPerSecond === null) return task.receivedBytes > 0 ? progress : `Starting · ${formatSize(task.size)}`;
      const left = formatTimeLeft(task.size - task.receivedBytes, task.bytesPerSecond);
      return [progress, formatSpeed(task.bytesPerSecond), left].filter(Boolean).join(" · ");
    }
    case "paused":
      return `Paused · ${progress}`;
    case "done":
      return `Downloaded · ${formatSize(task.size)}`;
    case "cancelled":
      return "Download cancelled";
    case "failed":
      return task.error ?? "Download failed";
  }
}

function DownloadButtons({ task, actions }: { task: DownloadTask; actions: UploadActions }) {
  const { status, id, name } = task;
  if (status === "done") {
    return (
      <m.span initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={POP} className="grid size-8 place-items-center">
        <Check aria-label="Downloaded" className="size-4 shrink-0 text-(--cg-accent-text)" />
      </m.span>
    );
  }
  if (status === "failed" || status === "cancelled") {
    return actions.onRetryDownload ? (
      <button type="button" aria-label={`Retry downloading ${name}`} onClick={() => actions.onRetryDownload?.(id)} className={ICON_BUTTON}>
        <RotateCw className="size-4" />
      </button>
    ) : null;
  }
  const paused = status === "paused";
  const toggle = paused ? actions.onResumeDownload : actions.onPauseDownload;
  return (
    <>
      {toggle && (
        <button
          type="button"
          aria-label={paused ? `Resume downloading ${name}` : `Pause downloading ${name}`}
          onClick={() => toggle(id)}
          className={ICON_BUTTON}
        >
          {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
        </button>
      )}
      {actions.onCancelDownload && (
        <button type="button" aria-label={`Cancel downloading ${name}`} onClick={() => actions.onCancelDownload?.(id)} className={ICON_BUTTON}>
          <X className="size-4" />
        </button>
      )}
    </>
  );
}

/** One upload or download in the list. */
function TransferRow(props: {
  name: string;
  status: string;
  failed: boolean;
  error: string | null;
  /** 0 to 1, or null for no bar. */
  fraction: number | null;
  paused?: boolean;
  downloading?: boolean;
  children: ReactNode;
}) {
  const { name, status, failed, error, fraction, paused, downloading, children } = props;
  return (
    <m.li
      className="overflow-hidden rounded-2xl"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={GLIDE}
    >
      <div className="px-3 py-2">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1 pr-1">
            <p className="flex items-center gap-1.5 text-sm font-medium" title={name}>
              {downloading && <Download aria-label="Download" className="size-3.5 shrink-0 text-(--cg-muted)" />}
              <span className="truncate">{name}</span>
            </p>
            <p className={`truncate text-xs tabular-nums ${failed ? "text-(--cg-danger)" : "text-(--cg-muted)"}`} title={error ?? undefined}>
              {status}
            </p>
          </div>
          {children}
        </div>
        {fraction !== null && (
          <div
            role="progressbar"
            aria-label={`${name} progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(fraction * 100)}
            className="mt-2 h-1 overflow-hidden rounded-full bg-(--cg-field)"
          >
            <m.div
              className={`h-full rounded-full transition-colors ${paused ? "bg-(--cg-muted)" : "bg-(--cg-accent)"}`}
              initial={false}
              animate={{ width: `${fraction * 100}%` }}
              transition={FOLLOW}
            />
          </div>
        )}
      </div>
    </m.li>
  );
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
  const shown = props.uploads.length + (props.downloads?.length ?? 0) > 0;
  return <AnimatePresence>{shown && <Panel key="uploads" {...props} />}</AnimatePresence>;
}

function Panel({ uploads, downloads = [], transfer, speed, onSpeedChange, ...actions }: UploadPanelProps) {
  /** Folded down to its header, out of the way of the files. */
  const [collapsed, setCollapsed] = useState(false);
  const active = uploads.filter(isActive);
  const pausedDownloads = downloads.filter((t) => t.status === "paused");
  const paused = [...uploads.filter((t) => t.status === "paused"), ...pausedDownloads];
  const receiving = downloads.filter((t) => t.status === "downloading" || t.status === "queued");
  const finished = uploads.length + downloads.length - active.length - receiving.length - paused.length;
  const count = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
  const bulk = [
    ...(active.some((t) => t.status !== "saving") || receiving.length > 0 ? [{ label: "Pause all", onSelect: actions.onPauseAll }] : []),
    ...(paused.length > 0 ? [{ label: "Resume all", onSelect: actions.onResumeAll }] : []),
    ...(finished > 0 ? [{ label: "Clear finished", onSelect: actions.onClearFinished }] : []),
  ];
  const title =
    active.length > 0 && receiving.length > 0
      ? `${active.length} up · ${receiving.length} down`
      : active.length > 0
        ? `Uploading ${count(active.length)}`
        : receiving.length > 0
          ? `Downloading ${count(receiving.length)}`
          : paused.length > 0
            ? `${paused.length} paused`
            : downloads.length > 0 && uploads.length === 0
              ? "Downloads"
              : uploads.length > 0 && downloads.length === 0
                ? "Uploads"
                : "Transfers";

  return (
    <m.section
      aria-label="Transfers"
      // Corner card on wider screens; across the bottom, above the home indicator, on phones.
      className="cg-panel cg-menu fixed right-4 bottom-4 z-30 flex max-h-[50dvh] w-[min(380px,calc(100vw-2rem))] flex-col rounded-[24px] p-2 max-sm:inset-x-3 max-sm:right-3 max-sm:bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-sm:max-h-[45dvh] max-sm:w-auto"
      initial={{ opacity: 0, y: 24, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 16, scale: 0.98 }}
      transition={GLIDE}
    >
      <header className="flex items-center gap-1 py-1 pr-1 pl-1">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? "Show transfers" : "Hide transfers"}
          onClick={() => setCollapsed((value) => !value)}
          className={`${ICON_BUTTON} shrink-0`}
        >
          <ChevronDown className={`size-4 transition-transform duration-200 ${collapsed ? "rotate-180" : ""}`} />
        </button>
        <h2 className="min-w-0 truncate text-sm font-semibold">{title}</h2>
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
      <ul className={`min-h-0 overflow-y-auto overscroll-contain ${collapsed ? "hidden" : ""}`}>
        <AnimatePresence initial={false}>
        {downloads.map((task) => (
          <TransferRow
            key={task.id}
            name={task.name}
            status={downloadStatusText(task)}
            failed={task.status === "failed"}
            error={task.error}
            fraction={task.status === "downloading" || task.status === "paused" ? (task.size > 0 ? task.receivedBytes / task.size : 0) : null}
            paused={task.status === "paused"}
            downloading
          >
            <DownloadButtons task={task} actions={actions} />
          </TransferRow>
        ))}
        {uploads.map((task) => {
          const showBar = task.status === "uploading" || task.status === "saving" || task.status === "paused";
          return (
            <TransferRow
              key={task.id}
              name={task.name}
              status={statusText(task)}
              failed={task.status === "failed"}
              error={task.error}
              fraction={showBar ? (task.size > 0 ? task.sentBytes / task.size : 0) : null}
              paused={task.status === "paused"}
            >
              <TaskButtons task={task} actions={actions} />
            </TransferRow>
          );
        })}
        </AnimatePresence>
      </ul>
    </m.section>
  );
}
