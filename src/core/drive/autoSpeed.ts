/**
 * Picks the upload speed setting by trying it.
 *
 * Every window of uploading, it compares the throughput just measured with the
 * one before. It steps up a level ("probes") and keeps the level only if
 * throughput rose clearly; otherwise it steps back and waits before trying
 * again. Slow chunks mean Telegram is throttling, where pushing harder only
 * adds waits, so it drops to the lowest level.
 *
 *   standard ──probe──► fast ──probe──► max
 *       ▲   no gain: back, hold    │
 *       └──── chunks slow: drop ───┘
 */
import type { TransferSpeed } from "../ports/storage";

export type SpeedChoice = "auto" | TransferSpeed;

export const LEVELS: readonly TransferSpeed[] = ["standard", "fast", "max"];
/** Throughput is measured over this long, so one slow chunk doesn't decide. */
export const WINDOW_MS = 8000;
/** A higher level is kept only if it is at least this much faster. */
export const MIN_GAIN = 1.15;
/** After a probe that didn't pay off, or throttling, wait this long before probing. */
export const HOLD_MS = 60_000;
/** Average chunk time above which Telegram is taken to be throttling. */
export const SLOW_CHUNK_MS = 4000;

export class AutoSpeed {
  level: TransferSpeed = "standard";
  private window: { at: number; bytes: number } | null = null;
  private probe: { from: TransferSpeed; baseline: number } | null = null;
  private holdUntil = 0;

  /**
   * Reports progress: the time, all bytes sent so far, and the recent average
   * chunk time. Returns the level to switch to, or null to stay.
   */
  sample(at: number, totalBytes: number, chunkMs: number | null): TransferSpeed | null {
    if (!this.window) {
      this.window = { at, bytes: totalBytes };
      return null;
    }
    if (at - this.window.at < WINDOW_MS) return null;
    const rate = ((totalBytes - this.window.bytes) * 1000) / (at - this.window.at);
    this.window = { at, bytes: totalBytes };

    if (chunkMs !== null && chunkMs > SLOW_CHUNK_MS) {
      this.probe = null;
      this.holdUntil = at + HOLD_MS;
      return this.switchTo("standard");
    }
    if (this.probe) {
      const { from, baseline } = this.probe;
      this.probe = null;
      if (rate < baseline * MIN_GAIN) {
        this.holdUntil = at + HOLD_MS;
        return this.switchTo(from);
      }
    }
    const next = LEVELS[LEVELS.indexOf(this.level) + 1];
    if (next && at >= this.holdUntil) {
      this.probe = { from: this.level, baseline: rate };
      return this.switchTo(next);
    }
    return null;
  }

  /** Uploads stopped: the next measurement starts fresh, keeping the level. */
  pause(): void {
    this.window = null;
    this.probe = null;
  }

  private switchTo(level: TransferSpeed): TransferSpeed | null {
    if (level === this.level) return null;
    this.level = level;
    return level;
  }
}
