/**
 * Plays an image, video or song from the drive over the page. The file
 * streams as it plays (see adapters/browser/mediaStream), so a large video
 * starts at once and seeking fetches only what is needed. Videos play in
 * VideoPlayer, with subtitles, audio tracks and speed. Images open in a
 * @ramka/react lightbox: they grow out of their preview in the list, swipe
 * from one to the next, zoom (pinch, double-tap, Ctrl+scroll) and pull down
 * to close. Arrow keys move between the files in view.
 */
import { useContext, useEffect, useId, useMemo, useRef, useState, type SyntheticEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Lightbox from "@ramka/react/lightbox";
import { ChevronLeft, ChevronRight, Download, Music, X } from "lucide-react";
import type { DriveItem } from "@/core/drive/types";
import { fileKind, formatSize } from "@/core/drive/view";
import { ThemeRoot } from "./menus";
import { VideoPlayer, type SubtitleSource } from "./VideoPlayer";
import type { Remuxer } from "@/adapters/browser/remuxPlayback";
import type { EmbeddedSubtitles } from "@/adapters/browser/embeddedSubtitles";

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
  /** Subtitle files that go with a video. */
  subtitles?: (video: DriveItem) => SubtitleSource[];
  /** Reads a video's tracks, to play it with another audio track. */
  remux?: (video: DriveItem) => Promise<Remuxer | null>;
  /** Subtitles inside an MKV or WebM video, once it's open. */
  embedded?: (video: DriveItem) => EmbeddedSubtitles | null;
  /** The image viewer, shared with the previews in the file list it opens from. */
  viewer: Lightbox.LightboxHandle;
}

const NO_SUBTITLES: SubtitleSource[] = [];

type Load = { status: "loading" } | { status: "ready"; url: string } | { status: "unplayable" };

const ICON_BUTTON =
  "grid size-10 shrink-0 place-items-center rounded-full text-white/80 hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-30 pointer-coarse:size-11";
/** A sideways swipe at least this long, and more sideways than down, changes file. */
const SWIPE_PX = 50;
/** Chrome fades out as an image is pulled down to close. */
const PULL_FADE = { opacity: "calc(1 - var(--lightbox-pull-progress, 0))" };

/** Images in the lightbox, videos and songs in the player; each steps through its own kind. */
export function MediaViewer(props: MediaViewerProps) {
  const { files, current } = props;
  const images = useMemo(() => files.filter((file) => fileKind(file) === "images"), [files]);
  const others = useMemo(() => files.filter((file) => fileKind(file) !== "images"), [files]);
  const image = current !== null && fileKind(current) === "images";
  return (
    <>
      <ImageViewer {...props} files={images} current={image ? current : null} />
      <PlayerViewer {...props} files={others} current={image ? null : current} />
    </>
  );
}

/** A URL for the file from open(), released when the file changes or the viewer closes. */
function useOpened(file: DriveItem | null, open: MediaViewerProps["open"], release: MediaViewerProps["release"]) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  useEffect(() => {
    setLoad({ status: "loading" });
    if (!file) return;
    let live = true;
    let url: string | null = null;
    open(file).then(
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
  }, [file, open, release]);
  return [load, setLoad] as const;
}

