import { describe, expect, it } from "vitest";
import { Catalog, decodeEntry, encodeEntry, ENTRY_PREFIX, isWithin, type AddFileEntry, type CatalogEntry } from "../catalog";

const entry: AddFileEntry = {
  op: "add",
  id: "f1",
  name: "report *final*_v2.pdf",
  size: 30,
  type: "application/pdf",
  folder: "/Work/2026",
  at: 1_700_000_000_000,
  parts: [
    { messageId: 7, size: 20 },
    { messageId: 8, size: 10 },
  ],
};

const wire = (fields: Record<string, unknown>) =>
  ENTRY_PREFIX + JSON.stringify({ op: "add", id: "x", name: "a", size: 1, type: "", folder: "/", at: 1, parts: [{ msg: 1, size: 1 }], ...fields });

describe("catalog entries", () => {
  it("round-trips through message text", () => {
    const text = encodeEntry(entry);
    expect(text.startsWith(ENTRY_PREFIX)).toBe(true);
    expect(decodeEntry(text)).toEqual(entry);
  });

  it("keeps a video's seek strip, copies included, and drops a broken one but not the file", () => {
    const video: AddFileEntry = { ...entry, strip: { messageId: 9, size: 5 } };
    expect(decodeEntry(encodeEntry(video))).toEqual(video);
    expect(decodeEntry(wire({ strip: { msg: 0, size: 5 } }))).not.toHaveProperty("strip");
    expect(decodeEntry(wire({ strip: "x" }))?.op).toBe("add");
    const catalog = new Catalog();
    catalog.apply(video);
    catalog.apply({ op: "copy", id: "f2", from: "f1", name: "b.pdf", folder: "/", at: 2 });
    expect(catalog.items.map((item) => item.strip)).toEqual([video.strip, video.strip]);
  });

  it("ignores messages that are not entries", () => {
    expect(decodeEntry("hello")).toBeNull();
    expect(decodeEntry(`${ENTRY_PREFIX}{not json`)).toBeNull();
    expect(decodeEntry(wire({ op: "delete-everything" }))).toBeNull();
  });

  it.each([
    ["parts that do not add up to the size", { size: 2 }],
    ["no parts", { parts: [] }],
    ["a relative folder", { folder: "Work" }],
    ["a folder with an empty segment", { folder: "/a//b" }],
    ["a blank name", { name: "  " }],
    ["a fractional size", { size: 1.5, parts: [{ msg: 1, size: 1.5 }] }],
  ])("rejects %s", (_, fields) => {
    expect(decodeEntry(wire(fields))).toBeNull();
  });
});

describe("Catalog", () => {
  it("replays entries into drive items and remembers the newest message", () => {
    const catalog = new Catalog();
    catalog.applyLog({ messageId: 3, text: encodeEntry(entry) });
    catalog.applyLog({ messageId: 9, text: "unrelated" });
    expect(catalog.lastMessageId).toBe(9);
    expect(catalog.items).toEqual([
      {
        id: "f1",
        name: entry.name,
        size: 30,
        type: "application/pdf",
        folderPath: "/Work/2026",
        modifiedAt: entry.at,
        storedName: entry.name,
        parts: entry.parts,
      },
    ]);
  });

  it("keeps the first entry for an id and skips messages already applied", () => {
    const catalog = new Catalog();
    catalog.applyLog({ messageId: 3, text: encodeEntry(entry) });
    catalog.applyLog({ messageId: 4, text: encodeEntry({ ...entry, name: "copy.pdf" }) });
    catalog.applyLog({ messageId: 2, text: encodeEntry({ ...entry, id: "older" }) });
    expect(catalog.items.map((item) => item.name)).toEqual([entry.name]);
  });
});

