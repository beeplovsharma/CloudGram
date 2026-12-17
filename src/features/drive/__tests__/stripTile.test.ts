import { describe, expect, it } from "vitest";
import { stripTile } from "../VideoPlayer";

describe("seek strip tiles", () => {
  it("picks the frame for the time, row by row, kept inside the grid", () => {
    const step = 100 / 9;
    expect(stripTile("u", 0).backgroundPosition).toBe("0% 0%");
    // Frame 12: row 1, column 2.
    expect(stripTile("u", 0.125).backgroundPosition).toBe(`${2 * step}% ${1 * step}%`);
    expect(stripTile("u", 1).backgroundPosition).toBe("100% 100%");
    expect(stripTile("u", -1).backgroundPosition).toBe("0% 0%");
  });
});
