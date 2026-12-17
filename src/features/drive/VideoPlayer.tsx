/**
 * The video player in the media viewer: its own controls, so it can offer
 * what the browser's don't everywhere.
 *
 * - Subtitles: files beside the video in the drive ("Movie.en.srt"), tracks
 *   inside the video where the browser exposes them, or a file from the
 *   device (picked or dropped). SRT, WebVTT and ASS/SSA. Size, colour,
 *   background and timing can be adjusted.
 * - Audio: switching between a video's audio tracks. Safari does this
 *   itself; elsewhere the file is read in the app and played through Media
 *   Source Extensions with the chosen track (adapters/browser/remuxPlayback),
 *   which also plays MKV in browsers that can't open it.
 * - Speed: presets from 0.25× to 2×, or any speed up to 4×.
 *
 * Speed, volume and subtitle style are remembered in this browser.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { RemuxAudioTrack, Remuxer } from "@/adapters/browser/remuxPlayback";
import type { EmbeddedSubtitles, EmbeddedTrack } from "@/adapters/browser/embeddedSubtitles";
import {
  AudioLines,
  Captions,
  CaptionsOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Gauge,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Settings,
  Type,
  Upload,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { SEEK_STRIP_COLUMNS } from "@/core/ports/storage";
import { cueTextAt, decodeSubtitles, MAX_SUBTITLE_BYTES, parseSubtitles, plain, type Cue } from "@/core/drive/subtitles";

/** A subtitle file beside the video in the drive. */
export interface SubtitleSource {
  id: string;
  fileName: string;
  /** What the file name adds to the video's: "en" for "Movie.en.srt", or "". */
  tag: string;
  /** Named after the video; otherwise just in its folder. */
  matched: boolean;
  read: () => Promise<Uint8Array>;
}

/** A URL from open() meaning: no stream for it here, play it through the app (remux) from the start. */
export const PLAY_IN_APP = "cloudgram-play-in-app:";

export interface VideoPlayerProps {
  /** The stream, or a PLAY_IN_APP URL to read and play the file through the app. */
  src: string;
  poster?: string;
  /** Seek-bar previews: a URL of the video's seek strip (LocalFile.seekStrip). */
  strip?: string;
  subtitles: readonly SubtitleSource[];
  /** The browser can't play it. */
  onError: () => void;
  /** Reads the file's tracks, to play it with another audio track. Null when that can't be done. */
  remux?: () => Promise<Remuxer | null>;
  /** Subtitles inside an MKV or WebM video, found as it streams. */
  embedded?: EmbeddedSubtitles | null;
  /** Drawn over the video and shown with the controls, such as the title bar. */
  overlay?: (shown: boolean) => ReactNode;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const MIN_SPEED = 0.25;
const MAX_SPEED = 4;
const SIZES = { small: 0.8, medium: 1, large: 1.3, huge: 1.7 } as const;
const COLORS = { white: "#ffffff", yellow: "#ffe14d", cyan: "#7ee8ff" } as const;
const BACKGROUNDS = ["shadow", "box"] as const;
type SubSize = keyof typeof SIZES;
type SubColor = keyof typeof COLORS;
type SubBackground = (typeof BACKGROUNDS)[number];

interface PlayerSettings {
  speed: number;
  volume: number;
  muted: boolean;
  size: SubSize;
  color: SubColor;
  background: SubBackground;
}

const SETTINGS_KEY = "cloudgram.player";
const DEFAULTS: PlayerSettings = { speed: 1, volume: 1, muted: false, size: "medium", color: "white", background: "shadow" };
const HIDE_CONTROLS_MS = 2500;
const DELAY_STEP = 0.25;

function loadSettings(): PlayerSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<PlayerSettings>;
    const number = (value: unknown, min: number, max: number, fallback: number) =>
      typeof value === "number" && value >= min && value <= max ? value : fallback;
    return {
      speed: number(saved.speed, MIN_SPEED, MAX_SPEED, DEFAULTS.speed),
      volume: number(saved.volume, 0, 1, DEFAULTS.volume),
      muted: saved.muted === true,
      size: saved.size && saved.size in SIZES ? saved.size : DEFAULTS.size,
      color: saved.color && saved.color in COLORS ? saved.color : DEFAULTS.color,
      background: saved.background && BACKGROUNDS.includes(saved.background) ? saved.background : DEFAULTS.background,
    };
  } catch {
    return DEFAULTS;
  }
}

/** Video files name languages with ISO 639-2 codes; their usual two-letter codes. */
const THREE_LETTER: Record<string, string> = {
  eng: "en", hin: "hi", spa: "es", fre: "fr", fra: "fr", ger: "de", deu: "de", ita: "it", por: "pt", rus: "ru",
  jpn: "ja", kor: "ko", chi: "zh", zho: "zh", ara: "ar", tur: "tr", pol: "pl", dut: "nl", nld: "nl", swe: "sv",
  nor: "no", dan: "da", fin: "fi", gre: "el", ell: "el", heb: "he", tha: "th", vie: "vi", ind: "id", msa: "ms",
  may: "ms", tam: "ta", tel: "te", mal: "ml", kan: "kn", ben: "bn", mar: "mr", guj: "gu", pan: "pa", urd: "ur",
  per: "fa", fas: "fa", ukr: "uk", cze: "cs", ces: "cs", hun: "hu", rum: "ro", ron: "ro", bul: "bg", hrv: "hr",
  srp: "sr", slo: "sk", slk: "sk", fil: "fil", tgl: "tl",
};