describe("rename, move and copy entries", () => {
  const add = (catalog: Catalog) => catalog.applyLog({ messageId: 1, text: encodeEntry(entry) });

  it("round-trip through message text", () => {
    for (const change of [
      { op: "rename", id: "f1", name: "new.pdf", at: 5 },
      { op: "move", id: "f1", folder: "/Archive", at: 6 },
      { op: "copy", id: "f2", from: "f1", name: "copy.pdf", folder: "/", at: 7 },
    ] as const) {
      expect(decodeEntry(encodeEntry(change))).toEqual(change);
    }
  });

  it.each([
    ["a rename to a blank name", { op: "rename", id: "f1", name: " ", at: 1 }],
    ["a move to a relative folder", { op: "move", id: "f1", folder: "x", at: 1 }],
    ["a copy without a source", { op: "copy", id: "f2", name: "a", folder: "/", at: 1 }],
  ])("rejects %s", (_, change) => {
    expect(decodeEntry(ENTRY_PREFIX + JSON.stringify(change))).toBeNull();
  });

  it("renames and moves a file in place", () => {
    const catalog = new Catalog();
    add(catalog);
    catalog.applyLog({ messageId: 2, text: encodeEntry({ op: "rename", id: "f1", name: "new.pdf", at: 9 }) });
    catalog.applyLog({ messageId: 3, text: encodeEntry({ op: "move", id: "f1", folder: "/Archive", at: 9 }) });
    expect(catalog.items).toMatchObject([{ id: "f1", name: "new.pdf", folderPath: "/Archive", modifiedAt: entry.at }]);
  });

  it("copies a file onto the same stored messages", () => {
    const catalog = new Catalog();
    add(catalog);
    catalog.apply({ op: "copy", id: "f2", from: "f1", name: "copy.pdf", folder: "/", at: 9 });
    const copy = catalog.items.find((item) => item.id === "f2");
    expect(copy).toMatchObject({ name: "copy.pdf", folderPath: "/", modifiedAt: 9, size: 30, parts: entry.parts });
    // The original is untouched.
    expect(catalog.items.find((item) => item.id === "f1")?.folderPath).toBe("/Work/2026");
  });

  it("skips changes to files it doesn't have", () => {
    const catalog = new Catalog();
    catalog.apply({ op: "rename", id: "ghost", name: "x", at: 1 });
    catalog.apply({ op: "copy", id: "f2", from: "ghost", name: "x", folder: "/", at: 1 });
    expect(catalog.items).toEqual([]);
  });

  it("gives the same result when its own entries are replayed", () => {
    const catalog = new Catalog();
    add(catalog);
    const rename = { op: "rename", id: "f1", name: "b", at: 2 } as const;
    const copy = { op: "copy", id: "f2", from: "f1", name: "b", folder: "/", at: 3 } as const;
    catalog.apply(rename);
    catalog.apply(copy);
    const before = catalog.items;
    catalog.applyLog({ messageId: 2, text: encodeEntry(rename) });
    catalog.applyLog({ messageId: 3, text: encodeEntry(copy) });
    expect(catalog.items).toEqual(before);
  });
});

describe("folder entries", () => {
  const file = (id: string, folder: string): AddFileEntry => ({ ...entry, id, folder });

  it("round-trip through message text", () => {
    for (const change of [
      { op: "mkdir", path: "/Work/New", at: 1 },
      { op: "mvdir", path: "/Work/New", to: "/Archive/Old", at: 2 },
    ] as const) {
      expect(decodeEntry(encodeEntry(change))).toEqual(change);
    }
  });

  it.each([
    ["making the root", { op: "mkdir", path: "/", at: 1 }],
    ["moving a folder into itself", { op: "mvdir", path: "/A", to: "/A/B", at: 1 }],
    ["moving the root", { op: "mvdir", path: "/", to: "/B", at: 1 }],
  ])("rejects %s", (_, change) => {
    expect(decodeEntry(ENTRY_PREFIX + JSON.stringify(change))).toBeNull();
  });

  it("keeps empty folders it was told about", () => {
    const catalog = new Catalog();
    catalog.apply({ op: "mkdir", path: "/Empty", at: 1 });
    expect(catalog.folders).toEqual(["/Empty"]);
    expect(catalog.hasFolder("/Empty")).toBe(true);
  });

  it("moves a folder with everything below it, and nothing else", () => {
    const catalog = new Catalog();
    catalog.apply(file("a", "/Work"));
    catalog.apply(file("b", "/Work/2026"));
    catalog.apply(file("c", "/Workshop"));
    catalog.apply({ op: "mkdir", path: "/Work/Empty", at: 1 });
    catalog.apply({ op: "mvdir", path: "/Work", to: "/Archive/Work", at: 2 });
    const where = Object.fromEntries(catalog.items.map((i) => [i.id, i.folderPath]));
    expect(where).toEqual({ a: "/Archive/Work", b: "/Archive/Work/2026", c: "/Workshop" });
    expect(catalog.folders.sort()).toEqual(["/Archive/Work", "/Archive/Work/Empty"]);
    expect(catalog.hasFolder("/Work")).toBe(false);
  });

  it("reads its own entries back without applying them twice", () => {
    // Rename /A to /B, then upload into a new /A. Replaying the rename would wrongly move the new file.
    const catalog = new Catalog();
    catalog.applyOwn(1, file("old", "/A"));
    const rename = { op: "mvdir", path: "/A", to: "/B", at: 2 } as const;
    catalog.applyOwn(2, rename);
    const later = file("new", "/A");
    catalog.applyOwn(3, later);
    for (const [messageId, change] of [[1, file("old", "/A")], [2, rename], [3, later]] as const) {
      catalog.applyLog({ messageId, text: encodeEntry(change) });
    }
    const where = Object.fromEntries(catalog.items.map((i) => [i.id, i.folderPath]));
    expect(where).toEqual({ old: "/B", new: "/A" });
    expect(catalog.lastMessageId).toBe(3);
  });

  it("knows which paths are inside a folder", () => {
    expect(isWithin("/A/B", "/A")).toBe(true);
    expect(isWithin("/A", "/A")).toBe(true);
    expect(isWithin("/AB", "/A")).toBe(false);
    expect(isWithin("/anything", "/")).toBe(true);
  });
});

