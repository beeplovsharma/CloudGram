/**
 * Subtitles inside MKV and WebM files, which browsers other than Safari
 * don't show. Text subtitles (SRT, ASS/SSA, WebVTT) are read from the bytes
 * the player fetches anyway, so nothing extra is downloaded: the header for
 * the list of tracks, then each cluster as it streams by.
 *
 * Matroska is EBML: each element is an ID, a size and a body, both written
 * as variable-length integers (the count of leading zero bits gives the
 * length). Subtitles live in blocks inside clusters, next to the picture and
 * sound, each with its time relative to its cluster's.
 */
import { plain, type Cue } from "./subtitles";

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  Language: 0x22b59c,
  LanguageBCP47: 0x22b59d,
  Name: 0x536e,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  DefaultDuration: 0x23e383,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  ContentEncryption: 0x5035,
  Cluster: 0x1f43b675,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  CueDuration: 0xb2,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
} as const;

/** Top-level elements in a segment: one of these ends a cluster of unknown size. */
const LEVEL_1 = new Set<number>([
  ID.SeekHead,
  ID.Info,
  ID.Tracks,
  ID.Cluster,
  0x1c53bb6b, // Cues
  0x1254c367, // Tags
  0x1941a469, // Attachments
  0x1043a770, // Chapters
]);

const TRACK_TYPE_SUBTITLE = 17;
const SUBTITLE_TRACK_LIMIT = 64;
/** Text subtitles without a stored duration stay up this long, in seconds. */
const FALLBACK_DURATION_S = 4;

export type MkvTextFormat = "srt" | "ass" | "vtt";

export interface MkvSubtitleTrack {
  number: number;
  /** Null for picture subtitles (Blu-ray PGS, DVD VobSub), which can't be shown as text. */
  format: MkvTextFormat | null;
  codecId: string;
  /** "eng", "hin", "pt-BR"; null when unstated. */
  language: string | null;
  name: string | null;
  default: boolean;
  forced: boolean;
  /** Bytes stripped from the start of every block, to put back ("header stripping"). */
  stripped: Uint8Array | null;
  /** Blocks are zlib-compressed. */
  zlib: boolean;
  /** DefaultDuration, in seconds, if stored. */
  defaultDuration: number | null;
}

export interface MkvHeader {
  /** Seconds per timestamp unit. */
  timestampScale: number;
  tracks: MkvSubtitleTrack[];
  /** File offset of the segment's body, which positions in the file's index count from. */
  segmentStart: number;
  /** File offset of the index (Cues), if the file says where it is. */
  cuesAt: number | null;
}

/** One subtitle block as stored: still compressed, if its track is. */
export interface MkvBlock {
  track: number;
  start: number;
  end: number;
  data: Uint8Array;
}

