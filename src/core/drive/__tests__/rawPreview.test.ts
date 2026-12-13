import { describe, expect, it } from "vitest";
import { findRawPreview, isRawPhoto, isViewableJpeg, withOrientation } from "../rawPreview";

const PREVIEW = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x04, 0, 0, 0xff, 0xd9];
const LOSSLESS = [0xff, 0xd8, 0xff, 0xc3, 0x00, 0x04, 0, 0, ...Array(200).fill(0), 0xff, 0xd9];

/** A RAW-like TIFF: IFD0 holds the orientation and a preview JPEG; a SubIFD holds larger lossless sensor data. */
function rawFile(little: boolean): Uint8Array {
  const bytes = new Uint8Array(1024);
  const view = new DataView(bytes.buffer);
  bytes.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  const directory = (at: number, entries: [tag: number, type: number, value: number][]) => {
    view.setUint16(at, entries.length, little);
    entries.forEach(([tag, type, value], i) => {
      const entry = at + 2 + i * 12;
      view.setUint16(entry, tag, little);
      view.setUint16(entry + 2, type, little);
      view.setUint32(entry + 4, 1, little);
      if (type === 3) view.setUint16(entry + 8, value, little);
      else view.setUint32(entry + 8, value, little);
    });
    view.setUint32(at + 2 + entries.length * 12, 0, little);
  };
  directory(8, [[0x112, 3, 6], [0x201, 4, 128], [0x202, 4, PREVIEW.length], [0x14a, 4, 64]]);
  directory(64, [[0x103, 3, 7], [0x111, 4, 512], [0x117, 4, LOSSLESS.length]]);
  bytes.set(PREVIEW, 128);
  bytes.set(LOSSLESS, 512);
  return bytes;
}

const reader = (bytes: Uint8Array) => async (offset: number, length: number) => bytes.slice(offset, offset + length);

describe("findRawPreview", () => {
  it.each([true, false])("finds the decodable preview, not the larger lossless data (little-endian: %s)", async (little) => {
    const bytes = rawFile(little);
    expect(await findRawPreview(reader(bytes), bytes.length)).toEqual({ offset: 128, length: PREVIEW.length, orientation: 6 });
  });

  it("gives null for a file that isn't TIFF", async () => {
    const bytes = new Uint8Array(PREVIEW);
    expect(await findRawPreview(reader(bytes), bytes.length)).toBeNull();
  });
});

describe("isViewableJpeg", () => {
  it("accepts baseline and rejects lossless", () => {
    expect(isViewableJpeg(new Uint8Array(PREVIEW))).toBe(true);
    expect(isViewableJpeg(new Uint8Array(LOSSLESS))).toBe(false);
  });
});

describe("withOrientation", () => {
  it("puts an EXIF orientation segment right after the start", () => {
    const out = withOrientation(new Uint8Array(PREVIEW), 6);
    expect([...out.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe1]);
    expect(out[2 + 4 + 6 + 8 + 2 + 9]).toBe(6);
    expect([...out.subarray(38)]).toEqual(PREVIEW.slice(2));
    expect(isViewableJpeg(out)).toBe(true);
  });

  it("leaves an upright JPEG alone", () => {
    const jpeg = new Uint8Array(PREVIEW);
    expect(withOrientation(jpeg, 1)).toBe(jpeg);
  });
});

describe("isRawPhoto", () => {
  it("knows the TIFF-based RAW formats", () => {
    expect(["a.ARW", "b.cr2", "c.nef", "d.dng"].every(isRawPhoto)).toBe(true);
    expect(isRawPhoto("e.jpg")).toBe(false);
  });
});