/** "en" as "English", "pt-BR.forced" as "Brazilian Portuguese (forced)"; other tags as they are. */
export function languageLabel(tag: string): string {
  const [code, ...rest] = tag.split(/[._ ]/).filter(Boolean);
  if (!code) return "";
  let name = code;
  if (/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i.test(code)) {
    try {
      const lookup = THREE_LETTER[code.toLowerCase()] ?? code;
      name = new Intl.DisplayNames(undefined, { type: "language" }).of(lookup) ?? code;
    } catch {
      // Not a language code after all.
    }
  }
  return rest.length ? `${name} (${rest.join(" ")})` : name;
}

function viewerLanguage(): string {
  return navigator.language.split("-")[0].toLowerCase();
}

/** "English", or the file name for one not named after the video. */
function sourceLabel(source: SubtitleSource): string {
  return source.matched ? languageLabel(source.tag) || "Subtitles" : source.fileName;
}

/** "English · SDH", "Signs", or "Track 3". */
function embeddedLabel(track: EmbeddedTrack): string {
  const language = track.language ? languageLabel(track.language) : "";
  const label =
    track.name && language && !track.name.toLowerCase().includes(language.toLowerCase())
      ? `${language} · ${track.name}`
      : track.name || language || `Track ${track.number}`;
  return track.forced ? `${label} (forced)` : label;
}

/** The track inside the video to turn on: in the viewer's language, else marked default, else the first. */
function preferredEmbedded(tracks: readonly EmbeddedTrack[]): EmbeddedTrack | undefined {
  const text = tracks.filter((track) => track.format && !track.forced);
  const language = viewerLanguage();
  const named = (track: EmbeddedTrack) => {
    const code = (track.language ?? "").toLowerCase().split("-")[0];
    return code === language || THREE_LETTER[code] === language;
  };
  return text.find(named) ?? text.find((track) => track.default) ?? text[0] ?? tracks.find((track) => track.format);
}