/** The file's thumbnail as a URL, while it's shown. */
function usePoster(file: DriveItem | null, thumbnail: MediaViewerProps["thumbnail"]) {
  const [poster, setPoster] = useState<string | null>(null);
  useEffect(() => {
    setPoster(null);
    if (!file || !thumbnail) return;
    let live = true;
    let url: string | null = null;
    void thumbnail(file).then((bytes) => {
      if (!live || !bytes) return;
      url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
      setPoster(url);
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, thumbnail]);
  return poster;
}

function Unplayable({ file, onDownload }: { file: DriveItem; onDownload?: (id: string) => void }) {
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <p className="max-w-sm text-sm text-white/80">
        This browser can’t play “{file.name}”. Download it to open it in another app.
      </p>
      {onDownload && (
        <button
          type="button"
          onClick={() => onDownload(file.id)}
          className="flex h-10 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-black hover:bg-white/90"
        >
          <Download className="size-4" /> Download
        </button>
      )}
    </div>
  );
}

function ImageViewer(props: MediaViewerProps) {
  const { files, current, onChange, onDownload, viewer } = props;
  const root = useContext(ThemeRoot);
  const titleId = useId();
  const ids = useMemo(() => files.map((file) => file.id), [files]);

  // `current` is the source of truth (Back and the vault close it too); the lightbox follows it.
  // After React's commit: the lightbox renders synchronously (flushSync) as it opens and closes.
  useEffect(() => {
    queueMicrotask(() => {
      if (current && !viewer.isOpen) viewer.open(current.id);
      if (!current && viewer.isOpen) viewer.close();
    });
  }, [current, viewer]);

  return (
    <Lightbox.Root
      handle={viewer}
      itemIds={ids}
      onOpenChange={(isOpen) => !isOpen && onChange(null)}
      onValueChange={(id) => onChange(files.find((file) => file.id === id) ?? null)}
    >
      <Lightbox.Portal container={root ?? undefined}>
        <Lightbox.Backdrop className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm" />
        <Lightbox.Content aria-labelledby={titleId} className="fixed inset-0 z-50 flex flex-col text-white outline-none">
          <header style={PULL_FADE} className="flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:px-4">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="truncate text-sm font-semibold">{current?.name}</h2>
              <div className="flex gap-1 text-xs text-white/60">
                {current && formatSize(current.size)}
                {files.length > 1 && <Lightbox.Counter>{({ current: at, total }) => `· ${at} of ${total}`}</Lightbox.Counter>}
              </div>
            </div>
            {current && onDownload && (
              <button type="button" aria-label={`Download ${current.name}`} onClick={() => onDownload(current.id)} className={ICON_BUTTON}>
                <Download className="size-5" />
              </button>
            )}
            <Lightbox.Close aria-label="Close" className={ICON_BUTTON}>
              <X className="size-5" />
            </Lightbox.Close>
          </header>
          <div className="relative min-h-0 flex-1">
            <Lightbox.Slides aria-roledescription="carousel" aria-label="Images" className="size-full">
              {files.map((file, index) => (
                <Lightbox.Slide
                  key={file.id}
                  className="h-full min-w-full flex-[0_0_100%] px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-16"
                >
                  <Lightbox.Item index={index} itemId={file.id} aria-roledescription="slide" aria-label={`${index + 1} of ${files.length}`}>
                    {({ active }) => <ImageSlide {...props} current={file} active={active} />}
                  </Lightbox.Item>
                </Lightbox.Slide>
              ))}
            </Lightbox.Slides>
            <Lightbox.Previous aria-label="Previous" style={PULL_FADE} className={`${ICON_BUTTON} absolute top-1/2 left-3 -translate-y-1/2 data-[disabled]:invisible max-sm:hidden`}>
              <ChevronLeft className="size-6" />
            </Lightbox.Previous>
            <Lightbox.Next aria-label="Next" style={PULL_FADE} className={`${ICON_BUTTON} absolute top-1/2 right-3 -translate-y-1/2 data-[disabled]:invisible max-sm:hidden`}>
              <ChevronRight className="size-6" />
            </Lightbox.Next>
          </div>
        </Lightbox.Content>
      </Lightbox.Portal>
    </Lightbox.Root>
  );
}

/** One image: its thumbnail until the image has streamed in over it. Mounted only near the one shown. */
function ImageSlide(props: MediaViewerProps & { current: DriveItem; active: boolean }) {
  const { current: file, active, open, release, thumbnail, onDownload } = props;
  const [loaded, setLoaded] = useState(false);
  // Only the image shown downloads, one at a time as before: the neighbours ready to swipe to show their thumbnails.
  const [load, setLoad] = useOpened(active || loaded ? file : null, open, release);
  const poster = usePoster(file, thumbnail);
  /** The image's size, or its thumbnail's (the same shape) until it loads, so the viewer has a box to open into. */
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const measure = (fromImage: boolean) => (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
    if (width && height) setSize((known) => (known && !fromImage ? known : { width, height }));
  };

  if (load.status === "unplayable") return <div className="grid size-full place-items-center"><Unplayable file={file} onDownload={onDownload} /></div>;
  return (
    <Lightbox.Zoom>
      {/* Without a size (no thumbnail, or an SVG with only a viewBox), fill the space. */}
      <Lightbox.Media width={size?.width} height={size?.height} className={size ? "" : "size-full"}>
        {/* The thumbnail comes first while it shows: Zoom and Media size from the first image. */}
        {poster && !loaded && (
          <img src={poster} alt="" draggable={false} onLoad={measure(false)} className="rounded-lg object-contain [grid-area:1/1]" />
        )}
        {load.status === "ready" && (
          <img
            src={load.url}
            alt={file.name}
            draggable={false}
            onLoad={(event) => {
              measure(true)(event);
              setLoaded(true);
            }}
            onError={() => setLoad({ status: "unplayable" })}
            className="rounded-lg object-contain [grid-area:1/1]"
          />
        )}
      </Lightbox.Media>
      {!poster && !loaded && <p className="absolute inset-0 grid place-items-center text-sm text-white/60">Loading…</p>}
    </Lightbox.Zoom>
  );
}

function PlayerViewer(props: MediaViewerProps) {
  const { files, current, onChange, open, release, thumbnail, onDownload, subtitles, remux, embedded } = props;
  const root = useContext(ThemeRoot);
  const [load, setLoad] = useOpened(current, open, release);
  const poster = usePoster(current, thumbnail);
  const index = current ? files.findIndex((file) => file.id === current.id) : -1;
  const step = (by: number) => {
    const next = files[index + by];
    if (next) onChange(next);
  };
  const swipe = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!current) return;
    const onKey = (event: KeyboardEvent) => {
      // Left and right seek inside a focused player instead.
      if ((event.target as HTMLElement | null)?.closest("video, audio, [data-player]")) return;
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const kind = current ? fileKind(current) : null;
  const unplayable = () => setLoad({ status: "unplayable" });
  const videoSubtitles = useMemo(
    () => (current && kind === "videos" && subtitles ? subtitles(current) : NO_SUBTITLES),
    [current, kind, subtitles]
  );
  const videoRemux = useMemo(
    () => (current && kind === "videos" && remux ? () => remux(current) : undefined),
    [current, kind, remux]
  );
  /** A video fills the page, with the title bar and arrows over it while its controls show. */
  const fullVideo = Boolean(current && load.status === "ready" && kind === "videos");

  const titleBar = (
    <>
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
    </>
  );
  const arrows = (
    <>
      {index > 0 && (
        <button type="button" aria-label="Previous" onClick={() => step(-1)} className={`${ICON_BUTTON} absolute top-1/2 left-3 -translate-y-1/2 max-sm:hidden`}>
          <ChevronLeft className="size-6" />
        </button>
      )}
      {index >= 0 && index < files.length - 1 && (
        <button type="button" aria-label="Next" onClick={() => step(1)} className={`${ICON_BUTTON} absolute top-1/2 right-3 -translate-y-1/2 max-sm:hidden`}>
          <ChevronRight className="size-6" />
        </button>
      )}
    </>
  );

  return (
    <Dialog.Root open={current !== null} onOpenChange={(isOpen) => !isOpen && onChange(null)}>
      <Dialog.Portal container={root}>
        <Dialog.Overlay className="cg-fade fixed inset-0 z-50 bg-black/85 backdrop-blur-sm" />
        <Dialog.Content
          aria-describedby={undefined}
          className="cg-fade fixed inset-0 z-50 flex flex-col text-white outline-none"
        >
          {!fullVideo && (
            <header className="flex items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 sm:px-4">
              {titleBar}
            </header>
          )}

          <div
            className={`relative flex min-h-0 flex-1 touch-pan-y items-center justify-center ${
              fullVideo ? "" : "px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-16"
            }`}
            onPointerDown={(event) => {
              // Players keep their own gestures, such as scrubbing.
              const inPlayer = (event.target as HTMLElement).closest("video, audio, [data-player]");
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
            {current && load.status === "ready" && kind === "videos" && (
              <VideoPlayer
                key={load.url}
                src={load.url}
                poster={poster ?? undefined}
                subtitles={videoSubtitles}
                remux={videoRemux}
                embedded={current && embedded ? embedded(current) : null}
                onError={unplayable}
                overlay={(shown) => (
                  <div className={`transition-opacity duration-200 ${shown ? "opacity-100 [&_button]:pointer-events-auto" : "opacity-0"}`}>
                    <header className="absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/75 to-transparent px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-8 sm:px-4">
                      {titleBar}
                    </header>
                    {arrows}
                  </div>
                )}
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
            {current && load.status === "unplayable" && <Unplayable file={current} onDownload={onDownload} />}

            {!fullVideo && arrows}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
