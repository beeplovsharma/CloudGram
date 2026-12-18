import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "@/adapters/memory/memoryStorage";
import { AuthError } from "../../ports/telegramAuth";
import type { LocalFile, StorageChannel } from "../../ports/storage";
import type { ResumeStore } from "../../ports/resumeStore";
import { SaveCancelled, type FileSaver } from "../../ports/fileSaver";
import { encodeEntry } from "../catalog";
import { childFolders, listFiles, totalBytes } from "../view";
import { copyName, DriveActionError, DriveController, joinPath, parentOf, partName, sliceSource, SpeedMeter, splitIntoParts } from "../controller";

function localFile(name: string, size: number, type = "text/plain"): LocalFile & { reads: [number, number][] } {
  const reads: [number, number][] = [];
  return {
    name,
    type,
    size,
    reads,
    read: async (offset, length) => {
      reads.push([offset, length]);
      return new Uint8Array(length);
    },
  };
}

function setup(storage: StorageChannel = createMemoryStorage(), parallelUploads?: number) {
  let ids = 0;
  const drive = new DriveController(storage, { newId: () => `id-${++ids}`, now: () => 1000, parallelUploads });
  return { drive, storage };
}

/** Resolves once every upload has finished one way or another. */
function settled(drive: DriveController): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (drive.getState().uploads.every((t) => ["done", "failed", "cancelled"].includes(t.status))) {
        stop();
        resolve();
      }
    };
    const stop = drive.subscribe(check);
    check();
  });
}

describe("splitting", () => {
  it("covers the file with parts no larger than the limit", () => {
    expect(splitIntoParts(25, 10)).toEqual([
      { offset: 0, length: 10 },
      { offset: 10, length: 10 },
      { offset: 20, length: 5 },
    ]);
    expect(splitIntoParts(10, 10)).toEqual([{ offset: 0, length: 10 }]);
  });

  it("names parts like split archives", () => {
    expect(partName("movie.mkv", 0, 1)).toBe("movie.mkv");
    expect(partName("movie.mkv", 1, 3)).toBe("movie.mkv.002");
  });

  it("reads a slice relative to its start, never past its end", async () => {
    const file = localFile("a", 100);
    const slice = sliceSource(file, 40, 20);
    await slice.read(15, 10);
    expect(file.reads).toEqual([[55, 5]]);
  });
});

describe("loading", () => {
  it("builds the drive from the log", async () => {
    const storage = createMemoryStorage();
    await storage.log.append("not an entry");
    await storage.log.append(
      encodeEntry({ op: "add", id: "a", name: "a.txt", size: 3, type: "", folder: "/", at: 5, parts: [{ messageId: 1, size: 3 }] })
    );
    const { drive } = setup(storage);
    expect(drive.getState().status).toBe("loading");
    await drive.load();
    expect(drive.getState()).toMatchObject({ status: "ready", items: [{ id: "a", name: "a.txt" }] });
  });

  it("reports a failure and can retry", async () => {
    const storage = createMemoryStorage();
    const readAfter = vi.spyOn(storage.log, "readAfter").mockImplementationOnce(async function* () {
      throw new AuthError("network");
    });
    const { drive } = setup(storage);
    await drive.load();
    expect(drive.getState()).toMatchObject({ status: "error", error: expect.stringContaining("reach Telegram") });
    await drive.load();
    expect(drive.getState().status).toBe("ready");
    expect(readAfter).toHaveBeenCalledTimes(2);
  });
});

describe("uploading", () => {
  it("stores the file, then records it in the catalog", async () => {
    const { drive, storage } = setup();
    await drive.load();
    drive.upload([localFile("notes.txt", 5)], "/Work");
    await settled(drive);

    expect(drive.getState().uploads).toMatchObject([{ name: "notes.txt", status: "done", sentBytes: 5 }]);
    expect(drive.getState().items).toMatchObject([
      { id: "id-1", name: "notes.txt", folderPath: "/Work", size: 5, modifiedAt: 1000, parts: [{ messageId: 1, size: 5 }] },
    ]);
    // A fresh controller sees it too.
    const again = setup(storage).drive;
    await again.load();
    expect(again.getState().items).toHaveLength(1);
  });

  it("splits files larger than one message can hold", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    const { drive } = setup(storage);
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    const names = [...storage.messages.values()].map((m) => m.name).filter(Boolean);
    expect(names).toEqual(["big.bin.001", "big.bin.002", "big.bin.003"]);
    expect(drive.getState().items[0].parts).toEqual([
      { messageId: 1, size: 4 },
      { messageId: 2, size: 4 },
      { messageId: 3, size: 2 },
    ]);
  });

  it("uploads one file at a time, in order, when limited to one", async () => {
    const { drive, storage } = setup(createMemoryStorage(), 1);
    const upload = vi.spyOn(storage.files, "uploadPart");
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["queued", "queued"]);
    await settled(drive);
    expect(upload.mock.calls.map(([part]) => part.name)).toEqual(["a", "b"]);
  });

  it("refuses empty files", async () => {
    const { drive } = setup();
    drive.upload([localFile("empty", 0)], "/");
    await settled(drive);
    expect(drive.getState().uploads[0]).toMatchObject({ status: "failed", error: expect.stringContaining("empty") });
  });

  it("cancels a running upload and removes its parts", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    const { drive } = setup(storage);
    const real = storage.files.uploadPart;
    vi.spyOn(storage.files, "uploadPart").mockImplementation(async (part) => {
      const id = await real(part);
      if (id === 2) drive.cancel("id-1");
      return id;
    });
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    expect(drive.getState().uploads[0]).toMatchObject({ status: "cancelled", error: null });
    await vi.waitFor(() => expect(storage.messages.size).toBe(0));
    expect(drive.getState().items).toEqual([]);
  });

  it("cancels a queued upload without starting it", async () => {
    const { drive, storage } = setup();
    const upload = vi.spyOn(storage.files, "uploadPart");
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    drive.cancel("id-2");
    await settled(drive);
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["done", "cancelled"]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("reports progress across parts", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    const { drive } = setup(storage);
    const seen = new Set<number>();
    drive.subscribe(() => seen.add(drive.getState().uploads[0]?.sentBytes ?? 0));
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    expect([...seen]).toEqual(expect.arrayContaining([4, 8, 10]));
  });

  it("waits for the log to load before appending", async () => {
    const storage = createMemoryStorage();
    await storage.log.append(
      encodeEntry({ op: "add", id: "old", name: "old", size: 1, type: "", folder: "/", at: 1, parts: [{ messageId: 1, size: 1 }] })
    );
    const { drive } = setup(storage);
    const loading = drive.load();
    drive.upload([localFile("new", 1)], "/");
    await loading;
    await settled(drive);
    expect(drive.getState().items.map((i) => i.id).sort()).toEqual(["id-1", "old"]);
  });

  it("clears finished uploads from the list", async () => {
    const { drive } = setup();
    drive.upload([localFile("a", 1)], "/");
    await settled(drive);
    drive.clearFinished();
    expect(drive.getState().uploads).toEqual([]);
  });
});