describe("trash, archive and delete entries", () => {
  const add = (id: string, msg: number) =>
    encodeEntry({ op: "add", id, name: `${id}.txt`, size: 1, type: "", folder: "/", at: 1, parts: [{ messageId: msg, size: 1 }] });

  it("round-trips bulk entries and rejects malformed ones", () => {
    const entry: CatalogEntry = { op: "trash", ids: ["a", "b"], at: 5 };
    expect(decodeEntry(encodeEntry(entry))).toEqual(entry);
    expect(decodeEntry('cloudgram/1 {"op":"trash","ids":[],"at":5}')).toBeNull();
    expect(decodeEntry('cloudgram/1 {"op":"archive","ids":[""],"at":5}')).toBeNull();
    expect(decodeEntry(`cloudgram/1 {"op":"delete","ids":${JSON.stringify(Array.from({ length: 61 }, (_, i) => `f${i}`))},"at":5}`)).toBeNull();
  });

  it("flags, unflags and removes files when replayed", () => {
    const catalog = new Catalog();
    const texts = [
      add("a", 1),
      add("b", 2),
      encodeEntry({ op: "trash", ids: ["a", "missing"], at: 9 }),
      encodeEntry({ op: "archive", ids: ["b"], at: 9 }),
    ];
    texts.forEach((text, i) => catalog.applyLog({ messageId: 10 + i, text }));
    const byId = (id: string) => catalog.items.find((item) => item.id === id);
    expect(byId("a")).toMatchObject({ trashed: true, trashedAt: 9 });
    expect(byId("b")).toMatchObject({ archived: true });

    catalog.applyLog({ messageId: 20, text: encodeEntry({ op: "restore", ids: ["a"], at: 10 }) });
    catalog.applyLog({ messageId: 21, text: encodeEntry({ op: "unarchive", ids: ["b"], at: 10 }) });
    expect(byId("a")?.trashed).toBeUndefined();
    expect(byId("b")?.archived).toBeUndefined();

    catalog.applyLog({ messageId: 22, text: encodeEntry({ op: "delete", ids: ["a"], at: 11 }) });
    expect(byId("a")).toBeUndefined();
    expect(catalog.items).toHaveLength(1);
  });
});

describe("rmdir", () => {
  it("forgets made folders at or under the path, and round-trips", () => {
    const entry: CatalogEntry = { op: "rmdir", path: "/A", at: 3 };
    expect(decodeEntry(encodeEntry(entry))).toEqual(entry);
    expect(decodeEntry('cloudgram/1 {"op":"rmdir","path":"/","at":3}')).toBeNull();
    const catalog = new Catalog();
    ["/A", "/A/B", "/AB"].forEach((path, i) => catalog.applyLog({ messageId: i + 1, text: encodeEntry({ op: "mkdir", path, at: 1 }) }));
    catalog.applyLog({ messageId: 9, text: encodeEntry(entry) });
    expect(catalog.folders).toEqual(["/AB"]);
  });
});

describe("star entries", () => {
  it("round-trip and replay", () => {
    const star: CatalogEntry = { op: "star", ids: ["a"], at: 2 };
    expect(decodeEntry(encodeEntry(star))).toEqual(star);
    const catalog = new Catalog();
    catalog.applyLog({ messageId: 1, text: encodeEntry({ op: "add", id: "a", name: "a", size: 1, type: "", folder: "/", at: 1, parts: [{ messageId: 1, size: 1 }] }) });
    catalog.applyLog({ messageId: 2, text: encodeEntry(star) });
    expect(catalog.items[0].starred).toBe(true);
    catalog.applyLog({ messageId: 3, text: encodeEntry({ op: "unstar", ids: ["a"], at: 3 }) });
    expect(catalog.items[0].starred).toBeUndefined();
  });
});

describe("trashed folder entries", () => {
  it("round-trip with their tags, and need ids only without one", () => {
    const tagged: CatalogEntry[] = [
      { op: "trash", ids: ["f1"], at: 5, dir: "d1" },
      { op: "rmdir", path: "/Photos", at: 5, trash: "d1" },
      { op: "restore", ids: [], at: 6, dir: "d1" },
    ];
    for (const e of tagged) expect(decodeEntry(encodeEntry(e))).toEqual(e);
    expect(decodeEntry(encodeEntry({ op: "restore", ids: [], at: 6 }))).toBeNull();
  });
});
