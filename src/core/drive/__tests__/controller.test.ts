import { describe, expect, it, vi } from "vitest";
import { createMemoryStorage } from "@/adapters/memory/memoryStorage";
import { AuthError } from "../../ports/telegramAuth";
import type { LocalFile, StorageChannel } from "../../ports/storage";
import { encodeEntry } from "../catalog";
import { DriveController, partName, sliceSource, splitIntoParts } from "../controller";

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

function setup(storage: StorageChannel = createMemoryStorage()) {
  let ids = 0;
  const drive = new DriveController(storage, { newId: () => `id-${++ids}`, now: () => 1000 });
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

  it("uploads one file at a time, in order", async () => {
    const { drive, storage } = setup();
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

  it("deletes stored parts when a later part fails, and can retry", async () => {
    const storage = createMemoryStorage({ maxPartBytes: 4 });
    const real = storage.files.uploadPart;
    vi.spyOn(storage.files, "uploadPart")
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new AuthError("network"));
    const { drive } = setup(storage);
    drive.upload([localFile("big.bin", 10)], "/");
    await settled(drive);
    expect(drive.getState().uploads[0]).toMatchObject({ status: "failed", error: "Lost the connection to Telegram." });
    expect(storage.messages.size).toBe(0);
    expect(drive.getState().items).toEqual([]);

    drive.retry("id-1");
    await settled(drive);
    expect(drive.getState().uploads[0].status).toBe("done");
    expect(drive.getState().items).toHaveLength(1);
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
    expect(storage.messages.size).toBe(0);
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