/** Resolves after the upload with `id` reaches `status`. */
function reaches(drive: DriveController, id: string, status: string): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (drive.getState().uploads.find((t) => t.id === id)?.status === status) {
        stop();
        resolve();
      }
    };
    const stop = drive.subscribe(check);
    check();
  });
}

describe("pausing and resuming", () => {
  /** Storage whose part uploads wait until `release` is called, then pass. */
  function gated(maxPartBytes = 4) {
    const storage = createMemoryStorage({ maxPartBytes });
    const real = storage.files.uploadPart;
    const gates: (() => void)[] = [];
    const calls: { name: string; resumeKey?: string }[] = [];
    vi.spyOn(storage.files, "uploadPart").mockImplementation(async (part) => {
      calls.push({ name: part.name, resumeKey: part.resumeKey });
      await new Promise<void>((resolve, reject) => {
        gates.push(resolve);
        part.signal?.addEventListener("abort", () => {
          gates.splice(gates.indexOf(resolve), 1);
          reject(part.signal?.reason);
        });
      });
      return real(part);
    });
    const release = async () => {
      while (!gates.length) await new Promise((r) => setTimeout(r));
      gates.shift()!();
    };
    return { storage, calls, release };
  }

  it("keeps finished parts while paused and continues from the next one", async () => {
    const { storage, calls, release } = gated();
    const { drive } = setup(storage);
    drive.upload([localFile("big.bin", 10)], "/");
    await release(); // part 1 done
    await new Promise((r) => setTimeout(r));
    drive.pause("id-1");
    await new Promise((r) => setTimeout(r));
    expect(drive.getState().uploads[0]).toMatchObject({ status: "paused", sentBytes: 4 });
    expect(storage.messages.size).toBe(1);

    drive.resume("id-1");
    await release();
    await release();
    await settled(drive);
    expect(drive.getState().uploads[0].status).toBe("done");
    expect(calls.map((c) => c.resumeKey)).toEqual(["id-1/0", "id-1/1", "id-1/1", "id-1/2"]);
    expect(drive.getState().items[0].parts?.map((p) => p.size)).toEqual([4, 4, 2]);
  });

  it("starts the next queued file while one is paused", async () => {
    const { storage, calls, release } = gated(100);
    const { drive } = setup(storage, 1);
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    await new Promise((r) => setTimeout(r));
    drive.pause("id-1");
    await release();
    await reaches(drive, "id-2", "done");
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["paused", "done"]);
    expect(calls.map((c) => c.name)).toEqual(["a", "b"]);
  });

  it("pauses a queued file before it starts", () => {
    const { drive } = setup();
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    drive.pause("id-2");
    expect(drive.getState().uploads[1].status).toBe("paused");
  });

  it("deletes the parts of a paused upload that is cancelled", async () => {
    const { storage, release } = gated();
    const { drive } = setup(storage);
    drive.upload([localFile("big.bin", 10)], "/");
    await release();
    await new Promise((r) => setTimeout(r));
    drive.pause("id-1");
    await new Promise((r) => setTimeout(r));
    expect(storage.messages.size).toBe(1);
    drive.cancel("id-1");
    await new Promise((r) => setTimeout(r));
    expect(drive.getState().uploads[0].status).toBe("cancelled");
    expect(storage.messages.size).toBe(0);
  });

  it("resumes a failed upload from where it stopped", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    const real = storage.files.uploadPart;
    const upload = vi
      .spyOn(storage.files, "uploadPart")
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new AuthError("network"));
    const { drive } = setup(storage);
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    expect(drive.getState().uploads[0]).toMatchObject({ status: "failed", sentBytes: 4 });
    expect(storage.messages.size).toBe(1);

    drive.retry("id-1");
    await settled(drive);
    expect(drive.getState().uploads[0].status).toBe("done");
    expect(upload.mock.calls.map(([part]) => part.name)).toEqual(["big.bin.001", "big.bin.002", "big.bin.002", "big.bin.003"]);
  });

  describe("after a restart", () => {
    function memoryStore(): ResumeStore & { kept: Map<string, unknown> } {
      const kept = new Map<string, unknown>();
      return {
        kept,
        get: <T,>(key: string) => kept.get(key) as T | undefined,
        set: (key, value) => void kept.set(key, JSON.parse(JSON.stringify(value))),
        delete: (key) => void kept.delete(key),
        clear: () => kept.clear(),
      };
    }
    function filled(name: string, size: number, byte: number): LocalFile {
      return { name, type: "", size, read: async (_offset, length) => new Uint8Array(length).fill(byte) };
    }
    /** A first run that stores the first part, then fails, as if the page closed. */
    async function stopAfterFirstPart(storage: StorageChannel, resume: ResumeStore) {
      const real = storage.files.uploadPart;
      vi.spyOn(storage.files, "uploadPart").mockImplementationOnce(real).mockRejectedValueOnce(new AuthError("network"));
      const drive = new DriveController(storage, { newId: () => "first", now: () => 1000, resume });
      drive.upload([filled("big.bin", 10, 7)], "/");
      await settled(drive);
      vi.restoreAllMocks();
    }

    it("carries on from the parts already stored when the same file is picked again", async () => {
      const storage = createMemoryStorage({ maxPartBytes: 4 });
      const resume = memoryStore();
      await stopAfterFirstPart(storage, resume);

      const upload = vi.spyOn(storage.files, "uploadPart");
      const drive = new DriveController(storage, { newId: () => "second", now: () => 1000, resume });
      drive.upload([filled("big.bin", 10, 7)], "/");
      await settled(drive);
      expect(drive.getState().uploads[0].status).toBe("done");
      expect(upload.mock.calls.map(([part]) => part.name)).toEqual(["big.bin.002", "big.bin.003"]);
      // The chunk keys come from the file, not the task: the same after a restart.
      expect(upload.mock.calls[0][0].resumeKey).not.toContain("second");
      expect(drive.getState().items[0]).toMatchObject({ name: "big.bin", size: 10 });
      expect(resume.kept.size).toBe(0);
    });

    it("starts over for a different file with the same name and size", async () => {
      const storage = createMemoryStorage({ maxPartBytes: 4 });
      const resume = memoryStore();
      await stopAfterFirstPart(storage, resume);

      const upload = vi.spyOn(storage.files, "uploadPart");
      const drive = new DriveController(storage, { newId: () => "second", now: () => 1000, resume });
      drive.upload([filled("big.bin", 10, 9)], "/");
      await settled(drive);
      expect(upload.mock.calls.map(([part]) => part.name)).toEqual(["big.bin.001", "big.bin.002", "big.bin.003"]);
    });
  });

  it("pauses and resumes everything at once", () => {
    const { drive } = setup();
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    drive.pauseAll();
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["paused", "paused"]);
    drive.resumeAll();
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["queued", "queued"]);
  });
});

