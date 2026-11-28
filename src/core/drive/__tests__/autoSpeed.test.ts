import { describe, expect, it } from "vitest";
import { AutoSpeed, HOLD_MS, SLOW_CHUNK_MS, WINDOW_MS } from "../autoSpeed";

/** Feeds one window per call at the given rate (bytes per second). */
function feeder(auto: AutoSpeed) {
  let at = 0;
  let bytes = 0;
  auto.sample(at, bytes, 500);
  return (rate: number, chunkMs: number | null = 500) => {
    at += WINDOW_MS;
    bytes += (rate * WINDOW_MS) / 1000;
    return auto.sample(at, bytes, chunkMs);
  };
}

describe("AutoSpeed", () => {
  it("waits for a full window before deciding", () => {
    const auto = new AutoSpeed();
    auto.sample(0, 0, 500);
    expect(auto.sample(WINDOW_MS - 1, 1_000_000, 500)).toBeNull();
  });

  it("steps up while each level is clearly faster", () => {
    const auto = new AutoSpeed();
    const window = feeder(auto);
    expect(window(1_000_000)).toBe("fast");
    expect(window(2_000_000)).toBe("max");
    expect(window(3_000_000)).toBeNull();
    expect(auto.level).toBe("max");
  });

  it("steps back when a higher level isn't worth it, then holds", () => {
    const auto = new AutoSpeed();
    const window = feeder(auto);
    expect(window(1_000_000)).toBe("fast");
    expect(window(1_050_000)).toBe("standard"); // only 5% better
    for (let t = WINDOW_MS; t < HOLD_MS; t += WINDOW_MS) expect(window(1_000_000)).toBeNull();
    expect(window(1_000_000)).toBe("fast"); // tries again after the hold
  });

  it("drops to standard when Telegram throttles, and holds", () => {
    const auto = new AutoSpeed();
    const window = feeder(auto);
    window(1_000_000);
    window(2_000_000);
    expect(auto.level).toBe("max");
    expect(window(500_000, SLOW_CHUNK_MS + 1)).toBe("standard");
    expect(window(500_000)).toBeNull();
  });

  it("starts measuring afresh after a pause", () => {
    const auto = new AutoSpeed();
    auto.sample(0, 0, 500);
    auto.pause();
    // A long idle gap would otherwise read as a very slow window.
    expect(auto.sample(10 * WINDOW_MS, 0, 500)).toBeNull();
    expect(auto.sample(11 * WINDOW_MS, 8_000_000, 500)).toBe("fast");
  });
});
