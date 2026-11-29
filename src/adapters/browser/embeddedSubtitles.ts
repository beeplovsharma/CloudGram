/**
 * Subtitles inside an MKV or WebM video being played, gathered from the
 * bytes the player reads (core/drive/mkvSubtitles). Every read of the file
 * goes through `tap`, which passes its bytes on unchanged; subtitles for a
 * stretch of the film turn up as the player loads it.
 */
import type { Cue } from "@/core/drive/subtitles";
import {
  blockToCue,
  insertCue,
  MkvBlockScanner,
  readMkvHeader,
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
  /** Passes a read of the file through, noting the subtitles in it. */
  tap(start: number, chunks: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array>;
  close(): void;
}

/** Bytes held for scanning while the header is still being read. */
const EARLY_BYTES = 16 * 1024 * 1024;
const SCANNERS = 8;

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

  const onBlock = (block: Parameters<ConstructorParameters<typeof MkvBlockScanner>[1]>[0]) => {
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
    },
    () => {
      tracks = [];
      early = [];
      notify();
    }
  );

  return {
    tracks: () => tracks,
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
      listeners.clear();
      cues.clear();
      early = [];
    },
  };
}