describe("SpeedMeter", () => {
  it("needs a second of samples before giving a speed", () => {
    const meter = new SpeedMeter();
    meter.add(0, 0);
    meter.add(500, 1000);
    expect(meter.bytesPerSecond).toBeNull();
    meter.add(1000, 2000);
    expect(meter.bytesPerSecond).toBe(2000);
  });

  it("forgets samples older than the window", () => {
    const meter = new SpeedMeter();
    meter.add(0, 0);
    meter.add(1000, 10_000); // fast at first
    for (let t = 2000; t <= 10_000; t += 1000) meter.add(t, 10_000 + (t - 1000)); // then 1000 B/s
    expect(meter.bytesPerSecond).toBe(1000);
  });
});

describe("upload speed", () => {
  it("is reported while uploading and cleared afterwards", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    let clock = 0;
    const drive = new DriveController(storage, { newId: () => "id-1", now: () => (clock += 500) });
    const speeds: (number | null)[] = [];
    drive.subscribe(() => speeds.push(drive.getState().uploads[0]?.bytesPerSecond ?? null));
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    expect(speeds.some((speed) => speed !== null && speed > 0)).toBe(true);
    expect(drive.getState().uploads[0].bytesPerSecond).toBeNull();
  });
});

describe("parallel uploads", () => {
  it("runs up to three files at once and starts the next as one finishes", async () => {
    const storage = createMemoryStorage();
    const gates = new Map<string, () => void>();
    const real = storage.files.uploadPart;
    vi.spyOn(storage.files, "uploadPart").mockImplementation(async (part) => {
      await new Promise<void>((resolve) => gates.set(part.name, resolve));
      return real(part);
    });
    const { drive } = setup(storage);
    drive.upload(["a", "b", "c", "d"].map((name) => localFile(name, 1)), "/");
    await vi.waitFor(() => expect([...gates.keys()]).toEqual(["a", "b", "c"]));
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["uploading", "uploading", "uploading", "queued"]);
    gates.get("b")!();
    await vi.waitFor(() => expect(gates.has("d")).toBe(true));
    for (const name of ["a", "c", "d"]) gates.get(name)!();
    await settled(drive);
    expect(drive.getState().items).toHaveLength(4);
  });

  it("keeps every file when catalog entries come back out of order", async () => {
    const storage = createMemoryStorage();
    const append = storage.log.append;
    let calls = 0;
    // The first entry is acknowledged after the second.
    vi.spyOn(storage.log, "append").mockImplementation(async (text) => {
      const id = await append(text);
      if (calls++ === 0) await new Promise((r) => setTimeout(r, 5));
      return id;
    });
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([localFile("a", 1), localFile("b", 1)], "/");
    await settled(drive);
    expect(drive.getState().items.map((i) => i.name).sort()).toEqual(["a", "b"]);
    await drive.load();
    expect(drive.getState().items.map((i) => i.name).sort()).toEqual(["a", "b"]);
  });
});

describe("transfer stats and speed", () => {
  it("passes the speed to storage and shows stats only while uploading", async () => {
    const storage = createMemoryStorage();
    const stats = { speed: "fast" as const, chunksInFlight: 3, chunkLimit: 16, connections: 8, chunkMs: 900 };
    storage.files.setSpeed = vi.fn();
    storage.files.stats = vi.fn(() => stats);
    const { drive } = setup(storage);
    drive.setSpeed("fast");
    expect(storage.files.setSpeed).toHaveBeenCalledWith("fast");
    const seen: unknown[] = [];
    drive.subscribe(() => seen.push(drive.getState().transfer));
    drive.upload([localFile("a", 1)], "/");
    await settled(drive);
    await vi.waitFor(() => expect(drive.getState().transfer).toBeNull());
    expect(seen).toContainEqual(stats);
  });
});

describe("automatic speed", () => {
  it("starts at standard and steps up as uploading proves faster", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 1024 * 1024 });
    const levels: string[] = [];
    storage.files.setSpeed = vi.fn((level) => void levels.push(level));
    // Each progress report lands a second later.
    let clock = 0;
    const drive = new DriveController(storage, { newId: () => "id", now: () => (clock += 1000) });
    drive.setSpeed("auto");
    expect(drive.getState().speed).toEqual({ choice: "auto", active: "standard" });
    drive.upload([localFile("big.bin", 40 * 1024 * 1024)], "/");
    await settled(drive);
    expect(levels[0]).toBe("standard");
    expect(levels).toContain("fast");
    expect(drive.getState().speed.choice).toBe("auto");
  });

  it("keeps a chosen level fixed", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 1024 * 1024 });
    storage.files.setSpeed = vi.fn();
    let clock = 0;
    const drive = new DriveController(storage, { newId: () => "id", now: () => (clock += 1000) });
    drive.setSpeed("max");
    drive.upload([localFile("big.bin", 40 * 1024 * 1024)], "/");
    await settled(drive);
    expect(storage.files.setSpeed).toHaveBeenCalledTimes(1);
    expect(drive.getState().speed).toEqual({ choice: "max", active: "max" });
  });
});

