/**
 * Subtitles inside an MKV or WebM video being played (core/drive/mkvSubtitles).
 *
 * As soon as the video opens, its header lists the subtitle tracks and its
 * index says where every subtitle is; each is fetched on its own, a few KB at
 * a time, starting from where the viewer is watching, so the whole track is
 * there within moments without reading the film. Files without such an index
 * still get their subtitles from the bytes the player reads: every read goes
 * through `tap`, which passes the bytes on unchanged.
 */
import type { Cue } from "@/core/drive/subtitles";
import {
  blockAtCue,
  blockToCue,
  insertCue,
  MkvBlockScanner,
  readMkvHeader,
  readMkvSubtitleCues,
  SUBTITLE_BLOCK_WINDOW,
  type MkvBlock,
  type MkvSubtitleCue,
  type MkvHeader,
  type MkvSubtitleTrack,
  type RangeReader,
} from "@/core/drive/mkvSubtitles";

export type EmbeddedTrack = Pick<MkvSubtitleTrack, "number" | "format" | "language" | "name" | "default" | "forced">;

export interface EmbeddedSubtitles {
  /** The video's subtitle tracks; null until its header has been read. */
  tracks(): EmbeddedTrack[] | null;
  /** A track's subtitles found so far, in order. */
  cues(track: number): readonly Cue[];
  /** Called when the tracks are known and as subtitles are found. */
  subscribe(listener: () => void): () => void;
  /** How many of the indexed subtitles have been fetched; null when there's no index to fetch from. */
  progress(): { done: number; total: number } | null;
  /** Fetches the subtitles from this time on first, such as after a seek. */
  focus(time: number): void;
  /** Passes a read of the file through, noting the subtitles in it. */
  tap(start: number, chunks: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array>;
  close(): void;
}

/** Bytes held for scanning while the header is still being read. */
const EARLY_BYTES = 16 * 1024 * 1024;
const SCANNERS = 8;
/** Index entries this close together in the file are fetched in one read. */
const MERGE_GAP = 32 * 1024;
const MERGE_SPAN = 256 * 1024;
/** Reads of the index's subtitles at once. */
const FETCHERS = 4;
/** Subtitles fetched first: from a little before where the viewer is. */
const FOCUS_LEAD_S = 10;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function isMatroska(name: string, type: string): boolean {
  return /\.(mkv|mk3d|webm)(\.\d{3})?$/i.test(name) || /matroska|webm/i.test(type);
}

export function createEmbeddedSubtitles(size: number, read: RangeReader): EmbeddedSubtitles {
  let header: MkvHeader | null = null;
  let tracks: EmbeddedTrack[] | null = null;
  let closed = false;
  const cues = new Map<number, Cue[]>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  /** Bytes from reads made before the header was known, to scan once it is. */
  let early: { start: number; chunks: Uint8Array[] }[] = [];
  let earlyBytes = 0;

  /** Scanners by where they've read up to: a read carrying on from another continues its scan. */
  const idle: MkvBlockScanner[] = [];

  let progress: { done: number; total: number } | null = null;
  let focus = 0;
  /** Index entries still to fetch, in reads of nearby ones, in time order. */
  let pending: { start: number; end: number; time: number; cues: MkvSubtitleCue[] }[] = [];

  const onBlock = (block: MkvBlock) => {
    const track = header?.tracks.find((candidate) => candidate.number === block.track);
    if (!track) return;
    void blockToCue(block, track, inflate).then(
      (cue) => {
        if (closed || !cue) return;
        let list = cues.get(block.track);
        if (!list) cues.set(block.track, (list = []));
        if (insertCue(list, cue)) notify();
      },
      () => {}
    );
  };

  const scannerAt = (start: number) => {
    const index = idle.findIndex((scanner) => scanner.position === start);
    if (index >= 0) return idle.splice(index, 1)[0];
    return new MkvBlockScanner(header!, onBlock);
  };
  const putBack = (scanner: MkvBlockScanner) => {
    idle.push(scanner);
    if (idle.length > SCANNERS) idle.shift();
  };

  void readMkvHeader(read, size).then(
    (found) => {
      if (closed) return;
      header = found;
      tracks = found?.tracks.map(({ number, format, language, name, default: isDefault, forced }) => ({
        number,
        format,
        language,
        name,
        default: isDefault,
        forced,
      })) ?? [];
      if (found && tracks.some((track) => track.format)) {
        for (const read of early) {
          const scanner = scannerAt(read.start);
          let at = read.start;
          for (const chunk of read.chunks) {
            scanner.feed(at, chunk);
            at += chunk.length;
          }
          putBack(scanner);
        }
      }
      early = [];
      earlyBytes = 0;
      notify();
      if (found && tracks.some((track) => track.format)) void fetchIndexed(found);
    },
    () => {
      tracks = [];
      early = [];
      notify();
    }
  );

  /** Every subtitle the index lists, fetched by a few readers, those nearest the viewer first. */
  async function fetchIndexed(found: MkvHeader) {
    const listed = await readMkvSubtitleCues(read, size, found).catch(() => []);
    if (closed || listed.length === 0) return;
    const byPosition = [...listed].sort((a, b) => a.base - b.base);
    for (const cue of byPosition) {
      const last = pending.at(-1);
      const end = Math.min(size, cue.base + SUBTITLE_BLOCK_WINDOW);
      if (last && cue.base - last.end <= MERGE_GAP && end - last.start <= MERGE_SPAN) {
        last.end = Math.max(last.end, end);
        last.time = Math.min(last.time, cue.time);
        last.cues.push(cue);
      } else {
        pending.push({ start: cue.base, end, time: cue.time, cues: [cue] });
      }
    }
    pending.sort((a, b) => a.time - b.time);
    progress = { done: 0, total: listed.length };
    notify();

    const next = () => {
      if (pending.length === 0) return null;
      const ahead = pending.findIndex((group) => group.time >= focus - FOCUS_LEAD_S);
      return pending.splice(ahead >= 0 ? ahead : 0, 1)[0];
    };
    const worker = async () => {
      for (let group = next(); group && !closed; group = next()) {
        try {
          const bytes = await read(group.start, group.end);
          for (const cue of group.cues) {
            const from = cue.base - group.start;
            const block = blockAtCue(bytes.subarray(from, from + SUBTITLE_BLOCK_WINDOW), cue, found);
            if (block) onBlock(block);
          }
        } catch {
          // Left to the bytes the player reads.
        }
        if (progress) progress = { ...progress, done: progress.done + group.cues.length };
        notify();
      }
    };
    await Promise.all(Array.from({ length: FETCHERS }, worker));
  }

  return {
    tracks: () => tracks,
    progress: () => progress,
    focus(time) {
      focus = time;
    },
    cues: (track) => cues.get(track) ?? [],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    tap(start, chunks) {
      return {
        async *[Symbol.asyncIterator]() {
          let scanner: MkvBlockScanner | null = null;
          let held: { start: number; chunks: Uint8Array[] } | null = null;
          let at = start;
          try {
            for await (const chunk of chunks) {
              if (!closed && header && tracks?.some((track) => track.format)) {
                scanner ??= scannerAt(at);
                scanner.feed(at, chunk);
              } else if (!closed && tracks === null && earlyBytes < EARLY_BYTES) {
                if (!held) early.push((held = { start, chunks: [] }));
                held.chunks.push(chunk);
                earlyBytes += chunk.length;
              }
              at += chunk.length;
              yield chunk;
            }
          } finally {
            if (scanner) putBack(scanner);
          }
        },
      };
    },
    close() {
      closed = true;
      pending = [];
      listeners.clear();
      cues.clear();
      early = [];
    },
  };
}
