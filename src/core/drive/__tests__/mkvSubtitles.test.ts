import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import {
  blockAtCue,
  blockToCue,
  insertCue,
  MkvBlockScanner,
  readMkvHeader,
  readMkvSubtitleCues,
  SUBTITLE_BLOCK_WINDOW,
  type MkvBlock,
  type MkvHeader,
} from "../mkvSubtitles";
import type { Cue } from "../subtitles";

import { indexedFile, sampleFile } from "./mkvFixtures";

const reader = (bytes: Uint8Array) => async (start: number, end: number) => bytes.slice(start, end);

async function scan(header: MkvHeader, bytes: Uint8Array, pieces: { at: number; length: number }[]) {
  const blocks: MkvBlock[] = [];
  const scanner = new MkvBlockScanner(header, (found) => blocks.push(found));
  for (const { at, length } of pieces) scanner.feed(at, bytes.slice(at, at + length));
  return blocks;
}

describe("readMkvHeader", () => {
  it("lists subtitle tracks with their language, name, flags and compression", async () => {
    const { bytes } = sampleFile();
    const header = await readMkvHeader(reader(bytes), bytes.length);
    expect(header?.timestampScale).toBe(0.001);
    expect(header?.tracks.map(({ number, format, language, name, default: isDefault, zlib }) => ({ number, format, language, name, isDefault, zlib }))).toEqual([
      { number: 2, format: "srt", language: "hin", name: null, isDefault: true, zlib: false },
      { number: 3, format: "ass", language: "eng", name: "Signs", isDefault: false, zlib: true },
      { number: 4, format: null, language: "eng", name: null, isDefault: true, zlib: false },
    ]);
  });

  it("returns null for other files", async () => {
    const bytes = new TextEncoder().encode("not a video at all");
    expect(await readMkvHeader(reader(bytes), bytes.length)).toBeNull();
  });
});

describe("MkvBlockScanner", () => {
  const inflate = async (data: Uint8Array) => new Uint8Array(inflateSync(data));

  it("finds subtitle blocks in the bytes as they stream, in any size of piece", async () => {
    const { bytes } = sampleFile();
    const header = (await readMkvHeader(reader(bytes), bytes.length))!;
    for (const size of [1, 7, 333, 4096, bytes.length]) {
      const pieces = [];
      for (let at = 0; at < bytes.length; at += size) pieces.push({ at, length: size });
      const blocks = await scan(header, bytes, pieces);
      const cues = await Promise.all(blocks.map((b) => blockToCue(b, header.tracks.find((t) => t.number === b.track)!, inflate)));
      expect(cues).toEqual([
        { start: 1.5, end: 3.5, text: "Namaste" },
        { start: 5.25, end: 6.25, text: "Exit,\nleft" },
      ]);
    }
  });

  it("picks up again at the next cluster after a jump", async () => {
    const { bytes, cluster2At } = sampleFile();
    const header = (await readMkvHeader(reader(bytes), bytes.length))!;
    // A read from the middle of the first cluster, as after a seek.
    const blocks = await scan(header, bytes, [
      { at: 0, length: 200 },
      { at: cluster2At - 1500, length: 800 },
      { at: cluster2At - 700, length: 5000 },
    ]);
    expect(blocks.map((b) => [b.track, b.start])).toEqual([[3, 5.25]]);
  });
});

describe("insertCue", () => {
  it("keeps cues in order and drops repeats", () => {
    const cues: Cue[] = [];
    insertCue(cues, { start: 5, end: 6, text: "b" });
    insertCue(cues, { start: 1, end: 2, text: "a" });
    expect(insertCue(cues, { start: 5, end: 6, text: "b" })).toBe(false);
    expect(cues.map((c) => c.text)).toEqual(["a", "b"]);
  });
});

describe("the index of subtitles", () => {
  const inflate = async (data: Uint8Array) => new Uint8Array(inflateSync(data));
  it("lists each subtitle's place, and finds its block there", async () => {
    const bytes = indexedFile();
    const header = (await readMkvHeader(reader(bytes), bytes.length))!;
    const cues = await readMkvSubtitleCues(reader(bytes), bytes.length, header);
    expect(cues.map(({ track, time, duration }) => ({ track, time, duration }))).toEqual([{ track: 2, time: 61.5, duration: 2.5 }]);
    const window = bytes.slice(cues[0].base, cues[0].base + SUBTITLE_BLOCK_WINDOW);
    const found = blockAtCue(window, cues[0], header)!;
    expect(await blockToCue(found, header.tracks[0], inflate)).toEqual({ start: 61.5, end: 64, text: "Late line" });
  });

  it("finds nothing without an index", async () => {
    const { bytes } = sampleFile();
    const header = (await readMkvHeader(reader(bytes), bytes.length))!;
    expect(await readMkvSubtitleCues(reader(bytes), bytes.length, header)).toEqual([]);
  });
});