describe("rename, move and copy", () => {
  async function withFile() {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([localFile("report.pdf", 5)], "/Work");
    await settled(drive);
    return { drive, storage };
  }

  it("renames a file, and the change survives a reload", async () => {
    const { drive, storage } = await withFile();
    await drive.rename("id-1", "  final.pdf ");
    expect(drive.getState().items[0].name).toBe("final.pdf");
    const again = setup(storage).drive;
    await again.load();
    expect(again.getState().items[0].name).toBe("final.pdf");
  });

  it("refuses a blank name without writing anything", async () => {
    const { drive, storage } = await withFile();
    const before = storage.messages.size;
    await expect(drive.rename("id-1", "   ")).rejects.toBeInstanceOf(DriveActionError);
    expect(storage.messages.size).toBe(before);
  });

  it("moves files, skipping ones already there", async () => {
    const { drive, storage } = await withFile();
    const before = storage.messages.size;
    await drive.move(["id-1"], "/Work");
    expect(storage.messages.size).toBe(before);
    await drive.move(["id-1"], "/Archive");
    expect(drive.getState().items[0].folderPath).toBe("/Archive");
  });

  it("copies without uploading again, naming a copy beside the original", async () => {
    const { drive, storage } = await withFile();
    const upload = vi.spyOn(storage.files, "uploadPart");
    await drive.copy(["id-1"], "/Work");
    await drive.copy(["id-1"], "/Other");
    expect(upload).not.toHaveBeenCalled();
    const names = drive.getState().items.map((i) => `${i.folderPath}/${i.name}`).sort();
    expect(names).toEqual(["/Other/report.pdf", "/Work/report (copy).pdf", "/Work/report.pdf"]);
    const parts = new Set(drive.getState().items.map((i) => JSON.stringify(i.parts)));
    expect(parts.size).toBe(1);
  });

  it("reports a failed save as a message for the user", async () => {
    const { drive, storage } = await withFile();
    vi.spyOn(storage.log, "append").mockRejectedValueOnce(new AuthError("network"));
    await expect(drive.rename("id-1", "x")).rejects.toThrow("Lost the connection to Telegram.");
    expect(drive.getState().items[0].name).toBe("report.pdf");
  });

  it("works on seeded files such as demo samples", async () => {
    const drive = new DriveController(createMemoryStorage(), {
      seed: [{ id: "s1", name: "sample.txt", size: 1, folderPath: "/", modifiedAt: 0 }],
    });
    await drive.load();
    await drive.rename("s1", "renamed.txt");
    expect(drive.getState().items).toMatchObject([{ id: "s1", name: "renamed.txt" }]);
  });

  it("names copies like file managers do", () => {
    expect(copyName("report.pdf")).toBe("report (copy).pdf");
    expect(copyName("README")).toBe("README (copy)");
    expect(copyName(".env")).toBe(".env (copy)");
  });
});

describe("folders", () => {
  async function ready() {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    return { drive, storage };
  }

  it("creates an empty folder that survives a reload", async () => {
    const { drive, storage } = await ready();
    expect(await drive.createFolder("/", "  Projects ")).toBe("/Projects");
    expect(await drive.createFolder("/Projects", "2026")).toBe("/Projects/2026");
    expect(drive.getState().folders).toEqual(["/Projects", "/Projects/2026"]);
    const again = setup(storage).drive;
    await again.load();
    expect(again.getState().folders).toEqual(["/Projects", "/Projects/2026"]);
  });

  it.each([
    ["a blank name", "  ", "up to 255"],
    ["a slash", "a/b", "“/”"],
    ["dots", "..", "another name"],
  ])("refuses %s", async (_, name, message) => {
    const { drive } = await ready();
    await expect(drive.createFolder("/", name)).rejects.toThrow(message);
  });

  it("refuses a folder that already exists, even one only implied by a file", async () => {
    const { drive } = await ready();
    drive.upload([localFile("a.txt", 1)], "/Photos");
    await settled(drive);
    await expect(drive.createFolder("/", "Photos")).rejects.toThrow("already here");
  });

  it("renames a folder with its files and subfolders", async () => {
    const { drive } = await ready();
    await drive.createFolder("/", "Old");
    await drive.createFolder("/Old", "Sub");
    drive.upload([localFile("a.txt", 1)], "/Old/Sub");
    await settled(drive);
    expect(await drive.renameFolder("/Old", "New")).toBe("/New");
    expect(drive.getState().items[0].folderPath).toBe("/New/Sub");
    expect(drive.getState().folders.sort()).toEqual(["/New", "/New/Sub"]);
  });

  it("refuses to rename onto an existing folder", async () => {
    const { drive } = await ready();
    await drive.createFolder("/", "A");
    await drive.createFolder("/", "B");
    await expect(drive.renameFolder("/A", "B")).rejects.toThrow("already here");
  });

  it("moves a folder, but never into itself", async () => {
    const { drive } = await ready();
    await drive.createFolder("/", "A");
    await drive.createFolder("/A", "Inner");
    await drive.createFolder("/", "Target");
    await expect(drive.moveFolder("/A", "/A/Inner")).rejects.toThrow("inside itself");
    expect(await drive.moveFolder("/A", "/Target")).toBe("/Target/A");
    expect(drive.getState().folders.sort()).toEqual(["/Target", "/Target/A", "/Target/A/Inner"]);
  });

  it("joins and splits paths", () => {
    expect(joinPath("/", "a")).toBe("/a");
    expect(joinPath("/a", "b")).toBe("/a/b");
    expect(parentOf("/a/b")).toBe("/a");
    expect(parentOf("/a")).toBe("/");
  });
});

describe("downloading", () => {
  /** A saver that keeps what is written, or refuses as a closed dialog would. */
  function memorySaver({ maxBytes = null, cancel = false }: { maxBytes?: number | null; cancel?: boolean } = {}) {
    const saved: { name: string; bytes: number[]; closed: boolean; aborted: boolean }[] = [];
    const saver: FileSaver = {
      maxBytes,
      async create(name) {
        if (cancel) throw new SaveCancelled();
        const file = { name, bytes: [] as number[], closed: false, aborted: false };
        saved.push(file);
        return {
          write: async (chunk) => void chunk.forEach((byte) => file.bytes.push(byte)),
          close: async () => void (file.closed = true),
          abort: async () => void (file.aborted = true),
        };
      },
    };
    return { saver, saved };
  }

  /** A file whose byte at offset i is i % 251. */
  const patterned = (name: string, size: number): LocalFile => ({
    name,
    type: "application/octet-stream",
    size,
    read: async (offset, length) => Uint8Array.from({ length }, (_, i) => (offset + i) % 251),
  });

  async function uploaded(size: number, options: { maxPartBytes?: number; maxBytes?: number | null; cancel?: boolean } = {}) {
    const storage = createMemoryStorage({ maxPartBytes: options.maxPartBytes });
    const { saver, saved } = memorySaver(options);
    let ids = 0;
    const drive = new DriveController(storage, { newId: () => `id-${++ids}`, now: () => 1000, saver });
    await drive.load();
    drive.upload([patterned("data.bin", size)], "/");
    await settled(drive);
    return { drive, storage, saved, file: drive.getState().items[0] };
  }

  const downloadsSettled = (drive: DriveController) =>
    vi.waitFor(() => expect(drive.getState().downloads.every((t) => t.status !== "downloading")).toBe(true));

  it("joins split parts back into one file, in order", async () => {
    const size = 2_500_000;
    const { drive, saved, file } = await uploaded(size, { maxPartBytes: 1_000_000 });
    expect(file.parts).toHaveLength(3);
    drive.download(file.id);
    await downloadsSettled(drive);
    expect(drive.getState().downloads[0]).toMatchObject({ status: "done", receivedBytes: size, name: "data.bin" });
    expect(saved[0].closed).toBe(true);
    expect(saved[0].bytes).toHaveLength(size);
    expect(saved[0].bytes.every((byte, i) => byte === i % 251)).toBe(true);
  });

  it("drops the task quietly when the save dialog is closed", async () => {
    const { drive, file } = await uploaded(1000, { cancel: true });
    drive.download(file.id);
    await vi.waitFor(() => expect(drive.getState().downloads).toEqual([]));
  });

  it("refuses files too large for the saver, and files with no stored parts", async () => {
    const { drive, file } = await uploaded(1000, { maxBytes: 500 });
    expect(drive.canDownload(file)).toMatch("Too large");
    expect(() => drive.download(file.id)).toThrow(DriveActionError);
    expect(drive.canDownload({ ...file, parts: undefined })).toMatch("no contents");
  });

  it("is unavailable without a saver", async () => {
    const { drive } = setup();
    expect(drive.canDownload({ id: "x", name: "x", size: 1, folderPath: "/", modifiedAt: 0, parts: [{ messageId: 1, size: 1 }] })).not.toBeNull();
  });

  it("fails when a part comes back short, discarding what was written, and can be retried", async () => {
    const { drive, storage, saved, file } = await uploaded(1000);
    const data = storage.messages.get(file.parts![0].messageId)!.data!;
    const whole = data.slice();
    data.splice(0, data.length, whole[0].subarray(0, 10));
    drive.download(file.id);
    await downloadsSettled(drive);
    const [task] = drive.getState().downloads;
    expect(task.status).toBe("failed");
    expect(task.error).toMatch("incomplete");
    expect(saved[0].aborted).toBe(true);

    data.splice(0, data.length, ...whole);
    drive.retryDownload(task.id);
    await downloadsSettled(drive);
    expect(drive.getState().downloads[0].status).toBe("done");
    expect(saved[1].bytes).toHaveLength(1000);
  });

  it("cancels, discarding what was written", async () => {
    const storage = createMemoryStorage({ bytesPerSecond: 100_000 });
    const { saver, saved } = memorySaver();
    const drive = new DriveController(storage, { saver });
    await drive.load();
    // Uploading is slowed too, so add the file directly.
    const messageId = await storage.files.uploadPart({ name: "a", type: "", source: patterned("a", 1) });
    storage.messages.get(messageId)!.data = Array.from({ length: 50 }, () => new Uint8Array(1000));
    drive.getState().items.push({ id: "f", name: "a", size: 50_000, folderPath: "/", modifiedAt: 0, parts: [{ messageId, size: 50_000 }] });
    drive.download("f");
    const [task] = drive.getState().downloads;
    drive.cancelDownload(task.id);
    await vi.waitFor(() => expect(saved[0]?.aborted).toBe(true));
    expect(drive.getState().downloads[0].status).toBe("cancelled");
    drive.clearFinished();
    expect(drive.getState().downloads).toEqual([]);
  });
});

