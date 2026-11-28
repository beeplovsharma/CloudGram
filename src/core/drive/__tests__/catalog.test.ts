import { describe, expect, it } from "vitest";
import { Catalog, decodeEntry, encodeEntry, ENTRY_PREFIX, type AddFileEntry } from "../catalog";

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

  it("ignores messages that are not entries", () => {
    expect(decodeEntry("hello")).toBeNull();
    expect(decodeEntry(`${ENTRY_PREFIX}{not json`)).toBeNull();
    expect(decodeEntry(wire({ op: "rename" }))).toBeNull();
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
