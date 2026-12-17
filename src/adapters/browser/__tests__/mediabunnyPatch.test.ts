import { describe, expect, it } from "vitest";
import { BufferSource, Input, MATROSKA } from "mediabunny";
import { block, el, str, uint } from "@/core/drive/__tests__/mkvFixtures";

// patches/mediabunny+*.patch: without it, audio tracks marked disabled are left out of the audio menu.
describe("mediabunny, as patched", () => {
  it("lists MKV audio tracks marked disabled", async () => {
    const audio = (number: number, language: string, enabled: number) =>
      el(0xae, uint(0xd7, number), uint(0x83, 2), str(0x86, "A_OPUS"), str(0x22b59c, language), uint(0xb9, enabled), el(0xe1, uint(0x9f, 2)));
    const bytes = new Uint8Array([
      ...el(0x1a45dfa3, str(0x4282, "matroska")),
      ...el(
        0x18538067,
        el(0x1549a966, uint(0x2ad7b1, 1_000_000)),
        el(0x1654ae6b, audio(1, "hin", 1), audio(2, "eng", 0), audio(3, "jpn", 0)),
        el(0x1f43b675, uint(0xe7, 0), el(0xa3, block(1, 0, [0xf8, 0xff, 0xfe])))
      ),
    ]);
    const input = new Input({ formats: [MATROSKA], source: new BufferSource(bytes) });
    const tracks = await input.getAudioTracks();
    expect(await Promise.all(tracks.map((track) => track.getLanguageCode()))).toEqual(["hin", "eng", "jpn"]);
    input.dispose();
  });
});