describe("previews", () => {
  const picture = (name: string, type: string, preview: Uint8Array | null): LocalFile => ({
    name,
    type,
    size: 10,
    thumbnail: async () => preview,
    read: async (_, length) => new Uint8Array(length),
  });

  it("stores the preview with the first part and fetches it once", async () => {
    const storage = createMemoryStorage();
    const fetch = vi.spyOn(storage.files, "thumbnail");
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([picture("cat.jpg", "image/jpeg", new Uint8Array([9, 9]))], "/");
    await settled(drive);
    const [item] = drive.getState().items;
    expect([...(await drive.thumbnail(item))!]).toEqual([9, 9]);
    await drive.thumbnail(item);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks for none for other kinds of file, and uploads without one if making it fails", async () => {
    const storage = createMemoryStorage();
    const fetch = vi.spyOn(storage.files, "thumbnail");
    const { drive } = setup(storage);
    await drive.load();
    const broken: LocalFile = { ...picture("b.png", "image/png", null), thumbnail: () => Promise.reject(new Error("decode")) };
    drive.upload([picture("notes.txt", "text/plain", null), broken], "/");
    await settled(drive);
    expect(drive.getState().uploads.map((t) => t.status)).toEqual(["done", "done"]);
    const [notes, image] = drive.getState().items;
    expect(await drive.thumbnail(notes)).toBeNull();
    expect(await drive.thumbnail(image)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("RAW photos without a stored preview", () => {
  it("show the camera's JPEG from inside the file, in one read, fetched once", async () => {
    const jpeg = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9];
    // A TIFF whose one directory points at that JPEG, as RAW photos keep theirs.
    const bytes = new Uint8Array(64 + jpeg.length);
    const view = new DataView(bytes.buffer);
    bytes.set([0x49, 0x49]);
    view.setUint16(2, 42, true);
    view.setUint32(4, 8, true);
    view.setUint16(8, 2, true);
    [[0x201, 64], [0x202, jpeg.length]].forEach(([tag, value], i) => {
      view.setUint16(10 + i * 12, tag, true);
      view.setUint16(12 + i * 12, 4, true);
      view.setUint32(14 + i * 12, 1, true);
      view.setUint32(18 + i * 12, value, true);
    });
    bytes.set(jpeg, 64);
    const storage = createMemoryStorage();
    const download = vi.spyOn(storage.files, "downloadPart");
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([{ name: "DSC0001.ARW", type: "", size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }], "/");
    await settled(drive);
    const [item] = drive.getState().items;
    const before = download.mock.calls.length;
    expect([...(await drive.thumbnail(item))!]).toEqual(jpeg);
    // Telegram queues reads of large files: the directories and the JPEG come in one.
    expect(download.mock.calls.length).toBe(before + 1);
    await drive.thumbnail(item);
    expect(download.mock.calls.length).toBe(before + 1);
  });
});

describe("reading a range", () => {
  it("reads only the bytes asked for, across split parts", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 1000 });
    const reads = vi.spyOn(storage.files, "downloadPart");
    const { drive } = setup(storage);
    await drive.load();
    const file: LocalFile = {
      name: "clip.mp4",
      type: "video/mp4",
      size: 2500,
      read: async (offset, length) => Uint8Array.from({ length }, (_, i) => (offset + i) % 251),
    };
    drive.upload([file], "/");
    await settled(drive);
    const [item] = drive.getState().items;

    const bytes: number[] = [];
    for await (const chunk of drive.readRange(item, 900, 2100)) bytes.push(...chunk);
    expect(bytes).toHaveLength(1200);
    expect(bytes.every((byte, i) => byte === (900 + i) % 251)).toBe(true);
    // The first part from 900, all of the second, the third up to 100; nothing else.
    expect(reads.mock.calls.map(([, , range]) => range)).toEqual([
      { offset: 900, length: 100 },
      { offset: 0, length: 1000 },
      { offset: 0, length: 100 },
    ]);
  });
});

describe("trash, archive and delete", () => {
  async function withFiles(...names: string[]) {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    drive.upload(names.map((name) => localFile(name, 10)), "/");
    await settled(drive);
    const id = (name: string) => drive.getState().items.find((item) => item.name === name)!.id;
    return { drive, storage, id };
  }

  it("trashes, restores, archives and unarchives", async () => {
    const { drive, id } = await withFiles("a.txt");
    const a = id("a.txt");
    await drive.trash([a]);
    expect(drive.getState().items[0]).toMatchObject({ trashed: true, trashedAt: 1000 });
    await drive.restore([a]);
    expect(drive.getState().items[0].trashed).toBeUndefined();
    await drive.archive([a]);
    expect(drive.getState().items[0].archived).toBe(true);
    await drive.unarchive([a]);
    expect(drive.getState().items[0].archived).toBeUndefined();
  });

  it("writes nothing for files already in the wanted state", async () => {
    const { drive, storage, id } = await withFiles("a.txt");
    const before = storage.messages.size;
    await drive.restore([id("a.txt")]);
    expect(storage.messages.size).toBe(before);
  });

  it("deletes messages only when no copy still uses them", async () => {
    const { drive, storage, id } = await withFiles("a.txt", "b.txt");
    const a = id("a.txt");
    const aMessage = drive.getState().items.find((item) => item.id === a)!.parts![0].messageId;
    await drive.copy([a], "/Elsewhere");
    await drive.deleteForever([a]);
    expect(drive.getState().items.some((item) => item.id === a)).toBe(false);
    // The copy still points at it.
    expect(storage.messages.has(aMessage)).toBe(true);

    const copy = drive.getState().items.find((item) => item.folderPath === "/Elsewhere")!;
    await drive.trash([copy.id, id("b.txt")]);
    await drive.emptyTrash();
    expect(drive.getState().items).toEqual([]);
    expect([...storage.messages.values()].filter((m) => m.name)).toEqual([]);
  });
});

describe("downloading several files", () => {
  function folderSaver() {
    const saved: { name: string; bytes: number; closed: boolean }[] = [];
    let picks = 0;
    const saver: FileSaver = {
      maxBytes: null,
      create: async () => {
        throw new Error("should save into the folder");
      },
      async chooseFolder() {
        picks++;
        return {
          async create(name) {
            const file = { name, bytes: 0, closed: false };
            saved.push(file);
            return {
              write: async (chunk) => void (file.bytes += chunk.length),
              close: async () => void (file.closed = true),
              abort: async () => {},
            };
          },
        };
      },
    };
    return { saver, saved, picks: () => picks };
  }

  it("asks for a folder once and saves each file into it, renaming clashes", async () => {
    const storage = createMemoryStorage();
    const { saver, saved, picks } = folderSaver();
    let ids = 0;
    const drive = new DriveController(storage, { newId: () => `id-${++ids}`, now: () => 1000, saver });
    await drive.load();
    drive.upload([localFile("a.txt", 5), localFile("b.txt", 7)], "/");
    await settled(drive);
    await drive.copy([drive.getState().items[0].id], "/Other");
    const all = drive.getState().items.map((item) => item.id);

    await drive.downloadMany(all);
    expect(picks()).toBe(1);
    expect(saved.map((f) => f.name).sort()).toEqual(["a (1).txt", "a.txt", "b.txt"]);
    expect(saved.every((f) => f.closed)).toBe(true);
    expect(drive.getState().downloads.map((t) => t.status)).toEqual(["done", "done", "done"]);
  });

  it("does nothing when the folder dialog is closed", async () => {
    const storage = createMemoryStorage();
    const saver: FileSaver = { maxBytes: null, create: async () => { throw new Error(); }, chooseFolder: async () => { throw new SaveCancelled(); } };
    const drive = new DriveController(storage, { saver });
    await drive.load();
    drive.upload([localFile("a.txt", 5), localFile("b.txt", 7)], "/");
    await settled(drive);
    await drive.downloadMany(drive.getState().items.map((item) => item.id));
    expect(drive.getState().downloads).toEqual([]);
  });
});

describe("removing folders", () => {
  async function tree() {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    await drive.createFolder("/", "Photos");
    await drive.createFolder("/Photos", "Empty");
    drive.upload([localFile("a.jpg", 5)], "/Photos");
    drive.upload([localFile("b.jpg", 5)], "/Photos/2026");
    drive.upload([localFile("keep.txt", 5)], "/");
    await settled(drive);
    return { drive, storage };
  }
  const visibleFolders = (drive: DriveController) =>
    childFolders(drive.getState().items, drive.getState().folders, "/").map((f) => f.path);

  it("trashes everything inside, at any depth, and the folder goes", async () => {
    const { drive } = await tree();
    const removal = await drive.trashFolder("/Photos");
    expect(removal.ids).toHaveLength(2);
    const byName = (name: string) => drive.getState().items.find((item) => item.name === name)!;
    expect(byName("a.jpg").trashed).toBe(true);
    expect(byName("b.jpg").trashed).toBe(true);
    expect(byName("keep.txt").trashed).toBeUndefined();
    expect(visibleFolders(drive)).toEqual([]);
    // The name is free again.
    await expect(drive.createFolder("/", "Photos")).resolves.toBe("/Photos");
  });

  it("undoes, bringing back files and empty folders", async () => {
    const { drive } = await tree();
    const removal = await drive.archiveFolder("/Photos");
    expect(drive.getState().items.filter((item) => item.archived)).toHaveLength(2);
    await drive.undoFolder(removal);
    expect(drive.getState().items.some((item) => item.archived)).toBe(false);
    expect(drive.getState().folders.sort()).toEqual(["/Photos", "/Photos/Empty"]);
  });

  const trashList = (drive: DriveController, trashedDir?: string) =>
    listFiles(drive.getState().items, { section: "trash", folder: "/", query: "", trashedDir }).map((item) => item.name);

  it("lists a trashed folder in Trash as the folder, with its files inside it", async () => {
    const { drive, storage } = await tree();
    const loose = drive.getState().items.find((item) => item.name === "keep.txt")!;
    await drive.trash([loose.id]);
    await drive.trashFolder("/Photos");

    const [dir] = drive.getState().trashedFolders;
    expect(dir).toMatchObject({ path: "/Photos", name: "Photos", fileCount: 2, size: 10 });
    expect(drive.getState().trashedFolders).toHaveLength(1);
    expect(trashList(drive)).toEqual(["keep.txt"]);
    expect(trashList(drive, dir.id).sort()).toEqual(["a.jpg", "b.jpg"]);
    // Searching the trash still finds files in trashed folders.
    expect(listFiles(drive.getState().items, { section: "trash", folder: "/", query: "a.jpg" })).toHaveLength(1);

    // Another device reading the log sees the same.
    const other = new DriveController(storage);
    await other.load();
    expect(other.getState().trashedFolders.map((d) => [d.path, d.fileCount])).toEqual([["/Photos", 2]]);
  });

  it("restores a trashed folder whole, empty folders included", async () => {
    const { drive } = await tree();
    await drive.trashFolder("/Photos");
    const [dir] = drive.getState().trashedFolders;
    await drive.restoreFolder(dir.id);
    expect(drive.getState().trashedFolders).toEqual([]);
    expect(drive.getState().items.some((item) => item.trashed)).toBe(false);
    expect(drive.getState().folders.sort()).toEqual(["/Photos", "/Photos/Empty"]);
    expect(visibleFolders(drive)).toEqual(["/Photos"]);
  });

  it("undoing a trashed folder takes it out of Trash", async () => {
    const { drive } = await tree();
    const removal = await drive.trashFolder("/Photos");
    await drive.undoFolder(removal);
    expect(drive.getState().trashedFolders).toEqual([]);
    expect(drive.getState().folders.sort()).toEqual(["/Photos", "/Photos/Empty"]);
  });

  it("deletes a trashed folder for good, and empties folders with the rest of the trash", async () => {
    const { drive, storage } = await tree();
    await drive.trashFolder("/Photos");
    const [dir] = drive.getState().trashedFolders;
    const messages = storage.messages.size;
    await drive.deleteFolderForever(dir.id);
    expect(drive.getState().trashedFolders).toEqual([]);
    expect(drive.getState().items.map((item) => item.name)).toEqual(["keep.txt"]);
    expect(storage.messages.size).toBeLessThan(messages);

    await drive.createFolder("/", "Nothing");
    await drive.trashFolder("/Nothing");
    expect(drive.getState().trashedFolders.map((d) => [d.name, d.fileCount])).toEqual([["Nothing", 0]]);
    await drive.emptyTrash();
    expect(drive.getState().trashedFolders).toEqual([]);
  });

  it("removes an empty folder", async () => {
    const { drive } = setup();
    await drive.load();
    await drive.createFolder("/", "Nothing");
    const removal = await drive.trashFolder("/Nothing");
    expect(removal.ids).toEqual([]);
    expect(drive.getState().folders).toEqual([]);
  });
});

describe("sharing", () => {
  it("sends every part, saying when a file was renamed or split", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 10 });
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([localFile("big.bin", 25), localFile("a.txt", 5)], "/");
    await settled(drive);
    const byName = (name: string) => drive.getState().items.find((item) => item.name === name)!;
    await drive.rename(byName("a.txt").id, "b.txt");
    const [, alex] = await drive.recentChats();
    await drive.sendToChat([byName("big.bin").id, byName("b.txt").id], alex);
    expect(storage.sent.map(({ to, part }) => [to.title, part.name, part.index, part.count, part.renamed])).toEqual([
      ["Alex Rivera", "big.bin", 0, 3, false],
      ["Alex Rivera", "big.bin", 1, 3, false],
      ["Alex Rivera", "big.bin", 2, 3, false],
      ["Alex Rivera", "b.txt", 0, 1, true],
    ]);
  });

  it("lists files shared with the user apart from the drive, and keeps them on request", async () => {
    const data = new TextEncoder().encode("hello");
    const storage = createMemoryStorage({ inbox: [{ name: "note.txt", type: "text/plain", from: "Sam", sentAt: 5, data }] });
    const { drive } = setup(storage);
    await drive.load();
    await vi.waitFor(() => expect(drive.getState().shared.status).toBe("ready"));
    const [shared] = drive.getState().items;
    expect(shared).toMatchObject({ name: "note.txt", owner: "Sam", shared: true, size: 5 });
    expect(listFiles(drive.getState().items, { section: "shared", folder: "/", query: "" })).toHaveLength(1);
    expect(listFiles(drive.getState().items, { section: "my-files", folder: "/", query: "" })).toHaveLength(0);
    expect(totalBytes(drive.getState().items)).toBe(0);

    await drive.keepShared([shared.id], "/");
    const kept = drive.getState().items.find((item) => !item.shared)!;
    expect(kept).toMatchObject({ name: "note.txt", folderPath: "/", size: 5 });
    const bytes: number[] = [];
    for await (const chunk of drive.readRange(kept, 0, 5)) bytes.push(...chunk);
    expect(new TextDecoder().decode(Uint8Array.from(bytes))).toBe("hello");
  });
});

