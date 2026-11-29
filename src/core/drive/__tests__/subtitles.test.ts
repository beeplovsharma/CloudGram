import { describe, expect, it } from "vitest";
import { cueTextAt, decodeSubtitles, isSubtitleFile, parseSubtitles, subtitlesFor } from "../subtitles";
import type { DriveItem } from "../types";

describe("parseSubtitles", () => {
  it("reads SRT, with markup removed", () => {
    const srt = "﻿1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i>\r\nthere\r\n\r\n2\r\n00:01:00,250 --> 00:01:03,000\r\n{\\an8}Second\r\n";
    expect(parseSubtitles(srt)).toEqual([
      { start: 1, end: 2.5, text: "Hello\nthere" },
      { start: 60.25, end: 63, text: "Second" },
    ]);
  });

  it("reads WebVTT, skipping the header, notes and cue settings", () => {
    const vtt = "WEBVTT\n\nNOTE made by hand\n\nintro\n00:05.000 --> 00:07.000 align:start\n<c.yellow>Hi</c> &amp; bye\n\n01:00:00.000 --> 01:00:01.000\nLate";
    expect(parseSubtitles(vtt)).toEqual([
      { start: 5, end: 7, text: "Hi & bye" },
      { start: 3600, end: 3601, text: "Late" },
    ]);
  });

  it("reads ASS dialogue, with commas in the text and its line breaks", () => {
    const ass = [
      "[Script Info]",
      "Title: x",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:02.00,0:00:04.50,Default,,0,0,0,,{\\i1}Well,{\\i0} yes\\Nand no",
      "Comment: 0,0:00:05.00,0:00:06.00,Default,,0,0,0,,ignored",
    ].join("\n");
    expect(parseSubtitles(ass)).toEqual([{ start: 2, end: 4.5, text: "Well, yes\nand no" }]);
  });

  it("returns nothing for text that isn't subtitles", () => {
    expect(parseSubtitles("just some notes\n\nmore")).toEqual([]);
  });
});

describe("cueTextAt", () => {
  const cues = parseSubtitles("00:00:01,000 --> 00:00:10,000\nLong\n\n00:00:02,000 --> 00:00:03,000\nShort\n\n00:00:20,000 --> 00:00:21,000\nLater");

  it("shows every cue covering the time", () => {
    expect(cueTextAt(cues, 0.5)).toBe("");
    expect(cueTextAt(cues, 2.5)).toBe("Long\nShort");
    expect(cueTextAt(cues, 5)).toBe("Long");
    expect(cueTextAt(cues, 20.5)).toBe("Later");
    expect(cueTextAt(cues, 21)).toBe("");
  });
});

describe("subtitlesFor", () => {
  const item = (id: string, name: string, extra: Partial<DriveItem> = {}): DriveItem => ({
    id,
    name,
    size: 1,
    folderPath: "/Films",
    modifiedAt: 0,
    ...extra,
  });
  const video = item("v", "Movie.mp4");

  it("finds subtitle files named after the video in its folder", () => {
    const items = [
      video,
      item("a", "Movie.srt"),
      item("b", "movie.en.vtt"),
      item("c", "Movie 2.srt"),
      item("d", "Movie.srt", { folderPath: "/Other" }),
      item("e", "Movie.fr.srt", { trashed: true }),
      item("f", "Movie.txt"),
      item("g", "Movie.de.ass", { vault: true }),
    ];
    expect(subtitlesFor(video, items).map(({ file, tag, matched }) => [file.id, tag, matched])).toEqual([
      ["a", "", true],
      ["b", "en", true],
      ["c", "", false],
    ]);
  });

  it("knows subtitle files by extension", () => {
    expect(isSubtitleFile({ name: "x.SRT" })).toBe(true);
    expect(isSubtitleFile({ name: "x.mp4" })).toBe(false);
  });
});

describe("decodeSubtitles", () => {
  it("reads UTF-8, UTF-16 and older Western files", () => {
    expect(decodeSubtitles(new TextEncoder().encode("Café"))).toBe("Café");
    expect(decodeSubtitles(new Uint8Array([0xff, 0xfe, 0x48, 0x00, 0x69, 0x00]))).toBe("Hi");
    expect(decodeSubtitles(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe("Café");
  });
});
