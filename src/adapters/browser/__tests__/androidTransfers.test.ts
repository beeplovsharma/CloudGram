import { describe, expect, it } from "vitest";
import { describeTransfers } from "../androidTransfers";

describe("the transfer notification", () => {
  it("says what moves and how far along it is", () => {
    expect(describeTransfers({ uploads: 3, downloads: 0, doneBytes: 42, totalBytes: 100 })).toBe("Uploading 3 files · 42%");
    expect(describeTransfers({ uploads: 0, downloads: 1, doneBytes: 0, totalBytes: 0 })).toBe("Downloading 1 file · 0%");
    expect(describeTransfers({ uploads: 1, downloads: 2, doneBytes: 999, totalBytes: 1000 })).toBe(
      "Uploading 1 file, downloading 2 files · 99%"
    );
  });
});