describe("folders from the device", () => {
  it("uploads a folder with its tree, empty folders included, adding to one that exists", async () => {
    const { drive } = setup();
    await drive.load();
    await drive.createFolder("/", "Work");
    await drive.createFolder("/Work", "Trip");
    await drive.uploadTree(
      [
        { file: localFile("a.jpg", 3), path: "Trip/a.jpg" },
        { file: localFile("b.jpg", 4), path: "Trip/Day 1/b.jpg" },
        { file: localFile("c.txt", 5), path: "Trip/Day 1/Notes/c.txt" },
      ],
      "/Work",
      ["Trip/Empty"]
    );
    // The folders are there before any file finishes.
    expect([...drive.getState().folders].sort()).toEqual(["/Work", "/Work/Trip", "/Work/Trip/Day 1", "/Work/Trip/Day 1/Notes", "/Work/Trip/Empty"]);
    await settled(drive);
    const where = Object.fromEntries(drive.getState().items.map((item) => [item.name, item.folderPath]));
    expect(where).toEqual({ "a.jpg": "/Work/Trip", "b.jpg": "/Work/Trip/Day 1", "c.txt": "/Work/Trip/Day 1/Notes" });
  });

  it("refuses a path with a folder that can't be named", async () => {
    const { drive } = setup();
    await drive.load();
    await expect(drive.uploadTree([{ file: localFile("x", 1), path: "Trip/../x" }], "/")).rejects.toBeInstanceOf(DriveActionError);
    expect(drive.getState().uploads).toEqual([]);
  });
});