const CODEC_NAMES: Record<string, string> = {
  aac: "AAC", mp3: "MP3", opus: "Opus", vorbis: "Vorbis", flac: "FLAC", ac3: "Dolby Digital", eac3: "Dolby Digital Plus",
  dts: "DTS", truehd: "Dolby TrueHD",
};
const CHANNELS: Record<number, string> = { 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" };

/** "Hindi", "Director's commentary", or "Track 2". */
function remuxTrackLabel(track: RemuxAudioTrack): string {
  const language = track.language ? languageLabel(track.language) : "";
  if (track.name && language && !track.name.toLowerCase().includes(language.toLowerCase())) return `${language} · ${track.name}`;
  return track.name || language || `Track ${track.index + 1}`;
}

/** "Dolby Digital 5.1". */
function codecLabel(track: RemuxAudioTrack): string {
  const codec = CODEC_NAMES[track.codec] ?? (track.codec.startsWith("pcm") ? "PCM" : track.codec.toUpperCase());
  const channels = CHANNELS[track.channels] ?? (track.channels ? `${track.channels} ch` : "");
  return channels ? `${codec} ${channels}` : codec;
}

/** The seek strip's frame nearest `fraction` of the way in, as a background. */
export function stripTile(url: string, fraction: number): CSSProperties {
  const count = SEEK_STRIP_COLUMNS ** 2;
  const index = Math.min(Math.max(Math.floor(fraction * count), 0), count - 1);
  const step = 100 / (SEEK_STRIP_COLUMNS - 1);
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: `${SEEK_STRIP_COLUMNS * 100}% ${SEEK_STRIP_COLUMNS * 100}%`,
    backgroundPosition: `${(index % SEEK_STRIP_COLUMNS) * step}% ${Math.floor(index / SEEK_STRIP_COLUMNS) * step}%`,
  };
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function formatSpeed(speed: number): string {
  return speed === 1 ? "Normal" : `${Number(speed.toFixed(2))}×`;
}

function formatDelay(delay: number): string {
  return delay === 0 ? "0.0s" : `${delay > 0 ? "+" : "−"}${Math.abs(delay).toFixed(2).replace(/0$/, "")}s`;
}

/** The audio tracks API, which TypeScript's DOM types leave out. */
interface AudioTrackLike {
  enabled: boolean;
  label: string;
  language: string;
}
interface AudioTrackListLike extends EventTarget {
  readonly length: number;
  [index: number]: AudioTrackLike;
}
function audioTracksOf(video: HTMLVideoElement): AudioTrackListLike | undefined {
  return (video as unknown as { audioTracks?: AudioTrackListLike }).audioTracks;
}

/** Subtitles to choose from: loaded into cues (drive files, device files) or a track inside the video. */
type Choice =
  | { kind: "off" }
  | { kind: "cues"; id: string }
  | { kind: "track"; index: number }
  /** A text track inside an MKV or WebM, by track number. */
  | { kind: "embedded"; number: number };
type Page = "main" | "subtitles" | "style" | "audio" | "speed";

interface LocalSubtitles {
  id: string;
  label: string;
}

/** Where the picture is drawn inside the element, which letterboxes it. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  rootWidth: number;
  rootHeight: number;
}

const BAR_BUTTON =
  "grid size-9 shrink-0 place-items-center rounded-full text-white/90 hover:bg-white/15 hover:text-white disabled:opacity-40 pointer-coarse:size-10";

export function VideoPlayer({ src, poster, strip, subtitles, onError, remux, embedded, overlay }: VideoPlayerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const [settings, setSettings] = useState(loadSettings);
  const change = useCallback((patch: Partial<PlayerSettings>) => setSettings((current) => ({ ...current, ...patch })), []);
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Private browsing: kept for this visit only.
    }
  }, [settings]);

  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [awake, setAwake] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  /** The pointer over the timeline: where, of how wide, and the time there. */
  const [scrub, setScrub] = useState<{ x: number; width: number; time: number } | null>(null);

  // Subtitles.
  const cueStore = useRef(new Map<string, Cue[]>());
  const [locals, setLocals] = useState<LocalSubtitles[]>([]);
  const [tracks, setTracks] = useState<{ index: number; label: string }[]>([]);
  const [choice, setChoice] = useState<Choice>({ kind: "off" });
  /** The last subtitles shown, for the captions button to turn back on. */
  const [lastOn, setLastOn] = useState<Choice | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [delay, setDelay] = useState(0);
  const [caption, setCaption] = useState("");

  // Audio tracks: null where the browser doesn't expose them.
  const [audio, setAudio] = useState<{ label: string; enabled: boolean }[] | null>(null);

  // Another audio track: the file is played through the app (see remuxPlayback), once it has been read.
  const [remuxer, setRemuxer] = useState<Remuxer | null | undefined>(remux ? undefined : null);
  /** The audio track played through the app, or null while the browser plays the file itself. -1: none. */
  const [remuxAudio, setRemuxAudio] = useState<number | null>(null);
  const remuxReady = useRef<Promise<Remuxer | null>>(Promise.resolve(null));
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const resume = useRef({ at: 0, play: true });
  useEffect(() => {
    if (!remux) return setRemuxer(null);
    let live = true;
    const probe = remux().catch(() => null);
    remuxReady.current = probe;
    void probe.then((found) => live && setRemuxer(found));
    return () => {
      live = false;
      void probe.then((found) => found?.dispose());
    };
  }, [remux]);

  const say = useCallback((text: string) => setNote(text), []);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), 3500);
    return () => clearTimeout(timer);
  }, [note]);

  const choose = useCallback((next: Choice) => {
    setChoice(next);
    if (next.kind !== "off") setLastOn(next);
  }, []);

  /** Reads a subtitle file into cues, then shows it. */
  const loadCues = useCallback(
    async (id: string, name: string, read: () => Promise<Uint8Array>) => {
      if (cueStore.current.has(id)) return choose({ kind: "cues", id });
      setLoadingId(id);
      try {
        const cues = parseSubtitles(decodeSubtitles(await read()));
        if (cues.length === 0) return say(`No subtitles found in “${name}”.`);
        cueStore.current.set(id, cues);
        choose({ kind: "cues", id });
      } catch (error) {
        say(error instanceof RangeError ? `“${name}” is too large for a subtitle file.` : `Couldn’t read “${name}”.`);
      } finally {
        setLoadingId((current) => (current === id ? null : current));
      }
    },
    [choose, say]
  );

  const loadDriveSubtitles = useCallback(
    (source: SubtitleSource) => loadCues(source.id, source.fileName, source.read),
    [loadCues]
  );

  const loadDeviceFile = useCallback(
    (file: File) => {
      const id = `local:${crypto.randomUUID()}`;
      if (file.size > MAX_SUBTITLE_BYTES) return say(`“${file.name}” is too large for a subtitle file.`);
      void loadCues(id, file.name, async () => new Uint8Array(await file.arrayBuffer())).then(() => {
        if (cueStore.current.has(id)) setLocals((current) => [...current, { id, label: file.name }]);
      });
    },
    [loadCues, say]
  );

  // Text subtitles inside the video, as its header is read. Picture subtitles (Blu-ray PGS, DVD VobSub)
  // can't be drawn here, so they aren't offered.
  const textTracks = (source: EmbeddedSubtitles) => (source.tracks() ?? []).filter((track) => track.format);
  const [embeddedTracks, setEmbeddedTracks] = useState<EmbeddedTrack[]>(() => (embedded ? textTracks(embedded) : []));
  /** Percent of the indexed subtitles fetched so far, while some are still to come. */
  const [embeddedLoading, setEmbeddedLoading] = useState<number | null>(null);
  useEffect(() => {
    if (!embedded) return setEmbeddedTracks([]);
    const update = () => {
      setEmbeddedTracks((current) => {
        const next = textTracks(embedded);
        return next.length === current.length ? current : next;
      });
      const progress = embedded.progress();
      setEmbeddedLoading(progress && progress.done < progress.total ? Math.floor((progress.done / progress.total) * 100) : null);
    };
    update();
    const video = videoRef.current;
    // After a seek, the subtitles from there on are fetched first.
    const onSeeking = () => video && embedded.focus(video.currentTime);
    video?.addEventListener("seeking", onSeeking);
    const unsubscribe = embedded.subscribe(update);
    return () => {
      unsubscribe();
      video?.removeEventListener("seeking", onSeeking);
    };
  }, [embedded]);

  // Subtitle files named after the video come on by themselves: the one in the viewer's language if there are
  // several. So does the only subtitle file in the folder, and a track inside the video marked as forced.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (autoPicked.current) return;
    const matched = subtitles.filter((source) => source.matched);
    const preferred =
      matched.find((source) => source.tag.toLowerCase().split(/[._ -]/)[0] === viewerLanguage()) ??
      matched.find((source) => source.tag === "") ??
      matched[0] ??
      (subtitles.length === 1 ? subtitles[0] : undefined);
    if (preferred) {
      autoPicked.current = true;
      void loadDriveSubtitles(preferred);
      return;
    }
    const forced = embeddedTracks.find((track) => track.forced && track.format);
    if (forced) {
      autoPicked.current = true;
      choose({ kind: "embedded", number: forced.number });
    } else if (embeddedTracks.some((track) => track.format) && subtitles.length === 0) {
      autoPicked.current = true;
      say("This video has subtitles. Turn them on with the CC button.");
    }
  }, [subtitles, embeddedTracks, loadDriveSubtitles, choose, say]);

  // The video's own settings follow the remembered ones.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = settings.speed;
    video.defaultPlaybackRate = settings.speed;
  }, [settings.speed]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = settings.volume;
    video.muted = settings.muted;
  }, [settings.volume, settings.muted]);

  /** Tracks inside the video, and its audio tracks, as the browser finds them. */
  const readTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const found: { index: number; label: string }[] = [];
    for (let index = 0; index < video.textTracks.length; index++) {
      const track = video.textTracks[index];
      if (track.kind !== "subtitles" && track.kind !== "captions") continue;
      found.push({ index, label: track.label || languageLabel(track.language) || `Track ${found.length + 1}` });
    }
    setTracks(found);
    const list = audioTracksOf(video);
    if (!list) return setAudio(null);
    const entries: { label: string; enabled: boolean }[] = [];
    for (let index = 0; index < list.length; index++) {
      const track = list[index];
      entries.push({ label: track.label || languageLabel(track.language) || `Track ${index + 1}`, enabled: track.enabled });
    }
    setAudio(entries);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const list = audioTracksOf(video);
    const events = ["addtrack", "removetrack", "change"];
    for (const event of events) {
      video.textTracks.addEventListener(event, readTracks);
      list?.addEventListener(event, readTracks);
    }
    return () => {
      for (const event of events) {
        video.textTracks.removeEventListener(event, readTracks);
        list?.removeEventListener(event, readTracks);
      }
    };
  }, [readTracks]);

  // Tracks inside the video are read here, not drawn by the browser, so they look like the rest.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    for (let index = 0; index < video.textTracks.length; index++) {
      const track = video.textTracks[index];
      const wanted = choice.kind === "track" && choice.index === index ? "hidden" : "disabled";
      if (track.mode !== wanted) track.mode = wanted;
    }
  }, [choice, tracks]);

  // No stream for it: straight to playing it through the app.
  const inApp = src.startsWith(PLAY_IN_APP);
  useEffect(() => {
    if (inApp) failedRef.current();
  }, [inApp]);

  // Playing through the app: from where the browser had got to.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !remuxer || remuxAudio === null) return;
    setWaiting(true);
    const stop = remuxer.attach(video, remuxAudio, resume.current.at, () => onErrorRef.current());
    if (resume.current.play) void video.play().catch(() => {});
    return stop;
  }, [remuxer, remuxAudio]);

  /** What's on screen now: called every frame. */
  const tick = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const now = video.currentTime;
    setTime(Math.floor(now * 10) / 10);
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= now + 0.5 && video.buffered.end(i) >= now) {
        setBuffered(Math.floor(video.buffered.end(i)));
        break;
      }
    }
    const at = now - delay;
    if (choice.kind === "cues") {
      setCaption(cueTextAt(cueStore.current.get(choice.id) ?? [], at));
    } else if (choice.kind === "embedded") {
      setCaption(embedded ? cueTextAt(embedded.cues(choice.number), at) : "");
    } else if (choice.kind === "track") {
      const cues = video.textTracks[choice.index]?.cues;
      const showing: string[] = [];
      for (let i = 0; cues && i < cues.length; i++) {
        const cue = cues[i] as TextTrackCue & { text?: string };
        if (cue.startTime <= at && cue.endTime > at && cue.text) showing.push(plain(cue.text));
      }
      setCaption(showing.join("\n"));
    } else {
      setCaption("");
    }
  }, [choice, delay, embedded]);

  useEffect(() => {
    let frame = requestAnimationFrame(function loop() {
      tick();
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [tick]);

  // Where the picture sits, for the subtitles and controls to sit on it.
  const measure = useCallback(() => {
    const video = videoRef.current;
    const root = rootRef.current;
    if (!video || !root) return;
    const width = video.clientWidth;
    const height = video.clientHeight;
    const scale = video.videoWidth && video.videoHeight ? Math.min(width / video.videoWidth, height / video.videoHeight) : 0;
    const shown = scale ? { width: video.videoWidth * scale, height: video.videoHeight * scale } : { width, height };
    setBox({
      left: video.offsetLeft + (width - shown.width) / 2,
      top: video.offsetTop + (height - shown.height) / 2,
      width: shown.width,
      height: shown.height,
      rootWidth: root.clientWidth,
      rootHeight: root.clientHeight,
    });
  }, []);
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Controls hide while it plays and the pointer rests.
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = useCallback(() => {
    setAwake(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setAwake(false), HIDE_CONTROLS_MS);
  }, []);
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const controlsShown = awake || !playing || page !== null;

  // Keys go to the player from the start.
  useEffect(() => rootRef.current?.focus({ preventScroll: true }), []);

  // Escape closes an open menu before it can close the viewer.
  useEffect(() => {
    if (!page) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      setPage(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [page]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  };
  const seekBy = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.min(Math.max(0, video.currentTime + seconds), video.duration || Infinity);
    wake();
  };
  const toggleFullscreen = () => {
    const root = rootRef.current;
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!root || !video) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    if (root.requestFullscreen) {
      void root.requestFullscreen().then(
        () => {
          // Phones turn sideways for a wide video.
          const orientation = screen.orientation as ScreenOrientation & { lock?: (to: string) => Promise<void> };
          if (video.videoWidth > video.videoHeight) void orientation.lock?.("landscape").catch(() => {});
        },
        () => {}
      );
    } else {
      // iPhone: only the video itself goes full screen, with the system's own controls.
      video.webkitEnterFullscreen?.();
    }
  };
  const toggleCaptions = () => {
    if (choice.kind !== "off") return setChoice({ kind: "off" });
    if (lastOn) return setChoice(lastOn);
    const first = subtitles[0];
    if (first) return void loadDriveSubtitles(first);
    const inside = preferredEmbedded(embeddedTracks);
    if (inside) return choose({ kind: "embedded", number: inside.number });
    if (tracks[0]) return choose({ kind: "track", index: tracks[0].index });
    setPage("subtitles");
  };
  const stepSpeed = (by: 1 | -1) => {
    const index = SPEEDS.findIndex((speed) => speed >= settings.speed);
    const next = SPEEDS[Math.min(Math.max((index < 0 ? SPEEDS.length : index) + by, 0), SPEEDS.length - 1)];
    change({ speed: next });
    say(`Speed ${formatSpeed(next)}`);
  };
  const chooseRemuxAudio = (index: number) => {
    const video = videoRef.current;
    if (!video || !remuxer) return;
    const current = remuxAudio ?? remuxer.audioTracks.find((track) => track.primary)?.index ?? 0;
    if (index === current) return;
    resume.current = { at: video.currentTime, play: !video.paused };
    setRemuxAudio(index);
  };
  /** The browser can't play the file: play it through the app if it can be. */
  const failed = () => {
    if (remuxAudio !== null) return onError();
    void remuxReady.current.then((found) => {
      if (!found) return onError();
      const pick = found.audioTracks.find((track) => track.primary && track.playable) ?? found.audioTracks.find((track) => track.playable);
      if (!pick && found.audioTracks.length > 0) say("This browser can’t play the video’s sound.");
      resume.current = { at: videoRef.current?.currentTime ?? 0, play: true };
      setRemuxer(found);
      setRemuxAudio(pick?.index ?? -1);
    });
  };
  const failedRef = useRef(failed);
  failedRef.current = failed;
  const chooseAudio = (index: number) => {
    const list = videoRef.current && audioTracksOf(videoRef.current);
    if (!list) return;
    // Enable the new one first: some browsers pause with no track enabled.
    list[index].enabled = true;
    for (let i = 0; i < list.length; i++) if (i !== index) list[i].enabled = false;
    readTracks();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target !== rootRef.current && target.closest("input, [role=menu]")) return;
    // A focused button presses itself.
    if (target.closest("button") && (event.key === " " || event.key === "Enter")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const video = videoRef.current;
    const handled = (() => {
      switch (event.key) {
        case " ":
        case "k":
          togglePlay();
          return true;
        case "ArrowLeft":
          seekBy(-5);
          return true;
        case "ArrowRight":
          seekBy(5);
          return true;
        case "j":
          seekBy(-10);
          return true;
        case "l":
          seekBy(10);
          return true;
        case "ArrowUp":
        case "ArrowDown": {
          const volume = Math.min(1, Math.max(0, settings.volume + (event.key === "ArrowUp" ? 0.1 : -0.1)));
          change({ volume: Math.round(volume * 10) / 10, muted: false });
          say(`Volume ${Math.round(volume * 100)}%`);
          return true;
        }
        case "m":
          change({ muted: !settings.muted });
          return true;
        case "f":
          toggleFullscreen();
          return true;
        case "c":
          toggleCaptions();
          return true;
        case ">":
          stepSpeed(1);
          return true;
        case "<":
          stepSpeed(-1);
          return true;
        case "Home":
          if (video) video.currentTime = 0;
          return true;
        default:
          return false;
      }
    })();
    if (handled) {
      event.preventDefault();
      wake();
    }
  };

  /** Clicks on the picture: play and pause with a mouse; show and hide the controls by touch. */
  const onPictureClick = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    if (page) return setPage(null);
    if (event.pointerType === "mouse") {
      togglePlay();
      wake();
    } else if (controlsShown && playing) {
      clearTimeout(hideTimer.current);
      setAwake(false);
    } else {
      wake();
    }
  };

  // Subtitles span the picture, but never narrower than a line needs.
  const span = box && Math.min(box.rootWidth, Math.max(box.width, 360));
  const spanLeft = box && span !== null ? Math.min(Math.max(0, box.left + (box.width - span) / 2), box.rootWidth - span) : 0;
  const pictureBottom = box ? box.rootHeight - (box.top + box.height) : 0;
  const captionPx = Math.min(Math.max((box?.width ?? 640) * 0.032, 13), 44) * SIZES[settings.size];

  const choiceLabel = (() => {
    if (choice.kind === "off") return "Off";
    if (choice.kind === "track") return tracks.find((track) => track.index === choice.index)?.label ?? "On";
    if (choice.kind === "embedded") {
      const track = embeddedTracks.find((candidate) => candidate.number === choice.number);
      return track ? embeddedLabel(track) : "On";
    }
    const drive = subtitles.find((source) => source.id === choice.id);
    if (drive) return sourceLabel(drive);
    return locals.find((local) => local.id === choice.id)?.label ?? "On";
  })();
  const nativeAudio = audio && audio.length > 1 ? audio : null;
  const remuxTracks = !nativeAudio && remuxer && remuxer.audioTracks.length > 1 ? remuxer.audioTracks : null;
  const currentRemuxAudio = remuxAudio ?? remuxTracks?.find((track) => track.primary)?.index ?? 0;
  const audioLabel = nativeAudio
    ? nativeAudio.find((track) => track.enabled)?.label
    : remuxTracks && remuxTracks[currentRemuxAudio] && remuxTrackLabel(remuxTracks[currentRemuxAudio]);
  const VolumeIcon = settings.muted || settings.volume === 0 ? VolumeX : settings.volume < 0.5 ? Volume1 : Volume2;
  const played = duration ? (time / duration) * 100 : 0;
  const loaded = duration ? (Math.max(buffered, time) / duration) * 100 : 0;

  return (
    <div
      ref={rootRef}
      data-player
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerMove={(event) => event.pointerType === "mouse" && wake()}
      className={`pointer-events-none relative size-full bg-black outline-none select-none ${
        !controlsShown && fullscreen ? "cursor-none" : ""
      }`}
    >
      <video
        ref={videoRef}
        src={inApp ? undefined : src}
        poster={poster}
        autoPlay
        playsInline
        disablePictureInPicture
        onError={failed}
        onPlay={() => {
          setPlaying(true);
          wake();
        }}
        onPause={() => setPlaying(false)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          setDuration(video.duration);
          video.playbackRate = settings.speed;
          readTracks();
          measure();
        }}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onResize={measure}
        onVolumeChange={(event) => {
          const { volume, muted } = event.currentTarget;
          if (volume !== settings.volume || muted !== settings.muted) change({ volume, muted });
        }}
        onRateChange={(event) => {
          const rate = event.currentTarget.playbackRate;
          if (rate !== settings.speed && rate >= MIN_SPEED && rate <= MAX_SPEED) change({ speed: rate });
        }}
        className="absolute inset-0 size-full object-contain"
      />

      {box && (
        <>
          {/* The picture: clicks, and subtitle files dropped on it. */}
          <div
            className="pointer-events-auto absolute"
            style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            onPointerUp={onPictureClick}
            onDoubleClick={toggleFullscreen}
            onDragOver={(event) => {
              if ([...event.dataTransfer.items].some((item) => item.kind === "file")) event.preventDefault();
            }}
            onDrop={(event) => {
              const file = event.dataTransfer.files[0];
              if (!file) return;
              event.preventDefault();
              event.stopPropagation();
              loadDeviceFile(file);
            }}
          />

          {waiting && (
            <LoaderCircle
              className="absolute size-10 animate-spin text-white/80"
              style={{ left: box.left + box.width / 2 - 20, top: box.top + box.height / 2 - 20 }}
            />
          )}

          {caption && (
            <div
              aria-live="off"
              className="absolute flex justify-center px-4 text-center transition-[bottom] duration-200"
              style={{
                left: spanLeft,
                width: span ?? undefined,
                bottom: controlsShown ? Math.max(pictureBottom + 18, 88) : pictureBottom + 18,
              }}
            >
              <p
                className={`whitespace-pre-line rounded-md px-2 py-0.5 leading-snug font-medium ${
                  settings.background === "box" ? "bg-black/75" : ""
                }`}
                style={{
                  fontSize: captionPx,
                  color: COLORS[settings.color],
                  textShadow:
                    settings.background === "shadow"
                      ? "0 0 3px #000, 0 0 3px #000, 0 1px 2px #000, 0 0 8px rgb(0 0 0 / 0.6)"
                      : undefined,
                }}
              >
                {caption}
              </p>
            </div>
          )}

          {note && (
            <p
              role="status"
              className="cg-fade absolute rounded-full bg-black/75 px-3 py-1.5 text-xs font-medium text-white"
              style={{ left: box.left + box.width / 2, top: box.top + 12, transform: "translateX(-50%)" }}
            >
              {note}
            </p>
          )}

          {overlay?.(controlsShown)}

          {/* Controls, along the bottom. */}
          <div
            className={`absolute inset-x-0 bottom-0 transition-opacity duration-200 ${controlsShown ? "pointer-events-auto opacity-100" : "opacity-0"}`}
            onPointerMove={wake}
          >
            <div className="bg-gradient-to-t from-black/85 via-black/50 to-transparent px-3 pt-10 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-5">
              <div
                className="group relative flex h-4 items-center"
                // The time under the pointer, shown above the timeline: on hover, and while a finger drags.
                onPointerMove={(event) => {
                  if (!duration) return;
                  const bar = event.currentTarget.getBoundingClientRect();
                  const fraction = Math.min(Math.max((event.clientX - bar.left) / bar.width, 0), 1);
                  setScrub({ x: fraction * bar.width, width: bar.width, time: fraction * duration });
                }}
                onPointerLeave={() => setScrub(null)}
                onPointerCancel={() => setScrub(null)}
              >
                <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/25 transition-[height] group-hover:h-1.5">
                  <div className="absolute inset-y-0 left-0 bg-white/35" style={{ width: `${loaded}%` }} />
                  {scrub && <div className="absolute inset-y-0 left-0 bg-white/30" style={{ width: scrub.x }} />}
                  <div className="absolute inset-y-0 left-0 bg-(--cg-accent)" style={{ width: `${played}%` }} />
                </div>
                {scrub && strip && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute bottom-full mb-10 h-[90px] w-40 -translate-x-1/2 rounded-md bg-black bg-no-repeat shadow-lg ring-1 ring-white/10"
                    style={{ left: Math.min(Math.max(scrub.x, 80), scrub.width - 80), ...stripTile(strip, scrub.time / duration) }}
                  />
                )}
                {scrub && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute bottom-full mb-2.5 -translate-x-1/2 rounded-md bg-black/85 px-2 py-1 text-xs font-semibold text-white tabular-nums shadow-lg ring-1 ring-white/10"
                    // Kept inside the bar at its ends; under the frame, when there is one.
                    style={{ left: Math.min(Math.max(scrub.x, strip ? 80 : 26), scrub.width - (strip ? 80 : 26)) }}
                  >
                    {formatTime(scrub.time)}
                  </span>
                )}
                <input
                  type="range"
                  aria-label="Seek"
                  aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
                  min={0}
                  max={duration || 0}
                  step={0.1}
                  value={Math.min(time, duration || 0)}
                  onChange={(event) => {
                    const video = videoRef.current;
                    if (video) video.currentTime = Number(event.target.value);
                    setTime(Number(event.target.value));
                  }}
                  className="absolute inset-0 w-full cursor-pointer opacity-0"
                  tabIndex={-1}
                />
              </div>

              <div className="mt-1 flex items-center gap-0.5">
                <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={togglePlay} className={BAR_BUTTON}>
                  {playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
                </button>
                <button type="button" aria-label="Back 10 seconds" onClick={() => seekBy(-10)} className={BAR_BUTTON}>
                  <RotateCcw className="size-[18px]" />
                </button>
                <button type="button" aria-label="Forward 10 seconds" onClick={() => seekBy(10)} className={BAR_BUTTON}>
                  <RotateCw className="size-[18px]" />
                </button>
                <div className="group/volume flex items-center pointer-coarse:hidden">
                  <button
                    type="button"
                    aria-label={settings.muted ? "Unmute" : "Mute"}
                    onClick={() => change({ muted: !settings.muted })}
                    className={BAR_BUTTON}
                  >
                    <VolumeIcon className="size-5" />
                  </button>
                  <input
                    type="range"
                    aria-label="Volume"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.muted ? 0 : settings.volume}
                    onChange={(event) => change({ volume: Number(event.target.value), muted: false })}
                    className="w-0 cursor-pointer accent-white opacity-0 transition-all group-hover/volume:mr-1 group-hover/volume:w-20 group-hover/volume:opacity-100 focus-visible:w-20 focus-visible:opacity-100"
                  />
                </div>
                <span className="ml-1 text-xs whitespace-nowrap text-white/85 tabular-nums">
                  {formatTime(time)} / {formatTime(duration)}
                </span>
                <span className="flex-1" />
                {settings.speed !== 1 && (
                  <button
                    type="button"
                    onClick={() => setPage(page === "speed" ? null : "speed")}
                    className="rounded-md px-1.5 py-1 text-xs font-semibold text-white/90 hover:bg-white/15"
                  >
                    {formatSpeed(settings.speed)}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={choice.kind === "off" ? "Turn on subtitles" : "Turn off subtitles"}
                  aria-pressed={choice.kind !== "off"}
                  onClick={toggleCaptions}
                  className={BAR_BUTTON}
                >
                  {choice.kind === "off" ? <CaptionsOff className="size-5" /> : <Captions className="size-5 text-(--cg-accent)" />}
                </button>
                <button
                  type="button"
                  aria-label="Settings"
                  aria-expanded={page !== null}
                  onClick={() => setPage(page ? null : "main")}
                  className={BAR_BUTTON}
                >
                  <Settings className={`size-5 transition-transform ${page ? "rotate-45" : ""}`} />
                </button>
                <button type="button" aria-label={fullscreen ? "Exit full screen" : "Full screen"} onClick={toggleFullscreen} className={BAR_BUTTON}>
                  {fullscreen ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
                </button>
              </div>
            </div>

            {page && (
              <div
                role="menu"
                className="cg-fade absolute right-2 bottom-full mb-1 w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-xl bg-neutral-900/95 py-1.5 text-sm text-white shadow-2xl ring-1 ring-white/10 backdrop-blur"
                style={{ maxHeight: Math.max(180, box.rootHeight - 110) }}
              >
                {page === "main" && (
                  <>
                    <MenuRow icon={<Captions />} label="Subtitles" value={choiceLabel} onClick={() => setPage("subtitles")} more />
                    <MenuRow icon={<Type />} label="Subtitle style" onClick={() => setPage("style")} more />
                    <MenuRow
                      icon={<AudioLines />}
                      label="Audio"
                      value={audioLabel ?? "Default"}
                      onClick={() => setPage("audio")}
                      more
                    />
                    <MenuRow icon={<Gauge />} label="Speed" value={formatSpeed(settings.speed)} onClick={() => setPage("speed")} more />
                  </>
                )}

                {page === "subtitles" && (
                  <>
                    <MenuHeader title="Subtitles" onBack={() => setPage("main")} />
                    <MenuOption label="Off" checked={choice.kind === "off"} onClick={() => setChoice({ kind: "off" })} />
                    {embeddedTracks.map((track) => (
                      <MenuOption
                        key={`embedded:${track.number}`}
                        label={embeddedLabel(track)}
                        hint={embeddedLoading === null ? "In the video" : `In the video · loading ${embeddedLoading}%`}
                        checked={choice.kind === "embedded" && choice.number === track.number}
                        onClick={() => choose({ kind: "embedded", number: track.number })}
                      />
                    ))}
                    {subtitles.map((source) => (
                      <MenuOption
                        key={source.id}
                        label={sourceLabel(source)}
                        hint={source.matched ? source.fileName : "In this folder"}
                        checked={choice.kind === "cues" && choice.id === source.id}
                        loading={loadingId === source.id}
                        onClick={() => void loadDriveSubtitles(source)}
                      />
                    ))}
                    {tracks.map((track) => (
                      <MenuOption
                        key={`track:${track.index}`}
                        label={track.label}
                        hint="In the video"
                        checked={choice.kind === "track" && choice.index === track.index}
                        onClick={() => choose({ kind: "track", index: track.index })}
                      />
                    ))}
                    {locals.map((local) => (
                      <MenuOption
                        key={local.id}
                        label={local.label}
                        hint="From this device"
                        checked={choice.kind === "cues" && choice.id === local.id}
                        onClick={() => choose({ kind: "cues", id: local.id })}
                      />
                    ))}
                    <MenuRow icon={<Upload />} label="Load from device…" onClick={() => fileInput.current?.click()} />
                    {subtitles.length === 0 && tracks.length === 0 && locals.length === 0 && embeddedTracks.length === 0 && (
                      <p className="px-4 pt-1 pb-2 text-xs text-white/55">
                        Put a subtitle file next to the video with the same name, such as “Movie.en.srt”, and it comes up here.
                        You can also drop one on the video.
                      </p>
                    )}
                    {choice.kind !== "off" && (
                      <div className="mt-1 flex items-center gap-2 border-t border-white/10 px-4 pt-2 pb-1">
                        <span className="flex-1 text-white/80">Timing</span>
                        <button
                          type="button"
                          aria-label="Show subtitles earlier"
                          onClick={() => setDelay((value) => value - DELAY_STEP)}
                          className="grid size-8 place-items-center rounded-full bg-white/10 hover:bg-white/20"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          title="Reset"
                          onClick={() => setDelay(0)}
                          className="w-14 text-center text-xs tabular-nums text-white/85"
                        >
                          {formatDelay(delay)}
                        </button>
                        <button
                          type="button"
                          aria-label="Show subtitles later"
                          onClick={() => setDelay((value) => value + DELAY_STEP)}
                          className="grid size-8 place-items-center rounded-full bg-white/10 hover:bg-white/20"
                        >
                          +
                        </button>
                      </div>
                    )}
                  </>
                )}

                {page === "style" && (
                  <>
                    <MenuHeader title="Subtitle style" onBack={() => setPage("main")} />
                    <Segmented
                      label="Size"
                      options={Object.keys(SIZES) as SubSize[]}
                      value={settings.size}
                      names={{ small: "S", medium: "M", large: "L", huge: "XL" }}
                      onChange={(size) => change({ size })}
                    />
                    <Segmented
                      label="Colour"
                      options={Object.keys(COLORS) as SubColor[]}
                      value={settings.color}
                      names={{ white: "White", yellow: "Yellow", cyan: "Cyan" }}
                      onChange={(color) => change({ color })}
                    />
                    <Segmented
                      label="Background"
                      options={BACKGROUNDS}
                      value={settings.background}
                      names={{ shadow: "Outline", box: "Box" }}
                      onChange={(background) => change({ background })}
                    />
                  </>
                )}

                {page === "audio" && (
                  <>
                    <MenuHeader title="Audio" onBack={() => setPage("main")} />
                    {nativeAudio ? (
                      nativeAudio.map((track, index) => (
                        <MenuOption key={index} label={track.label} checked={track.enabled} onClick={() => chooseAudio(index)} />
                      ))
                    ) : remuxTracks ? (
                      remuxTracks.map((track) => (
                        <MenuOption
                          key={track.index}
                          label={remuxTrackLabel(track)}
                          hint={track.playable ? codecLabel(track) : `${codecLabel(track)} · can’t play in this browser`}
                          checked={currentRemuxAudio === track.index}
                          disabled={!track.playable}
                          onClick={() => chooseRemuxAudio(track.index)}
                        />
                      ))
                    ) : remuxer === undefined ? (
                      <p className="flex items-center gap-2 px-4 pt-1 pb-2 text-xs text-white/60">
                        <LoaderCircle className="size-3.5 animate-spin" /> Looking for audio tracks…
                      </p>
                    ) : (
                      <p className="px-4 pt-1 pb-2 text-xs leading-relaxed text-white/60">
                        {remuxer ? "This video has one audio track." : "No other audio tracks could be found in this video."}
                      </p>
                    )}
                  </>
                )}

                {page === "speed" && (
                  <>
                    <MenuHeader title="Speed" onBack={() => setPage("main")} />
                    {SPEEDS.map((speed) => (
                      <MenuOption key={speed} label={formatSpeed(speed)} checked={settings.speed === speed} onClick={() => change({ speed })} />
                    ))}
                    <div className="mt-1 border-t border-white/10 px-4 pt-2 pb-2">
                      <div className="flex items-center justify-between text-white/80">
                        <span>Custom</span>
                        <span className="text-xs tabular-nums">{Number(settings.speed.toFixed(2))}×</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Custom speed"
                        min={MIN_SPEED}
                        max={MAX_SPEED}
                        step={0.05}
                        value={settings.speed}
                        onChange={(event) => change({ speed: Number(event.target.value) })}
                        className="mt-2 w-full cursor-pointer accent-(--cg-accent)"
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}

      <input
        ref={fileInput}
        type="file"
        accept=".srt,.vtt,.ass,.ssa,text/vtt"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) loadDeviceFile(file);
        }}
      />
    </div>
  );
}

function MenuRow(props: { icon: ReactNode; label: string; value?: string; more?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={props.onClick}
      className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-white/10 [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-white/70"
    >
      {props.icon}
      <span className="flex-1">{props.label}</span>
      {props.value && <span className="max-w-28 truncate text-xs text-white/60">{props.value}</span>}
      {props.more && <ChevronRight className="size-4! text-white/50!" />}
    </button>
  );
}

function MenuHeader({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className="mb-1 flex w-full items-center gap-2 border-b border-white/10 px-3 pt-1 pb-2 text-left font-semibold hover:text-white/80"
    >
      <ChevronLeft className="size-4" />
      {title}
    </button>
  );
}

function MenuOption(props: {
  label: string;
  hint?: string;
  checked: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={props.checked}
      disabled={props.disabled}
      onClick={props.onClick}
      className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-white/10 disabled:opacity-45 disabled:hover:bg-transparent"
    >
      <span className="grid size-4 shrink-0 place-items-center">
        {props.loading ? (
          <LoaderCircle className="size-4 animate-spin text-white/70" />
        ) : (
          props.checked && <Check className="size-4 text-(--cg-accent)" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{props.label}</span>
        {props.hint && <span className="block truncate text-xs text-white/50">{props.hint}</span>}
      </span>
    </button>
  );
}

function Segmented<T extends string>(props: {
  label: string;
  options: readonly T[];
  value: T;
  names: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="px-4 py-2">
      <p className="mb-1.5 text-xs text-white/60">{props.label}</p>
      <div className="flex gap-1 rounded-lg bg-white/10 p-0.5">
        {props.options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={props.value === option}
            onClick={() => props.onChange(option)}
            className={`flex-1 rounded-md py-1 text-xs font-medium ${
              props.value === option ? "bg-white text-black" : "text-white/80 hover:bg-white/10"
            }`}
          >
            {props.names[option]}
          </button>
        ))}
      </div>
    </div>
  );
}
