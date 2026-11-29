/** A tiny Matroska writer for the tests. */
import { deflateSync } from "node:zlib";

export const idBytes = (id: number) => {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return out;
};
export const sizeBytes = (size: number | null) => {
  if (size === null) return [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
  // Always 8 bytes: simple and valid.
  const out = [0x01];
  for (let i = 6; i >= 0; i--) out.push(Math.floor(size / 2 ** (8 * i)) & 0xff);
  return out;
};
export const el = (id: number, ...body: (number[] | Uint8Array)[]): number[] => {
  const flat = body.flatMap((part) => [...part]);
  return [...idBytes(id), ...sizeBytes(flat.length), ...flat];
};
export const uint = (id: number, value: number) => {
  const bytes: number[] = [];
  for (let v = value; v > 0 || bytes.length === 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return el(id, bytes);
};
export const str = (id: number, value: string) => el(id, new TextEncoder().encode(value));
export const block = (track: number, relative: number, payload: Uint8Array | number[]) => [
  0x80 | track,
  (relative >> 8) & 0xff,
  relative & 0xff,
  0x80,
  ...payload,
];

export const text = (value: string) => [...new TextEncoder().encode(value)];

export function sampleFile() {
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

const fixed = (id: number, value: number) => {
  const bytes: number[] = [];
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(value / 2 ** (8 * i)) & 0xff);
  return el(id, bytes);
};

/** A file with its index at the end, found through the seek head, as mkvmerge writes them. */
export function indexedFile() {
  const header = el(0x1a45dfa3, str(0x4282, "matroska"));
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000));
  const tracks = el(
    0x1654ae6b,
    el(0xae, uint(0xd7, 1), uint(0x83, 1), str(0x86, "V_MPEG4/ISO/AVC")),
    el(0xae, uint(0xd7, 2), uint(0x83, 17), str(0x86, "S_TEXT/UTF8"), str(0x22b59c, "eng"))
  );
  const video = new Array(5000).fill(7);
  const before = [...uint(0xe7, 60_000), ...el(0xa3, block(1, 0, video))];
  const group = el(0xa0, el(0xa1, block(2, 1500, text("Late line"))), uint(0x9b, 2500));
  const cluster = el(0x1f43b675, before, group, el(0xa3, block(1, 40, video)));
  const seekHeadSize = el(0x114d9b74, el(0x4dbb, uint(0x53ab, 0x1c53bb6b), fixed(0x53ac, 0))).length;
  const clusterAt = seekHeadSize + info.length + tracks.length;
  const cuesAt = clusterAt + cluster.length;
  const seekHead = el(0x114d9b74, el(0x4dbb, el(0x53ab, [0x1c, 0x53, 0xbb, 0x6b]), fixed(0x53ac, cuesAt)));
  const cues = el(
    0x1c53bb6b,
    el(0xbb, uint(0xb3, 60_000), el(0xb7, uint(0xf7, 1), uint(0xf1, clusterAt))),
    el(0xbb, uint(0xb3, 61_500), el(0xb7, uint(0xf7, 2), uint(0xf1, clusterAt), uint(0xf0, before.length), uint(0xb2, 2500)))
  );
  const body = [...seekHead, ...info, ...tracks, ...cluster, ...cues];
  return new Uint8Array([...header, ...idBytes(0x18538067), ...sizeBytes(body.length), ...body]);
}