describe("sharing folders", () => {
  it("sends every file in a folder and its folders, each with its place in it", async () => {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    await drive.uploadTree(
      [
        { file: localFile("a.jpg", 3), path: "Trip/a.jpg" },
        { file: localFile("b.jpg", 4), path: "Trip/Day 1/b.jpg" },
        { file: localFile("hidden.txt", 1), path: "Trip/hidden.txt" },
      ],
      "/Work"
    );
    drive.upload([localFile("outside.txt", 2)], "/Work");
    await settled(drive);
    const hidden = drive.getState().items.find((item) => item.name === "hidden.txt")!;
    await drive.archive([hidden.id]);
    const [, alex] = await drive.recentChats();

    await drive.sendFolderToChat("/Work/Trip", alex);
    expect(storage.sent.map(({ part }) => [part.name, part.folder])).toEqual([
      ["a.jpg", "Trip"],
      ["b.jpg", "Trip/Day 1"],
    ]);
    await drive.createFolder("/", "Empty");
    await expect(drive.sendFolderToChat("/Empty", alex)).rejects.toThrow("no files");
  });

  it("puts files received with a folder back into it when kept", async () => {
    const data = new TextEncoder().encode("hi");
    const storage = createMemoryStorage({
      inbox: [{ name: "b.jpg", type: "image/jpeg", from: "Sam", sentAt: 5, data, folder: "Trip/Day 1" }],
    });
    const { drive } = setup(storage);
    await drive.load();
    await vi.waitFor(() => expect(drive.getState().shared.status).toBe("ready"));
    const [shared] = drive.getState().items;
    expect(shared).toMatchObject({ name: "b.jpg", sharedFolder: "Trip/Day 1", folderPath: "/" });
    await drive.keepShared([shared.id], "/Inbox");
    expect(drive.getState().items.find((item) => !item.shared)).toMatchObject({ name: "b.jpg", folderPath: "/Inbox/Trip/Day 1" });

    const [, alex] = await drive.recentChats();
    await drive.sendToChat([shared.id], alex);
    expect(storage.sent.map(({ part }) => [part.name, part.folder])).toEqual([["b.jpg", "Trip/Day 1"]]);
  });
});