/** A variable-length integer at `at`: its value (marker bit removed) and length, or null if cut off. */
function readVint(bytes: Uint8Array, at: number, keepMarker = false): { value: number; length: number; unknown: boolean } | null {
  if (at >= bytes.length) return null;
  const first = bytes[at];
  if (first === 0) return { value: NaN, length: 1, unknown: false };
  const length = Math.clz32(first) - 23;
  if (at + length > bytes.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[at + i];
    if (bytes[at + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

/** An element header at `at`: ID, body size (null when unknown) and header length; null if cut off. */
function readHeader(bytes: Uint8Array, at: number): { id: number; size: number | null; length: number } | null {
  const id = readVint(bytes, at, true);
  if (!id) return null;
  // Not an ID at all: the caller has lost its place.
  if (!Number.isFinite(id.value) || id.length > 4) return { id: NaN, size: 0, length: 1 };
  const size = readVint(bytes, at + id.length);
  if (!size) return null;
  return { id: id.value, size: size.unknown ? null : size.value, length: id.length + size.length };
}

function readUint(bytes: Uint8Array, at: number, size: number): number {
  let value = 0;
  for (let i = 0; i < size; i++) value = value * 256 + bytes[at + i];
  return value;
}

function readString(bytes: Uint8Array, at: number, size: number): string {
  return new TextDecoder().decode(bytes.subarray(at, at + size)).replace(/\0+$/, "");
}

/** Each child element in `bytes` from `start` to `end`. */
function* children(bytes: Uint8Array, start: number, end: number): Generator<{ id: number; at: number; size: number }> {
  let at = start;
  while (at < end) {
    const header = readHeader(bytes, at);
    if (!header || header.size === null || !Number.isFinite(header.id)) return;
    yield { id: header.id, at: at + header.length, size: header.size };
    at += header.length + header.size;
  }
}

function formatOf(codecId: string): MkvTextFormat | null {
  if (codecId === "S_TEXT/UTF8" || codecId === "S_TEXT/ASCII") return "srt";
  if (/^S_(TEXT\/)?(ASS|SSA)$/.test(codecId)) return "ass";
  if (codecId === "S_TEXT/WEBVTT" || codecId.startsWith("D_WEBVTT")) return "vtt";
  return null;
}

function parseTrack(bytes: Uint8Array, start: number, end: number): MkvSubtitleTrack | null {
  let number = 0;
  let type = 0;
  let codecId = "";
  let language: string | null = "eng";
  let bcp47: string | null = null;
  let name: string | null = null;
  let isDefault = true;
  let forced = false;
  let defaultDuration: number | null = null;
  let stripped: Uint8Array | null = null;
  let zlib = false;
  let encrypted = false;
  for (const child of children(bytes, start, end)) {
    switch (child.id) {
      case ID.TrackNumber:
        number = readUint(bytes, child.at, child.size);
        break;
      case ID.TrackType:
        type = readUint(bytes, child.at, child.size);
        break;
      case ID.CodecID:
        codecId = readString(bytes, child.at, child.size);
        break;
      case ID.Language:
        language = readString(bytes, child.at, child.size);
        break;
      case ID.LanguageBCP47:
        bcp47 = readString(bytes, child.at, child.size);
        break;
      case ID.Name:
        name = readString(bytes, child.at, child.size) || null;
        break;
      case ID.FlagDefault:
        isDefault = readUint(bytes, child.at, child.size) === 1;
        break;
      case ID.FlagForced:
        forced = readUint(bytes, child.at, child.size) === 1;
        break;
      case ID.DefaultDuration:
        defaultDuration = readUint(bytes, child.at, child.size) / 1e9;
        break;
      case ID.ContentEncodings:
        for (const encoding of children(bytes, child.at, child.at + child.size)) {
          if (encoding.id !== ID.ContentEncoding) continue;
          for (const part of children(bytes, encoding.at, encoding.at + encoding.size)) {
            if (part.id === ID.ContentEncryption) encrypted = true;
            if (part.id !== ID.ContentCompression) continue;
            let algo = 0;
            let settings: Uint8Array | null = null;
            for (const field of children(bytes, part.at, part.at + part.size)) {
              if (field.id === ID.ContentCompAlgo) algo = readUint(bytes, field.at, field.size);
              if (field.id === ID.ContentCompSettings) settings = bytes.slice(field.at, field.at + field.size);
            }
            if (algo === 0) zlib = true;
            else if (algo === 3) stripped = settings;
            else encrypted = true; // bzlib and lzo1x: not worth reading
          }
        }
        break;
    }
  }
  if (type !== TRACK_TYPE_SUBTITLE || !number) return null;
  return {
    number,
    format: encrypted ? null : formatOf(codecId),
    codecId,
    language: bcp47 || (language && language !== "und" ? language : null),
    name,
    default: isDefault,
    forced,
    stripped,
    zlib,
    defaultDuration,
  };
}

/** Reads bytes of the file, for the header. */
export type RangeReader = (start: number, end: number) => Promise<Uint8Array>;

/**
 * The subtitle tracks listed in an MKV or WebM file's header, or null when
 * it isn't one. Reads the start of the file, and the track list where the
 * index says it is if it comes later.
 */
export async function readMkvHeader(read: RangeReader, size: number): Promise<MkvHeader | null> {
  const head = await read(0, Math.min(size, 512 * 1024));
  const ebml = readHeader(head, 0);
  if (!ebml || ebml.id !== ID.EBML || ebml.size === null) return null;
  const segment = readHeader(head, ebml.length + ebml.size);
  if (!segment || segment.id !== ID.Segment) return null;
  const segmentStart = ebml.length + ebml.size + segment.length;

  let timestampScale = 1e6;
  let tracks: MkvSubtitleTrack[] | null = null;
  let tracksAt: number | null = null;
  let infoAt: number | null = null;
  let cuesAt: number | null = null;

  const readTracks = (bytes: Uint8Array, start: number, end: number) => {
    const found: MkvSubtitleTrack[] = [];
    for (const entry of children(bytes, start, end)) {
      if (entry.id !== ID.TrackEntry) continue;
      const track = parseTrack(bytes, entry.at, entry.at + entry.size);
      if (track && found.length < SUBTITLE_TRACK_LIMIT) found.push(track);
    }
    return found;
  };
  const readInfo = (bytes: Uint8Array, start: number, end: number) => {
    for (const field of children(bytes, start, end)) {
      if (field.id === ID.TimestampScale) timestampScale = readUint(bytes, field.at, field.size);
    }
  };

  let at = segmentStart;
  while (at < head.length) {
    const header = readHeader(head, at);
    if (!header || header.size === null || header.id === ID.Cluster) break;
    if (header.id === ID.Cues) cuesAt ??= at;
    const body = at + header.length;
    const end = body + header.size;
    if (end > head.length) {
      // Too big to have read whole: read it on its own below.
      if (header.id === ID.Tracks) tracksAt = at;
      if (header.id === ID.Info) infoAt = at;
      break;
    }
    if (header.id === ID.Info) readInfo(head, body, end);
    if (header.id === ID.Tracks) tracks = readTracks(head, body, end);
    if (header.id === ID.SeekHead) {
      for (const seek of children(head, body, end)) {
        if (seek.id !== ID.Seek) continue;
        let target = 0;
        let position = -1;
        for (const field of children(head, seek.at, seek.at + seek.size)) {
          if (field.id === ID.SeekID) target = readUint(head, field.at, field.size);
          if (field.id === ID.SeekPosition) position = readUint(head, field.at, field.size);
        }
        if (position < 0) continue;
        if (target === ID.Tracks) tracksAt ??= segmentStart + position;
        if (target === ID.Info) infoAt ??= segmentStart + position;
        if (target === ID.Cues) cuesAt ??= segmentStart + position;
      }
    }
    at = end;
  }

  /** An element elsewhere in the file, read on its own. */
  const readElement = async (position: number, parse: (bytes: Uint8Array, start: number, end: number) => void) => {
    if (position >= size) return;
    const top = await read(position, Math.min(size, position + 16));
    const header = readHeader(top, 0);
    if (!header || header.size === null || header.size > 16 * 1024 * 1024) return;
    const bytes = await read(position, Math.min(size, position + header.length + header.size));
    parse(bytes, header.length, bytes.length);
  };
  if (infoAt !== null && timestampScale === 1e6) await readElement(infoAt, readInfo);
  if (!tracks && tracksAt !== null) await readElement(tracksAt, (bytes, start, end) => (tracks = readTracks(bytes, start, end)));

  return { timestampScale: timestampScale / 1e9, tracks: tracks ?? [], segmentStart, cuesAt };
}

/**
 * Finds subtitle blocks in the bytes of a Matroska file as they are read, in
 * whatever pieces: consecutive pieces carry on where the last stopped; a
 * piece from elsewhere (after a seek) starts afresh at the next cluster.
 */
export class MkvBlockScanner {
  private buffer = new Uint8Array(0);
  /** File offset of buffer[0], or of the next byte to come while the buffer is empty. */
  private offset = 0;
  /** Bytes still to pass over before the next element. */
  private skip = 0;
  private synced = false;
  private clusterTime: number | null = null;
  private clusterEnd: number | null = null;
  /** The block group being read: its end, and its subtitle block and duration once found. */
  private group: { end: number; block: MkvBlock | null; duration: number | null } | null = null;
  private readonly wanted: Map<number, MkvSubtitleTrack>;

  constructor(
    private readonly header: MkvHeader,
    private readonly onBlock: (block: MkvBlock) => void
  ) {
    this.wanted = new Map(header.tracks.filter((track) => track.format).map((track) => [track.number, track]));
  }

  /** The file offset the next piece should start at to carry on. */
  get position(): number {
    return this.offset + this.buffer.length;
  }

  feed(position: number, bytes: Uint8Array): void {
    if (this.wanted.size === 0 || bytes.length === 0) return;
    // Not where the last piece ended: another read, after a seek.
    if (position !== this.offset + this.buffer.length) this.reset(position);
    let chunk = bytes;
    if (this.skip > 0) {
      const passed = Math.min(this.skip, chunk.length);
      this.skip -= passed;
      this.offset += passed;
      chunk = chunk.subarray(passed);
    }
    if (chunk.length === 0) return;
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer);
    joined.set(chunk, this.buffer.length);
    this.buffer = joined;
    this.parse();
  }

  private reset(position: number) {
    this.buffer = new Uint8Array(0);
    this.offset = position;
    this.skip = 0;
    this.synced = false;
    this.clusterTime = null;
    this.clusterEnd = null;
    this.group = null;
  }

  /** Drops the first `count` bytes of the buffer. */
  private consume(count: number) {
    const dropped = Math.min(count, this.buffer.length);
    this.buffer = this.buffer.subarray(dropped);
    this.offset += dropped;
    this.skip += count - dropped;
  }

  /** Looks for the start of a cluster: its ID, a size, then its timestamp. */
  private sync(): boolean {
    const bytes = this.buffer;
    for (let i = 0; i + 4 <= bytes.length; i++) {
      if (bytes[i] !== 0x1f || bytes[i + 1] !== 0x43 || bytes[i + 2] !== 0xb6 || bytes[i + 3] !== 0x75) continue;
      const header = readHeader(bytes, i);
      if (!header) {
        this.consume(i);
        return false; // Need more bytes to check it.
      }
      const first = readHeader(bytes, i + header.length);
      if (!first) {
        this.consume(i);
        return false;
      }
      if (first.id !== ID.Timestamp) continue;
      this.consume(i);
      this.synced = true;
      return true;
    }
    // Keep a possible partial ID at the end.
    this.consume(Math.max(0, bytes.length - 3));
    return false;
  }

  private parse() {
    for (;;) {
      if (!this.synced && !this.sync()) return;
      if (this.skip > 0) return;
      const position = this.offset;
      if (this.group && position >= this.group.end) this.finishGroup();
      if (this.clusterEnd !== null && position >= this.clusterEnd) {
        this.clusterEnd = null;
        this.clusterTime = null;
      }
      const header = readHeader(this.buffer, 0);
      if (!header) return;
      if (!Number.isFinite(header.id)) {
        this.synced = false;
        this.consume(1);
        continue;
      }
      const body = position + header.length;

      if (header.id === ID.Cluster) {
        this.finishGroup();
        this.clusterTime = null;
        this.clusterEnd = header.size === null ? null : body + header.size;
        this.consume(header.length);
        continue;
      }
      if (header.id === ID.BlockGroup && header.size !== null) {
        this.finishGroup();
        this.group = { end: body + header.size, block: null, duration: null };
        this.consume(header.length);
        continue;
      }
      if (header.size === null) {
        // Only clusters may have an unknown size; anything else means we lost our place.
        this.synced = false;
        this.consume(header.length);
        continue;
      }
      if (LEVEL_1.has(header.id) && header.id !== ID.Cluster) {
        this.finishGroup();
        this.clusterEnd = null;
        this.clusterTime = null;
        this.consume(header.length + header.size);
        continue;
      }

      const needsBody =
        header.id === ID.Timestamp ||
        header.id === ID.BlockDuration ||
        ((header.id === ID.SimpleBlock || header.id === ID.Block) && this.isWanted(header.length));
      if (!needsBody) {
        this.consume(header.length + header.size);
        continue;
      }
      if (this.buffer.length < header.length + header.size) return; // Wait for the rest.
      const data = this.buffer.subarray(header.length, header.length + header.size);
      if (header.id === ID.Timestamp) this.clusterTime = readUint(data, 0, data.length);
      else if (header.id === ID.BlockDuration) {
        if (this.group) this.group.duration = readUint(data, 0, data.length);
      } else {
        const block = this.readBlock(data);
        if (block && header.id === ID.SimpleBlock) this.emit(block, null);
        else if (block && this.group) this.group.block = block;
      }
      this.consume(header.length + header.size);
    }
  }

  /** Whether the block whose body starts `at` bytes in belongs to a subtitle track; peeks its track number. */
  private isWanted(at: number): boolean {
    const track = readVint(this.buffer, at);
    // Not enough bytes yet to tell: keep it, to look again with more.
    if (!track) return true;
    return this.wanted.has(track.value);
  }

  private readBlock(data: Uint8Array): MkvBlock | null {
    const track = readVint(data, 0);
    if (!track || !this.wanted.has(track.value) || this.clusterTime === null) return null;
    const at = track.length;
    if (data.length < at + 3) return null;
    const relative = (data[at] << 24) >> 16 | data[at + 1];
    const flags = data[at + 2];
    if (flags & 0x06) return null; // Laced: never used for text subtitles.
    const start = (this.clusterTime + relative) * this.header.timestampScale;
    return { track: track.value, start, end: start, data: data.slice(at + 3) };
  }

  private finishGroup() {
    const group = this.group;
    this.group = null;
    if (group?.block) this.emit(group.block, group.duration);
  }

  private emit(block: MkvBlock, duration: number | null) {
    const track = this.wanted.get(block.track);
    const seconds =
      duration !== null ? duration * this.header.timestampScale : (track?.defaultDuration ?? FALLBACK_DURATION_S);
    this.onBlock({ ...block, end: block.start + seconds });
  }
}

/** A block's text, as a cue; null when empty. `inflate` undoes zlib compression. */
export async function blockToCue(
  block: MkvBlock,
  track: MkvSubtitleTrack,
  inflate: (data: Uint8Array) => Promise<Uint8Array>
): Promise<Cue | null> {
  let data = block.data;
  if (track.zlib) data = await inflate(data);
  if (track.stripped) {
    const joined = new Uint8Array(track.stripped.length + data.length);
    joined.set(track.stripped);
    joined.set(data, track.stripped.length);
    data = joined;
  }
  let text = new TextDecoder().decode(data);
  // ASS blocks: ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text.
  if (track.format === "ass") text = text.split(",").slice(8).join(",").replace(/\\[Nn]/g, "\n").replace(/\\h/g, " ");
  const cleaned = plain(text.replace(/\r\n?/g, "\n"));
  return cleaned ? { start: block.start, end: block.end, text: cleaned } : null;
}

/** Adds a cue to cues sorted by start, once: the same block read twice is kept once. */
export function insertCue(cues: Cue[], cue: Cue): boolean {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cues[mid].start < cue.start) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < cues.length && cues[i].start === cue.start; i++) {
    if (cues[i].text === cue.text) return false;
  }
  cues.splice(low, 0, cue);
  return true;
}

/**
 * Where one subtitle is in the file, from its index. Muxers such as
 * mkvmerge index every subtitle block, so all of a film's subtitles can be
 * fetched as soon as it opens, a few KB each, without reading the film.
 */
export interface MkvSubtitleCue {
  track: number;
  /** Seconds. */
  time: number;
  /** File offset of the cluster holding it, plus its position inside the cluster's body. */
  base: number;
  /** Seconds, if the index says. */
  duration: number | null;
}

/** The index won't be read past this size. */
const MAX_CUES_BYTES = 32 * 1024 * 1024;
/** A cluster's header is an ID (4 bytes) and a size (1 to 8 bytes). */
const CLUSTER_HEADER_MIN = 5;
const CLUSTER_HEADER_MAX = 12;
/** Bytes fetched for one subtitle: they are rarely over a few hundred. */
export const SUBTITLE_BLOCK_WINDOW = CLUSTER_HEADER_MAX + 4096;

/**
 * The subtitles the file's index lists, for its text subtitle tracks, in
 * time order. Empty when it has no index, or the index doesn't give positions
 * inside clusters (older muxers): then subtitles come only as the film streams.
 */
export async function readMkvSubtitleCues(read: RangeReader, size: number, header: MkvHeader): Promise<MkvSubtitleCue[]> {
  const wanted = new Set(header.tracks.filter((track) => track.format).map((track) => track.number));
  if (wanted.size === 0 || header.cuesAt === null || header.cuesAt >= size) return [];
  const top = await read(header.cuesAt, Math.min(size, header.cuesAt + 16));
  const element = readHeader(top, 0);
  if (!element || element.id !== ID.Cues || element.size === null || element.size > MAX_CUES_BYTES) return [];
  const bytes = await read(header.cuesAt, Math.min(size, header.cuesAt + element.length + element.size));

  const found: MkvSubtitleCue[] = [];
  for (const point of children(bytes, element.length, bytes.length)) {
    if (point.id !== ID.CuePoint) continue;
    let time = -1;
    const positions: { track: number; cluster: number; relative: number | null; duration: number | null }[] = [];
    for (const field of children(bytes, point.at, point.at + point.size)) {
      if (field.id === ID.CueTime) time = readUint(bytes, field.at, field.size);
      if (field.id !== ID.CueTrackPositions) continue;
      const position = { track: 0, cluster: -1, relative: null as number | null, duration: null as number | null };
      for (const part of children(bytes, field.at, field.at + field.size)) {
        if (part.id === ID.CueTrack) position.track = readUint(bytes, part.at, part.size);
        if (part.id === ID.CueClusterPosition) position.cluster = readUint(bytes, part.at, part.size);
        if (part.id === ID.CueRelativePosition) position.relative = readUint(bytes, part.at, part.size);
        if (part.id === ID.CueDuration) position.duration = readUint(bytes, part.at, part.size);
      }
      positions.push(position);
    }
    if (time < 0) continue;
    for (const position of positions) {
      if (!wanted.has(position.track) || position.cluster < 0 || position.relative === null) continue;
      found.push({
        track: position.track,
        time: time * header.timestampScale,
        base: header.segmentStart + position.cluster + position.relative,
        duration: position.duration === null ? null : position.duration * header.timestampScale,
      });
    }
  }
  return found.sort((a, b) => a.time - b.time);
}

/**
 * The subtitle block for an index entry, in bytes read from `cue.base`
 * (SUBTITLE_BLOCK_WINDOW of them). The cluster header's length isn't in the
 * index, so each possible length is tried until a block of the right track
 * is found there. Null if none is.
 */
export function blockAtCue(bytes: Uint8Array, cue: MkvSubtitleCue, header: MkvHeader): MkvBlock | null {
  const track = header.tracks.find((candidate) => candidate.number === cue.track);
  if (!track) return null;
  const fallback = track.defaultDuration ?? FALLBACK_DURATION_S;
  const payload = (data: Uint8Array): Uint8Array | null => {
    const number = readVint(data, 0);
    if (!number || number.value !== cue.track || data.length < number.length + 3) return null;
    if (data[number.length + 2] & 0x06) return null;
    return data.slice(number.length + 3);
  };
  for (let skip = CLUSTER_HEADER_MIN; skip <= CLUSTER_HEADER_MAX; skip++) {
    const element = readHeader(bytes, skip);
    if (!element || element.size === null || skip + element.length + element.size > bytes.length) continue;
    const body = skip + element.length;
    if (element.id === ID.SimpleBlock) {
      const data = payload(bytes.subarray(body, body + element.size));
      if (data) return { track: cue.track, start: cue.time, end: cue.time + (cue.duration ?? fallback), data };
    }
    if (element.id === ID.BlockGroup) {
      let data: Uint8Array | null = null;
      let duration: number | null = null;
      for (const child of children(bytes, body, body + element.size)) {
        if (child.id === ID.Block) data = payload(bytes.subarray(child.at, child.at + child.size));
        if (child.id === ID.BlockDuration) duration = readUint(bytes, child.at, child.size) * header.timestampScale;
      }
      if (data) return { track: cue.track, start: cue.time, end: cue.time + (duration ?? cue.duration ?? fallback), data };
    }
  }
  return null;
}
