/**
 * Subtitles for the video player: read from SRT, WebVTT or ASS/SSA text into
 * timed lines, and found in the drive next to a video ("Movie.srt" or
 * "Movie.en.srt" beside "Movie.mp4").
 */
import type { DriveItem } from "./types";

/** One subtitle shown from `start` to `end`, in seconds. */
export interface Cue {
  start: number;
  end: number;
  /** Plain text; lines split with "\n". */
  text: string;
}

export const SUBTITLE_EXTENSIONS = ["srt", "vtt", "ass", "ssa"] as const;

/** Subtitle files larger than this aren't read: real ones are a few hundred KB. */
export const MAX_SUBTITLE_BYTES = 10 * 1024 * 1024;

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function baseName(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function isSubtitleFile(item: Pick<DriveItem, "name">): boolean {
  return (SUBTITLE_EXTENSIONS as readonly string[]).includes(extension(item.name));
}

/** "01:02:03,456", "02:03.456" or ASS's "1:02:03.45", in seconds; NaN when not a time. */
function parseTime(text: string): number {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return NaN;
  const [, hours = "0", minutes, seconds, fraction = "0"] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(`0.${fraction}`);
}

/** Markup removed: HTML-style tags (<i>, <font …>, <c.yellow>) and ASS overrides ({\i1}). */
export function plain(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

const ARROW = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/;

/** SRT and WebVTT: blocks of an optional number or id, a "start --> end" line, then text. */
function parseBlocks(text: string): Cue[] {
  const cues: Cue[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((line) => ARROW.test(line));
    if (at < 0 || at > 1) continue;
    const [, from, to] = ARROW.exec(lines[at])!;
    const start = parseTime(from);
    const end = parseTime(to);
    const words = plain(lines.slice(at + 1).join("\n"));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && words) cues.push({ start, end, text: words });
  }
  return cues;
}

/** ASS/SSA: "Dialogue:" lines under [Events], with columns named by its "Format:" line. */
function parseAss(text: string): Cue[] {
  const cues: Cue[] = [];
  let columns = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
  for (const line of text.split("\n")) {
    const format = /^Format:\s*(.*)$/i.exec(line);
    if (format && /text\s*$/i.test(format[1])) {
      columns = format[1].split(",").map((column) => column.trim().toLowerCase());
      continue;
    }
    const dialogue = /^Dialogue:\s*(.*)$/i.exec(line);
    if (!dialogue) continue;
    // Text is last and may hold commas of its own.
    const fields = dialogue[1].split(",");
    const words = fields.slice(columns.length - 1).join(",");
    const start = parseTime(fields[columns.indexOf("start")] ?? "");
    const end = parseTime(fields[columns.indexOf("end")] ?? "");
    const cleaned = plain(words.replace(/\\[Nn]/g, "\n").replace(/\\h/g, " "));
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && cleaned) cues.push({ start, end, text: cleaned });
  }
  return cues;
}

/**
 * A subtitle file's bytes as text. Most are UTF-8; older ones are often in a
 * Windows code page, read here as Western European when they aren't UTF-8.
 */
export function decodeSubtitles(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Cues from a subtitle file's text, in time order. Empty when it holds none. */
export function parseSubtitles(text: string): Cue[] {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const cues = /^\s*\[Script Info\]/i.test(normalized) || /^Dialogue:/im.test(normalized)
    ? parseAss(normalized)
    : parseBlocks(normalized);
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The text on screen at `time`: every cue covering it, in order, joined by lines. */
export function cueTextAt(cues: readonly Cue[], time: number): string {
  // Cues are sorted by start: skip to the last that has started, then look back.
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (cues[mid].start <= time) low = mid + 1;
    else high = mid;
  }
  const showing: string[] = [];
  // Long cues can overlap many later ones; a short look back covers real files.
  for (let i = low - 1; i >= 0 && i >= low - 50; i--) {
    if (cues[i].end > time) showing.unshift(cues[i].text);
  }
  return showing.join("\n");
}

/**
 * Subtitle files beside a video: in the same folder. Those named after it
 * come first, flagged as matching: "Movie.srt", "Movie.en.srt" and
 * "Movie.English.forced.srt" all go with "Movie.mp4", each with what its name
 * adds ("en"). Any others in the folder follow, which may still be for it
 * ("English.srt" downloaded on its own).
 */
export function subtitlesFor(
  video: DriveItem,
  items: readonly DriveItem[]
): { file: DriveItem; tag: string; matched: boolean }[] {
  const base = baseName(video.name).toLocaleLowerCase();
  const matches: { file: DriveItem; tag: string; matched: boolean }[] = [];
  for (const item of items) {
    if (item.id === video.id || !isSubtitleFile(item) || item.trashed) continue;
    if (item.folderPath !== video.folderPath || Boolean(item.vault) !== Boolean(video.vault)) continue;
    if (Boolean(item.shared) !== Boolean(video.shared) || item.sharedFolder !== video.sharedFolder) continue;
    if (item.shared && item.owner !== video.owner) continue;
    const name = baseName(item.name);
    const lower = name.toLocaleLowerCase();
    const matched = lower === base || lower.startsWith(`${base}.`);
    matches.push({ file: item, tag: matched ? name.slice(base.length + 1) : "", matched });
  }
  return matches.sort(
    (a, b) => Number(b.matched) - Number(a.matched) || a.tag.localeCompare(b.tag) || a.file.name.localeCompare(b.file.name)
  );
}