describe("shared by me", () => {
  it("lists what was sent, by chat, and unshares files or a whole chat", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 10 });
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([localFile("big.bin", 25), localFile("a.txt", 5)], "/");
    await settled(drive);
    const byName = (name: string) => drive.getState().items.find((item) => item.name === name)!;
    const [saved, alex, sam] = await drive.recentChats();
    await drive.sendToChat([byName("big.bin").id, byName("a.txt").id], alex);
    await drive.sendToChat([byName("a.txt").id], sam);
    await drive.sendToChat([byName("a.txt").id], saved);
    await vi.waitFor(() => expect(drive.getState().sent).toHaveLength(4));

    const sent = drive.getState().sent;
    expect(sent.map((f) => [f.name, f.sentTo?.title, f.size]).sort()).toEqual([
      ["a.txt", "Alex Rivera", 5],
      ["a.txt", "Sam Chen", 5],
      ["a.txt", "Saved Messages", 5],
      ["big.bin", "Alex Rivera", 25],
    ]);
    // Kept apart from the drive and from what others sent.
    expect(drive.getState().items.some((item) => item.sentTo)).toBe(false);
    // Readable, like the original.
    const big = sent.find((f) => f.name === "big.bin")!;
    expect(big.parts).toHaveLength(3);

    await drive.unshare([sent.find((f) => f.sentTo?.title === "Sam Chen")!.id]);
    expect(drive.getState().sent.map((f) => f.sentTo?.title)).not.toContain("Sam Chen");
    await drive.unshareChat(alex.id);
    expect(drive.getState().sent.map((f) => f.sentTo?.title)).toEqual(["Saved Messages"]);

    // And it stays that way when looked up again.
    await drive.loadShared();
    expect(drive.getState().sent.map((f) => f.sentTo?.title)).toEqual(["Saved Messages"]);
  });
});

describe("pausing downloads", () => {
  /** A slow drive holding one 50 KB file whose byte i is i % 251, in 1 KB chunks. */
  async function slowFile() {
    const storage = createMemoryStorage({ bytesPerSecond: 200_000 });
    const written: number[] = [];
    const sink = { closed: false, aborted: false };
    const saver: FileSaver = {
      maxBytes: null,
      create: async () => ({
        write: async (chunk) => void chunk.forEach((byte) => written.push(byte)),
        close: async () => void (sink.closed = true),
        abort: async () => void (sink.aborted = true),
      }),
    };
    const drive = new DriveController(storage, { saver });
    await drive.load();
    const messageId = await storage.files.uploadPart({ name: "a", type: "", source: { size: 1, read: async () => new Uint8Array(1) } });
    storage.messages.get(messageId)!.data = Array.from({ length: 50 }, (_, c) => Uint8Array.from({ length: 1000 }, (_, i) => (c * 1000 + i) % 251));
    drive.getState().items.push({ id: "f", name: "a.bin", size: 50_000, folderPath: "/", modifiedAt: 0, parts: [{ messageId, size: 50_000 }] });
    const reads = vi.spyOn(storage.files, "downloadPart");
    return { drive, written, sink, reads };
  }

  it("carries on from where it stopped, into the same file", async () => {
    const { drive, written, sink, reads } = await slowFile();
    drive.download("f");
    const [task] = drive.getState().downloads;
    await vi.waitFor(() => expect(drive.getState().downloads[0].receivedBytes).toBeGreaterThan(5000));
    drive.pauseDownload(task.id);
    await vi.waitFor(() => expect(written.length).toBe(drive.getState().downloads[0].receivedBytes));
    const stoppedAt = written.length;
    expect(drive.getState().downloads[0].status).toBe("paused");
    expect(sink.aborted).toBe(false);

    drive.resumeDownload(task.id);
    await vi.waitFor(() => expect(drive.getState().downloads[0].status).toBe("done"), { timeout: 3000 });
    expect(reads.mock.calls.at(-1)?.[2]).toEqual({ offset: stoppedAt, length: 50_000 - stoppedAt });
    expect(written).toHaveLength(50_000);
    expect(written.every((byte, i) => byte === i % 251)).toBe(true);
    expect(sink.closed).toBe(true);
  });

  it("discards the file when a paused download is cancelled", async () => {
    const { drive, sink } = await slowFile();
    drive.download("f");
    const [task] = drive.getState().downloads;
    await vi.waitFor(() => expect(drive.getState().downloads[0].receivedBytes).toBeGreaterThan(0));
    drive.pauseDownload(task.id);
    await vi.waitFor(() => expect(drive.getState().downloads[0].status).toBe("paused"));
    drive.cancelDownload(task.id);
    await vi.waitFor(() => expect(sink.aborted).toBe(true));
    expect(drive.getState().downloads[0].status).toBe("cancelled");
  });
});

describe("starring", () => {
  it("stars and unstars, lists starred files, and copies don't inherit the star", async () => {
    const storage = createMemoryStorage();
    const { drive } = setup(storage);
    await drive.load();
    drive.upload([localFile("a.txt", 5), localFile("b.txt", 5)], "/");
    await settled(drive);
    const [a, b] = drive.getState().items;
    await drive.star([a.id, b.id]);
    expect(listFiles(drive.getState().items, { section: "starred", folder: "/", query: "" })).toHaveLength(2);

    const before = storage.messages.size;
    await drive.star([a.id]);
    expect(storage.messages.size).toBe(before);

    await drive.copy([a.id], "/Copies");
    const copy = drive.getState().items.find((item) => item.folderPath === "/Copies")!;
    expect(copy.starred).toBeUndefined();

    await drive.unstar([b.id]);
    expect(listFiles(drive.getState().items, { section: "starred", folder: "/", query: "" }).map((i) => i.name)).toEqual(["a.txt"]);
  });
});
