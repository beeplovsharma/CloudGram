import { describe, expect, it } from "vitest";
import type { DriveItem } from "../types";
import {
  childFolders,
  extensionBadge,
  fileKind,
  mediaType,
  storageByKind,
  formatModified,
  formatSize,
  listFiles,
  RECENT_LIMIT,
  sharedFolders,
  totalBytes, formatSpeed, formatTimeLeft } from "../view";

const item = (id: string, over: Partial<DriveItem> = {}): DriveItem => ({
  id,
  name: `${id}.txt`,
  size: 10,
  folderPath: "/",
  modifiedAt: 0,
  ...over,
});

const ids = (items: DriveItem[]) => items.map((i) => i.id);

describe("childFolders", () => {
  const items = [
    item("a", { folderPath: "/Logos" }),
    item("b", { folderPath: "/Logos/Old" }),
    item("c", { folderPath: "/Research" }),
    item("d", { folderPath: "/Research", trashed: true }),
    item("e"),
  ];

  it("counts files in the whole subtree and ignores trash", () => {
    expect(childFolders(items, [], "/")).toEqual([
      { path: "/Logos", name: "Logos", fileCount: 2 },
      { path: "/Research", name: "Research", fileCount: 1 },
    ]);
  });

  it("keeps empty known folders, in the order given", () => {
    const folders = childFolders(items, ["/Empty", "/Research"], "/");
    expect(folders.map((f) => [f.name, f.fileCount])).toEqual([
      ["Empty", 0],
      ["Research", 1],
      ["Logos", 2],
    ]);
  });

  it("lists only direct children of a folder", () => {
    expect(childFolders(items, ["/LogosArchive"], "/Logos")).toEqual([
      { path: "/Logos/Old", name: "Old", fileCount: 1 },
    ]);
  });
});

describe("listFiles", () => {
  const items = [
    item("old", { modifiedAt: 1 }),
    item("new", { modifiedAt: 3, starred: true }),
    item("nested", { modifiedAt: 2, folderPath: "/Docs", name: "Report.pdf" }),
    item("gone", { modifiedAt: 4, trashed: true, starred: true, name: "report-draft.pdf" }),
  ];
  const list = (over: Partial<Parameters<typeof listFiles>[1]>) =>
    ids(listFiles(items, { section: "my-files", folder: "/", query: "", ...over }));

  it("shows the current folder, newest first", () => {
    expect(list({})).toEqual(["new", "old"]);
    expect(list({ folder: "/Docs" })).toEqual(["nested"]);
  });

  it("keeps trashed files out of every section but the trash", () => {
    expect(list({ section: "recent" })).toEqual(["new", "nested", "old"]);
    expect(list({ section: "starred" })).toEqual(["new"]);
    expect(list({ section: "trash" })).toEqual(["gone"]);
    expect(list({ section: "shared" })).toEqual([]);
  });

  it("searches the whole drive, or only the trash inside the trash", () => {
    expect(list({ query: " REPORT " })).toEqual(["nested"]);
    expect(list({ query: "report", section: "trash" })).toEqual(["gone"]);
  });

  it("limits the recent section", () => {
    const many = Array.from({ length: RECENT_LIMIT + 5 }, (_, i) => item(`f${i}`));
    expect(listFiles(many, { section: "recent", folder: "/", query: "" })).toHaveLength(RECENT_LIMIT);
  });
});

describe("shared folders", () => {
  const items = [
    item("loose", { shared: true }),
    item("trip", { shared: true, sharedFolder: "Trip" }),
    item("day", { shared: true, sharedFolder: "Trip/Day 1" }),
    item("mine", { folderPath: "/Trip" }),
  ];

  it("shows a sent folder as a folder, with its files inside it", () => {
    expect(sharedFolders(items, "/")).toEqual([{ path: "/Trip", name: "Trip", fileCount: 2 }]);
    expect(sharedFolders(items, "/Trip")).toEqual([{ path: "/Trip/Day 1", name: "Day 1", fileCount: 1 }]);
    expect(ids(listFiles(items, { section: "shared", folder: "/", query: "" }))).toEqual(["loose"]);
    expect(ids(listFiles(items, { section: "shared", folder: "/Trip", query: "" }))).toEqual(["trip"]);
    expect(ids(listFiles(items, { section: "shared", folder: "/Trip/Day 1", query: "" }))).toEqual(["day"]);
  });

  it("searches every shared file, in any folder", () => {
    expect(ids(listFiles(items, { section: "shared", folder: "/", query: "day" }))).toEqual(["day"]);
  });
});

