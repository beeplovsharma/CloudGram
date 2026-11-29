import { describe, expect, it } from "vitest";
import { deflateSync } from "node:zlib";
import { inflateSync } from "node:zlib";
import { blockToCue, insertCue, MkvBlockScanner, readMkvHeader, type MkvBlock, type MkvHeader } from "../mkvSubtitles";
import type { Cue } from "../subtitles";

// A tiny Matroska writer for the tests.
const idBytes = (id: number) => {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return out;
};
const sizeBytes = (size: number | null) => {
  if (size === null) return [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  // Always 8 bytes: simple and valid.
  const out = [0x01];
  for (let i = 6; i >= 0; i--) out.push(Math.floor(size / 2 ** (8 * i)) & 0xff);
  return out;
};
const el = (id: number, ...body: (number[] | Uint8Array)[]): number[] => {
  const flat = body.flatMap((part) => [...part]);
  return [...idBytes(id), ...sizeBytes(flat.length), ...flat];
};
const uint = (id: number, value: number) => {
  const bytes: number[] = [];
  for (let v = value; v > 0 || bytes.length === 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return el(id, bytes);
};
const str = (id: number, value: string) => el(id, new TextEncoder().encode(value));
const block = (track: number, relative: number, payload: Uint8Array | number[]) => [
  0x80 | track,
  (relative >> 8) & 0xff,
  relative & 0xff,
  0x80,
  ...payload,
];

const text = (value: string) => [...new TextEncoder().encode(value)];

function sampleFile() {
  const header = el(0x1a45dfa3, str(0x4282, "matroska"));
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000));
  const tracks = el(
    0x1654ae6b,
    el(0xae, uint(0xd7, 1), uint(0x83, 1), str(0x86, "V_MPEG4/ISO/AVC")),
    el(0xae, uint(0xd7, 2), uint(0x83, 17), str(0x86, "S_TEXT/UTF8"), str(0x22b59c, "hin"), uint(0x88, 1)),
    el(
      0xae,
      uint(0xd7, 3),
      uint(0x83, 17),
      str(0x86, "S_TEXT/ASS"),
      str(0x536e, "Signs"),
      uint(0x88, 0),
      el(0x6d80, el(0x6240, el(0x5034, uint(0x4254, 0)))) // zlib
    ),
    el(0xae, uint(0xd7, 4), uint(0x83, 17), str(0x86, "S_HDMV/PGS"))
  );
  const video = new Array(3000).fill(7);
  const cluster1 = el(
    0x1f43b675,
    uint(0xe7, 1000),
    el(0xa3, block(1, 0, video)),
    el(0xa0, el(0xa1, block(2, 500, text("<i>Namaste</i>"))), uint(0x9b, 2000)),
    el(0xa3, block(1, 40, video))
  );
  const cluster2 = el(
    0x1f43b675,
    uint(0xe7, 5000),
    el(0xa3, block(1, 0, video)),
    el(0xa0, el(0xa1, block(3, 250, deflateSync(Buffer.from("0,0,Default,,0,0,0,,Exit,\\Nleft")))), uint(0x9b, 1000)),
    el(0xa3, block(4, 300, [1, 2, 3]))
  );
  const segment = [...idBytes(0x18538067), ...sizeBytes(null), ...info, ...tracks, ...cluster1, ...cluster2];
  const bytes = new Uint8Array([...header, ...segment]);
  const cluster2At = bytes.length - cluster2.length;
  return { bytes, cluster2At };
}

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
