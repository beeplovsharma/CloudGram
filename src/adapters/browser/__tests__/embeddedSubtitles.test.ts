import { describe, expect, it } from "vitest";
import { indexedFile } from "@/core/drive/__tests__/mkvFixtures";
import { createEmbeddedSubtitles } from "../embeddedSubtitles";

describe("createEmbeddedSubtitles", () => {
  it("fetches every indexed subtitle as soon as the video opens, without reading the film", async () => {
    const bytes = indexedFile();
    const reads: [number, number][] = [];
    const subtitles = createEmbeddedSubtitles(bytes.length, async (start, end) => {
      reads.push([start, end]);
      return bytes.slice(start, end);
    });
    await new Promise<void>((resolve) => {
      const stop = subtitles.subscribe(() => {
        if (subtitles.cues(2).length > 0) {
          stop();
          resolve();
        }
      });
    });
    expect(subtitles.tracks()?.map((track) => track.number)).toEqual([2]);
    expect(subtitles.cues(2)).toEqual([{ start: 61.5, end: 64, text: "Late line" }]);
    // The header, the index, and the subtitle: not the video between them.
    const read = reads.reduce((total, [start, end]) => total + end - start, 0);
    expect(read).toBeLessThan(bytes.length + 5000);
    subtitles.close();
  });
});
