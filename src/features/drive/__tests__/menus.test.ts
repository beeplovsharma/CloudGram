import { describe, expect, it } from "vitest";
import { folderTree } from "../menus";

describe("folderTree", () => {
  it("lists every folder with its parents, root first, children after parents", () => {
    expect(folderTree(["/Work/2026/Q1", "/Photos", "/Work", "/"])).toEqual([
      "/",
      "/Photos",
      "/Work",
      "/Work/2026",
      "/Work/2026/Q1",
    ]);
  });
});
