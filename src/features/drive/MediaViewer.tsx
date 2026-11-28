/**
 * Plays an image, video or song from the drive over the page. The file
 * streams as it plays (see adapters/browser/mediaStream), so a large video
 * starts at once and seeking fetches only what is needed. Arrow keys move
 * between the files in view.
 */
import { useContext, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Download, Music, X } from "lucide-react";
import type { DriveItem } from "@/core/drive/types";
import { fileKind, formatSize, mediaType } from "@/core/drive/view";
import { ThemeRoot } from "./menus";

export interface MediaViewerProps {
  /** The files that can be stepped through, in list order. */
  files: DriveItem[];
  /** The one shown, or null when closed. */
  current: DriveItem | null;
  onChange: (file: DriveItem | null) => void;
  /** A playable URL for a file, or null when it can't be played here. */
  open: (file: DriveItem) => Promise<string | null>;
  /** Releases a URL from open(). */
  release: (url: string) => void;
  /** The file's preview, shown while it loads. */
  thumbnail?: (file: DriveItem) => Promise<Uint8Array | null>;
  onDownload?: (id: string) => void;
}

type Load = { status: "loading" } | { status: "ready"; url: string } | { status: "unplayable" };

const ICON_BUTTON =
  "grid size-10 shrink-0 place-items-center rounded-full text-white/80 hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-30 pointer-coarse:size-11";
/** A sideways swipe at least this long, and more sideways than down, changes file. */
const SWIPE_PX = 50;

export function MediaViewer(props: MediaViewerProps) {
  const { files, current, onChange, open, release, thumbnail, onDownload } = props;
  const root = useContext(ThemeRoot);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [poster, setPoster] = useState<string | null>(null);
  const index = current ? files.findIndex((file) => file.id === current.id) : -1;
  const step = (by: number) => {
    const next = files[index + by];
    if (next) onChange(next);
  };
  const swipe = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!current) return;
    let live = true;
    let url: string | null = null;
    setLoad({ status: "loading" });
    open(current).then(
      (result) => {
        if (!live) return result && release(result);
        url = result;
        setLoad(result ? { status: "ready", url: result } : { status: "unplayable" });
      },
      () => live && setLoad({ status: "unplayable" })
    );
    return () => {
      live = false;
      if (url) release(url);
    };
  }, [current, open, release]);

  useEffect(() => {
    setPoster(null);
    if (!current || !thumbnail) return;
    let live = true;
    let url: string | null = null;
    void thumbnail(current).then((bytes) => {
      if (!live || !bytes) return;
      url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      setPoster(url);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [current, thumbnail]);

  useEffect(() => {
    if (!current) return;
    const onKey = (event: KeyboardEvent) => {
      // Left and right seek inside a focused player instead.
      if ((event.target as HTMLElement | null)?.closest("video, audio")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const kind = current ? fileKind(current) : null;
  const unplayable = () => setLoad({ status: "unplayable" });

  return (
    <Dialog.Root open={current !== null} onOpenChange={(isOpen) => !isOpen && onChange(null)}>
      <Dialog.Portal container={root}>
        <Dialog.Overlay className="cg-fade fixed inset-0 z-50 bg-black/85 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          className="cg-fade fixed inset-0 z-50 flex flex-col text-white outline-none"
        >
          <header className="flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:px-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-sm font-semibold">{current?.name}</Dialog.Title>
              <p className="text-xs text-white/60">
                {current && formatSize(current.size)}
                {files.length > 1 && index >= 0 && ` · ${index + 1} of ${files.length}`}
              </p>
            </div>
            {current && onDownload && (
              <button type="button" aria-label={`Download ${current.name}`} onClick={() => onDownload(current.id)} className={ICON_BUTTON}>
                <Download className="size-5" />
              </button>
            )}
            <Dialog.Close aria-label="Close" className={ICON_BUTTON}>
              <X className="size-5" />
            </Dialog.Close>
          </header>

          <div
            className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-16"
            onPointerDown={(event) => {
              // Players keep their own gestures, such as scrubbing.
              const inPlayer = (event.target as HTMLElement).closest("video, audio");
              swipe.current = event.pointerType === "touch" && !inPlayer ? { x: event.clientX, y: event.clientY } : null;
            }}
            onPointerUp={(event) => {
              const start = swipe.current;
              swipe.current = null;
              if (!start) return;
              const dx = event.clientX - start.x;
              const dy = event.clientY - start.y;
              if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
            }}
            onPointerCancel={() => (swipe.current = null)}
          >
            {current && load.status === "ready" && kind === "images" && (
              <img
                key={load.url}
                src={load.url}
                alt={current.name}
                onError={unplayable}
                // An SVG with only a viewBox has no size of its own; let it fill the space.
                className={`cg-appear max-h-full max-w-full rounded-lg object-contain ${mediaType(current) === "image/svg+xml" ? "size-full" : ""}`}
              />
            )}
            {current && load.status === "ready" && kind === "videos" && (
              <video
                key={load.url}
                src={load.url}
                poster={poster ?? undefined}
                controls
                autoPlay
                playsInline
                onError={unplayable}
                className="max-h-full max-w-full rounded-lg bg-black"
              />
            )}
            {current && load.status === "ready" && kind === "audio" && (
              <div className="flex w-[min(420px,100%)] flex-col items-center gap-6">
                {poster ? (
                  <img src={poster} alt="" className="size-48 rounded-2xl object-cover" />
                ) : (
                  <span className="grid size-48 place-items-center rounded-2xl bg-white/10">
                    <Music className="size-16 text-white/60" />
                  </span>
                )}
                <audio key={load.url} src={load.url} controls autoPlay onError={unplayable} className="w-full" />
              </div>
            )}
            {load.status === "loading" &&
              (poster ? (
                <img src={poster} alt="" className="max-h-full max-w-full rounded-lg object-contain opacity-60 blur-sm" />
              ) : (
                <p className="text-sm text-white/60">Loading…</p>
              ))}
            {current && load.status === "unplayable" && (
              <div className="flex flex-col items-center gap-4 text-center">
                <p className="max-w-sm text-sm text-white/80">
                  This browser can’t play “{current.name}”. Download it to open it in another app.
                </p>
                {onDownload && (
                  <button
                    type="button"
                    onClick={() => onDownload(current.id)}
                    className="flex h-10 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-black hover:bg-white/90"
                  >
                    <Download className="size-4" /> Download
                  </button>
                )}
              </div>
            )}

            {index > 0 && (
              <button type="button" aria-label="Previous" onClick={() => step(-1)} className={`${ICON_BUTTON} absolute left-3 max-sm:hidden`}>
                <ChevronLeft className="size-6" />
              </button>
            )}
            {index >= 0 && index < files.length - 1 && (
              <button type="button" aria-label="Next" onClick={() => step(1)} className={`${ICON_BUTTON} absolute right-3 max-sm:hidden`}>
                <ChevronRight className="size-6" />
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