describe("formatting", () => {
  it("formats sizes", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(312 * 1024)).toBe("312 KB");
    expect(formatSize(4.2 * 1024 ** 2)).toBe("4.2 MB");
    expect(formatSize(18 * 1024 ** 2)).toBe("18 MB");
    expect(formatSize(1024 ** 2 - 1)).toBe("1.0 MB");
  });

  it("formats modification times relative to today", () => {
    const now = new Date(2026, 10, 28, 12, 0);
    const at = (y: number, m: number, d: number) =>
      formatModified(new Date(y, m, d, 9, 5).getTime(), now);
    expect(at(2026, 10, 28)).toBe("Today, 09:05");
    expect(at(2026, 10, 27)).toBe("Yesterday");
    expect(at(2026, 10, 23)).toBe("Mon");
    expect(at(2026, 10, 20)).toBe("Nov 20");
    expect(at(2025, 10, 20)).toBe("Nov 20, 2025");
  });

  it("labels file types", () => {
    expect(extensionBadge("a.pdf")).toBe("PDF");
    expect(extensionBadge("a.XLSX")).toBe("XLS");
    expect(extensionBadge("a.markdown")).toBe("MARK");
    expect(extensionBadge("Makefile")).toBe("FILE");
    expect(extensionBadge(".env")).toBe("FILE");
  });

  it("adds up everything stored", () => {
    expect(totalBytes([item("a"), item("b", { trashed: true })])).toBe(20);
  });
});

describe("formatSpeed and formatTimeLeft", () => {
  it("shows speed as size per second", () => {
    expect(formatSpeed(2.4 * 1024 * 1024)).toBe("2.4 MB/s");
  });

  it("estimates the time left at the current speed", () => {
    expect(formatTimeLeft(10_000, 1000)).toBe("10 s left");
    expect(formatTimeLeft(240_000, 1000)).toBe("4 min left");
    expect(formatTimeLeft(3_900_000, 1000)).toBe("1 h 5 min left");
    expect(formatTimeLeft(7_200_000, 1000)).toBe("2 h left");
    expect(formatTimeLeft(100, 0)).toBeNull();
  });
});

describe("storage by kind", () => {
  const file = (name: string, size: number, type = "") => ({ id: name, name, size, type, folderPath: "/", modifiedAt: 0 });

  it("sorts files by MIME type, then extension, ignoring split-part suffixes", () => {
    expect(fileKind({ name: "clip", type: "video/mp4" })).toBe("videos");
    expect(fileKind({ name: "Photo.JPG", type: "" })).toBe("images");
    expect(fileKind({ name: "movie.mkv.003", type: "" })).toBe("videos");
    expect(fileKind({ name: "notes", type: "text/plain" })).toBe("documents");
    expect(fileKind({ name: "backup.7z", type: "" })).toBe("archives");
    expect(fileKind({ name: "thing.xyz", type: "" })).toBe("other");
  });

  it("totals each kind in a fixed order, leaving out empty ones", () => {
    expect(storageByKind([file("a.zip", 5), file("b.mp4", 10), file("c.zip", 1), file("d.mp3", 2)])).toEqual([
      { kind: "videos", bytes: 10 },
      { kind: "audio", bytes: 2 },
      { kind: "archives", bytes: 6 },
    ]);
    expect(storageByKind([])).toEqual([]);
  });
});

describe("archive and trash listings", () => {
  const file = (id: string, extra: Partial<DriveItem> = {}): DriveItem => ({ id, name: id, size: 1, folderPath: "/", modifiedAt: 1, ...extra });
  const items = [file("plain"), file("kept", { archived: true }), file("gone", { trashed: true, trashedAt: 5 }), file("both", { archived: true, trashed: true, trashedAt: 9 })];
  const ids = (section: "my-files" | "archive" | "trash" | "recent", query = "") =>
    listFiles(items, { section, folder: "/", query }).map((item) => item.id);

  it("keeps archived and trashed files out of the drive and each other's sections", () => {
    expect(ids("my-files")).toEqual(["plain"]);
    expect(ids("recent")).toEqual(["plain"]);
    expect(ids("archive")).toEqual(["kept"]);
    // Newest to the trash first, archived or not.
    expect(ids("trash")).toEqual(["both", "gone"]);
  });

  it("searches within the open section", () => {
    expect(ids("my-files", "e")).toEqual([]);
    expect(ids("archive", "kep")).toEqual(["kept"]);
    expect(ids("trash", "o")).toEqual(["both", "gone"]);
  });
});

describe("mediaType", () => {
  it("keeps a stored type, and fills in a missing or generic one from the extension", () => {
    expect(mediaType({ name: "a.svg", type: "image/svg+xml" })).toBe("image/svg+xml");
    expect(mediaType({ name: "logo.SVG", type: "" })).toBe("image/svg+xml");
    expect(mediaType({ name: "logo.svg", type: "application/octet-stream" })).toBe("image/svg+xml");
    expect(mediaType({ name: "movie.mkv.002", type: "" })).toBe("video/x-matroska");
    expect(mediaType({ name: "notes", type: "" })).toBe("application/octet-stream");
  });
});
