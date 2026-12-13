/**
 * Runs the storage adapter against a stand-in client, using the library's real
 * request and response types. Nothing here contacts Telegram.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, helpers, type TelegramClient } from "teleproto";
import type { ByteSource } from "@/core/ports/storage";
import type { ResumeStore } from "@/core/ports/resumeStore";
import {
  createTeleprotoStorage,
  MAX_FILE_PARTS,
  sentMessageId,
  ChunkSlots,
  SPEED_PROFILES,
  transferPool,
  UPLOAD_PART_BYTES,
} from "../teleprotoStorage";

const CHANNEL_ID = "777";
const KB = 1024;

const channel = () =>
  new Api.Channel({
    id: helpers.returnBigInt(777),
    accessHash: helpers.returnBigInt(99),
    title: "CloudGram Storage",
    creator: true,
    broadcast: true,
    photo: new Api.ChatPhotoEmpty(),
    date: 0,
  });

const telegramError = (errorMessage: string, seconds?: number) =>
  Object.assign(new Error(errorMessage), { errorMessage, seconds });

/** Echoes a sent message's random id back with message id `id`. */
const sentAs = (id: number, request: any) =>
  new Api.Updates({
    updates: [new Api.UpdateMessageID({ id, randomId: request.randomId })],
    users: [],
    chats: [],
    date: 0,
    seq: 0,
  });

function setup(invoke: (request: any) => unknown = () => true, resume?: ResumeStore) {
  const requests: any[] = [];
  const transfers: { kind: string; dcId: number }[] = [];
  const client = {
    invoke: vi.fn(async (request: any) => {
      requests.push(request);
      return invoke(request);
    }),
    session: { dcId: 2 },
    // The library's upload connections.
    _files: {
      run: vi.fn(async (kind: string, dcId: number, build: () => any) => {
        transfers.push({ kind, dcId });
        const request = build();
        requests.push(request);
        return invoke(request);
      }),
      sessionCount: vi.fn(() => transferPool.upload.sessions ?? 4),
    },
    getDialogs: vi.fn(async () => [{ entity: channel() }]),
  };
  const sleep = vi.fn(async () => {});
  const storage = createTeleprotoStorage(async () => client as unknown as TelegramClient, CHANNEL_ID, { sleep, resume });
  return { storage, client, requests, sleep, transfers };
}

function source(size: number): ByteSource & { reads: [number, number][] } {
  const reads: [number, number][] = [];
  return {
    size,
    reads,
    read: async (offset, length) => {
      reads.push([offset, length]);
      return new Uint8Array(length).fill(offset / UPLOAD_PART_BYTES);
    },
  };
}

const respond = (request: any) => (request instanceof Api.messages.SendMedia ? sentAs(41, request) : true);

describe("uploading a part", () => {
  it("sends a small file in parts, then posts it as a document", async () => {
    const { storage, requests } = setup(respond);
    const progress: number[] = [];
    const id = await storage.files.uploadPart({
      name: "notes.txt",
      type: "text/plain",
      source: source(1200 * KB),
      onProgress: (sent) => progress.push(sent),
    });
    expect(id).toBe(41);

    const parts = requests.filter((r) => r instanceof Api.upload.SaveFilePart);
    expect(parts.map((p) => p.filePart).sort()).toEqual([0, 1, 2]);
    expect(parts.map((p) => p.bytes.length).sort((a, b) => a - b)).toEqual([176 * KB, 512 * KB, 512 * KB]);
    expect(new Set(parts.map((p) => String(p.fileId))).size).toBe(1);
    expect(progress.at(-1)).toBe(1200 * KB);

    const send = requests.at(-1);
    expect(send).toBeInstanceOf(Api.messages.SendMedia);
    expect(send.peer).toMatchObject({ className: "InputPeerChannel" });
    expect(String(send.peer.accessHash)).toBe("99");
    expect(send.media).toMatchObject({ forceFile: true, mimeType: "text/plain" });
    expect(send.media.file).toBeInstanceOf(Api.InputFile);
    expect(send.media.file).toMatchObject({ parts: 3, name: "notes.txt" });
    expect(send.media.attributes[0]).toMatchObject({ fileName: "notes.txt" });
  });

  it("uses big-file parts above 10 MB and reads only one part at a time", async () => {
    const { storage, requests } = setup(respond);
    const file = source(11 * 1024 * KB);
    await storage.files.uploadPart({ name: "big.bin", type: "", source: file });
    const parts = requests.filter((r) => r instanceof Api.upload.SaveBigFilePart);
    expect(parts).toHaveLength(22);
    expect(parts.every((p) => p.fileTotalParts === 22)).toBe(true);
    expect(file.reads.every(([, length]) => length <= UPLOAD_PART_BYTES)).toBe(true);
    const send = requests.at(-1);
    expect(send.media.file).toBeInstanceOf(Api.InputFileBig);
    expect(send.media.mimeType).toBe("application/octet-stream");
  });

  it("refuses parts larger than one message can hold", async () => {
    const { storage } = setup(respond);
    await expect(
      storage.files.uploadPart({ name: "x", type: "", source: source(UPLOAD_PART_BYTES * MAX_FILE_PARTS + 1) })
    ).rejects.toThrow();
  });

  it("sends chunks over the upload connections of the home data center", async () => {
    const { storage, client, transfers } = setup(respond);
    await storage.files.uploadPart({ name: "a", type: "", source: source(1200 * KB) });
    expect(transfers).toEqual(Array(3).fill({ kind: "upload", dcId: 2 }));
    // Only the message itself goes over the main connection.
    expect(client.invoke.mock.calls.map(([r]) => r.className)).toEqual(["messages.SendMedia"]);
  });

  /** Counts chunks in flight at once. */
  function measured() {
    const env = setup(respond);
    const flight = { now: 0, peak: 0 };
    env.client._files.run.mockImplementation(async (_kind: string, _dc: number, build: () => any) => {
      build();
      flight.peak = Math.max(flight.peak, ++flight.now);
      await new Promise((r) => setTimeout(r));
      flight.now--;
      return true;
    });
    return { ...env, flight };
  }

  it("keeps 8 chunks in flight at the standard speed", async () => {
    const { storage, flight } = measured();
    await storage.files.uploadPart({ name: "a", type: "", source: source(20 * 1024 * KB) });
    expect(flight.peak).toBe(SPEED_PROFILES.standard.chunksInFlight);
  });

  it("shares that limit between uploads running at once", async () => {
    const { storage, flight } = measured();
    await Promise.all([
      storage.files.uploadPart({ name: "a", type: "", source: source(20 * 1024 * KB) }),
      storage.files.uploadPart({ name: "b", type: "", source: source(20 * 1024 * KB) }),
    ]);
    expect(flight.peak).toBe(8);
  });

  it("uses more connections and chunks at higher speeds, and reports them", async () => {
    const { storage, flight } = measured();
    storage.files.setSpeed!("max");
    expect(transferPool.upload.sessions).toBe(16);
    await storage.files.uploadPart({ name: "a", type: "", source: source(20 * 1024 * KB) });
    expect(flight.peak).toBe(32);
    expect(storage.files.stats!()).toMatchObject({ speed: "max", chunkLimit: 32, connections: 16, chunksInFlight: 0 });
    expect(storage.files.stats!().chunkMs).toEqual(expect.any(Number));
    storage.files.setSpeed!("standard");
    expect(transferPool.upload.sessions).toBeUndefined();
  });

  it("waits out a short rate limit when posting the message", async () => {
    let failed = false;
    const { storage, sleep, requests } = setup((request) => {
      if (request instanceof Api.messages.SendMedia && !failed) {
        failed = true;
        throw telegramError("FLOOD_WAIT_3", 3);
      }
      return respond(request);
    });
    await storage.files.uploadPart({ name: "a", type: "", source: source(10) });
    expect(sleep).toHaveBeenCalledWith(4000, undefined);
    expect(requests.filter((r) => r instanceof Api.messages.SendMedia)).toHaveLength(2);
  });

  it("reports a long rate limit instead of waiting", async () => {
    const { storage, sleep } = setup(() => {
      throw telegramError("FLOOD_WAIT_600", 600);
    });
    await expect(storage.files.uploadPart({ name: "a", type: "", source: source(10) })).rejects.toMatchObject({
      code: "wait",
      waitSeconds: 600,
    });
    expect(sleep).not.toHaveBeenCalled();
  });

  it("stops sending parts once cancelled", async () => {
    const abort = new AbortController();
    const { storage, requests } = setup((request) => {
      if (request instanceof Api.upload.SaveFilePart && request.filePart === 1) abort.abort(new Error("cancelled"));
      return respond(request);
    });
    await expect(
      storage.files.uploadPart({ name: "a", type: "", source: source(5 * 1024 * KB), signal: abort.signal })
    ).rejects.toThrow("cancelled");
    expect(requests.filter((r) => r instanceof Api.upload.SaveFilePart).length).toBeLessThan(10);
    expect(requests.some((r) => r instanceof Api.messages.SendMedia)).toBe(false);
  });
});

afterEach(() => {
  transferPool.upload.sessions = undefined;
});

describe("ChunkSlots", () => {
  it("makes callers wait for a free slot", async () => {
    const slots = new ChunkSlots(1);
    await slots.acquire();
    let second = false;
    const waiting = slots.acquire().then(() => (second = true));
    await Promise.resolve();
    expect(second).toBe(false);
    slots.release();
    await waiting;
    expect(slots.active).toBe(1);
  });

  it("lets waiters in when the limit rises", async () => {
    const slots = new ChunkSlots(1);
    await slots.acquire();
    const waiting = slots.acquire();
    slots.setLimit(2);
    await waiting;
    expect(slots.active).toBe(2);
  });

  it("stops waiting when aborted, without taking a slot", async () => {
    const slots = new ChunkSlots(1);
    await slots.acquire();
    const abort = new AbortController();
    const waiting = slots.acquire(abort.signal);
    abort.abort(new Error("paused"));
    await expect(waiting).rejects.toThrow("paused");
    slots.release();
    expect(slots.active).toBe(0);
  });
});

describe("resuming a part", () => {
  it("sends only the chunks an earlier attempt did not, with the same file id", async () => {
    const abort = new AbortController();
    const { storage, requests } = setup((request) => {
      if (request instanceof Api.upload.SaveBigFilePart && request.filePart === 10) {
        abort.abort(new Error("paused"));
      }
      return respond(request);
    });
    const file = source(11 * 1024 * KB);
    await expect(
      storage.files.uploadPart({ name: "big", type: "", source: file, resumeKey: "k", signal: abort.signal })
    ).rejects.toThrow("paused");
    const first = requests.filter((r) => r instanceof Api.upload.SaveBigFilePart);
    const firstIds = new Set(first.map((r) => r.filePart));

    const progress: number[] = [];
    requests.length = 0;
    await storage.files.uploadPart({ name: "big", type: "", source: file, resumeKey: "k", onProgress: (s) => progress.push(s) });
    const second = requests.filter((r) => r instanceof Api.upload.SaveBigFilePart);
    expect(new Set(second.map((r) => String(r.fileId)))).toEqual(new Set([String(first[0].fileId)]));
    // Chunks Telegram confirmed are not sent again; together they make the whole part.
    const missing = Array.from({ length: 22 }, (_, i) => i).filter((i) => !firstIds.has(i));
    expect(second.map((r) => r.filePart).sort((a, b) => a - b)).toEqual(missing);
    expect(missing.length).toBeGreaterThan(0);
    expect(progress[0]).toBeGreaterThan(0);
    expect(progress.at(-1)).toBe(11 * 1024 * KB);
  });

  it("carries on after a restart, from the chunks it noted down", async () => {
    const kept = new Map<string, unknown>();
    const resume: ResumeStore = {
      get: <T,>(key: string) => kept.get(key) as T | undefined,
      set: (key, value) => void kept.set(key, JSON.parse(JSON.stringify(value))),
      delete: (key) => void kept.delete(key),
      clear: () => kept.clear(),
    };
    const abort = new AbortController();
    const before = setup((request) => {
      if (request instanceof Api.upload.SaveBigFilePart && request.filePart === 10) abort.abort(new Error("closed"));
      return respond(request);
    }, resume);
    const file = source(11 * 1024 * KB);
    await expect(
      before.storage.files.uploadPart({ name: "big", type: "", source: file, resumeKey: "k", signal: abort.signal })
    ).rejects.toThrow("closed");
    const first = before.requests.filter((r) => r instanceof Api.upload.SaveBigFilePart);
    const firstIds = new Set(first.map((r) => r.filePart));
    expect(kept.has("chunks:k")).toBe(true);

    // A new page: nothing in memory, only what was noted down.
    const after = setup(respond, resume);
    await after.storage.files.uploadPart({ name: "big", type: "", source: file, resumeKey: "k" });
    const second = after.requests.filter((r) => r instanceof Api.upload.SaveBigFilePart);
    expect(new Set(second.map((r) => String(r.fileId)))).toEqual(new Set([String(first[0].fileId)]));
    expect(second.every((r) => !firstIds.has(r.filePart))).toBe(true);
    expect(kept.has("chunks:k")).toBe(false);
  });

  it("starts over when the same key comes with a different size", async () => {
    const { storage, requests } = setup(respond);
    await storage.files.uploadPart({ name: "a", type: "", source: source(10), resumeKey: "k" });
    await storage.files.uploadPart({ name: "a", type: "", source: source(20), resumeKey: "k" });
    const parts = requests.filter((r) => r instanceof Api.upload.SaveFilePart);
    expect(parts).toHaveLength(2);
    expect(String(parts[0].fileId)).not.toBe(String(parts[1].fileId));
  });

  it("resends every chunk once if Telegram dropped them", async () => {
    let sends = 0;
    const { storage, requests } = setup((request) => {
      if (request instanceof Api.messages.SendMedia && sends++ === 0) throw telegramError("FILE_PART_1_MISSING");
      return respond(request);
    });
    expect(await storage.files.uploadPart({ name: "a", type: "", source: source(1200 * KB) })).toBe(41);
    expect(requests.filter((r) => r instanceof Api.upload.SaveFilePart)).toHaveLength(6);
    expect(requests.filter((r) => r instanceof Api.messages.SendMedia)).toHaveLength(2);
  });
});

describe("the catalog log", () => {
  it("appends plain text without formatting or link previews", async () => {
    const { storage, requests } = setup((request) => sentAs(12, request));
    const text = 'cloudgram/1 {"name":"*not bold*_x_"}';
    expect(await storage.log.append(text)).toBe(12);
    expect(requests[0]).toBeInstanceOf(Api.messages.SendMessage);
    expect(requests[0]).toMatchObject({ message: text, noWebpage: true, silent: true });
  });

  it("reads newer text messages oldest first, across pages", async () => {
    const message = (id: number, text: string, media = false) =>
      new Api.Message({
        id,
        peerId: new Api.PeerChannel({ channelId: helpers.returnBigInt(777) }),
        date: 0,
        message: text,
        media: media ? new Api.MessageMediaDocument({}) : undefined,
      });
    const pages: Record<number, Api.Message[]> = {
      0: [message(205, "e5"), ...Array.from({ length: 99 }, (_, i) => message(204 - i, i === 0 ? "e4" : "", true))],
      106: [message(105, "e3"), message(104, "e2")],
      104: [],
    };
    const { storage, requests } = setup((request) => {
      return new Api.messages.ChannelMessages({
        pts: 0,
        count: 0,
        messages: pages[request.offsetId],
        chats: [],
        users: [],
        topics: [],
      });
    });
    const seen = [];
    for await (const entry of storage.log.readAfter(100)) seen.push(entry);
    expect(seen).toEqual([
      { messageId: 104, text: "e2" },
      { messageId: 105, text: "e3" },
      { messageId: 205, text: "e5" },
    ]);
    expect(requests.every((r) => r.minId === 100)).toBe(true);
  });
});

describe("downloading a part", () => {
  const documentMessage = (id: number) =>
    new Api.Message({
      id,
      peerId: new Api.PeerChannel({ channelId: helpers.returnBigInt(777) }),
      date: 0,
      message: "",
      media: new Api.MessageMediaDocument({}),
    });

  it("fetches the message afresh and streams its file in order", async () => {
    const { storage, client, requests } = setup((request) =>
      request instanceof Api.channels.GetMessages
        ? new Api.messages.ChannelMessages({ pts: 0, count: 1, messages: [documentMessage(41)], topics: [], chats: [], users: [] })
        : true
    );
    const iterDownload = vi.fn(async function* (_media: unknown, params: { requestSize?: number }) {
      expect(params.requestSize).toBe(UPLOAD_PART_BYTES);
      yield Buffer.from([1, 2]);
      yield Buffer.from([3]);
    });
    Object.assign(client, { iterDownload });

    const chunks: number[][] = [];
    for await (const chunk of storage.files.downloadPart(41)) chunks.push([...chunk]);
    expect(chunks).toEqual([[1, 2], [3]]);
    const get = requests.find((r) => r instanceof Api.channels.GetMessages) as any;
    expect(get.id[0]).toMatchObject({ id: 41 });
    expect(String(get.channel.accessHash)).toBe("99");
    expect(iterDownload.mock.calls[0][0]).toBeInstanceOf(Api.MessageMediaDocument);
  });

  it("reads just a range, trimming the last chunk", async () => {
    const { storage, client } = setup((request) =>
      request instanceof Api.channels.GetMessages
        ? new Api.messages.ChannelMessages({ pts: 0, count: 1, messages: [documentMessage(41)], topics: [], chats: [], users: [] })
        : true
    );
    const iterDownload = vi.fn(async function* (_media: unknown, _params: unknown) {
      yield Buffer.from([1, 2, 3, 4]);
      yield Buffer.from([5, 6, 7, 8]);
    });
    Object.assign(client, { iterDownload });
    const chunks: number[][] = [];
    for await (const chunk of storage.files.downloadPart(41, undefined, { offset: 100, length: 6 })) chunks.push([...chunk]);
    expect(chunks).toEqual([[1, 2, 3, 4], [5, 6]]);
    expect(iterDownload.mock.calls[0][1]).toMatchObject({ offset: 100, limit: 6 });
  });

  it("looks the message up again once when its file reference expired", async () => {
    const { storage, client, requests } = setup((request) =>
      request instanceof Api.channels.GetMessages
        ? new Api.messages.ChannelMessages({ pts: 0, count: 1, messages: [documentMessage(41)], topics: [], chats: [], users: [] })
        : true
    );
    let calls = 0;
    Object.assign(client, {
      iterDownload: vi.fn(async function* () {
        if (calls++ === 0) throw telegramError("FILE_REFERENCE_EXPIRED");
        yield Buffer.from([9]);
      }),
    });
    const chunks: number[][] = [];
    for await (const chunk of storage.files.downloadPart(41)) chunks.push([...chunk]);
    expect(chunks).toEqual([[9]]);
    expect(requests.filter((r) => r instanceof Api.channels.GetMessages)).toHaveLength(2);
  });

  it("fails when the message holds no file", async () => {
    const { storage } = setup(() => new Api.messages.ChannelMessages({ pts: 0, count: 0, messages: [], topics: [], chats: [], users: [] }));
    const read = async () => {
      for await (const _ of storage.files.downloadPart(5)) void _;
    };
    await expect(read()).rejects.toThrow("holds no file");
  });
});

describe("previews", () => {
  it("uploads the preview as its own file and attaches it to the document", async () => {
    const { storage, requests } = setup(respond);
    await storage.files.uploadPart({ name: "cat.jpg", type: "image/jpeg", source: source(100 * KB), thumbnail: new Uint8Array([1, 2, 3]) });
    const send = requests.find((r) => r instanceof Api.messages.SendMedia) as any;
    expect(send.media.thumb).toBeInstanceOf(Api.InputFile);
    const thumbPart = requests.find((r) => r instanceof Api.upload.SaveFilePart && String(r.fileId) === String(send.media.thumb.id));
    expect([...thumbPart.bytes]).toEqual([1, 2, 3]);
  });

  it("looks up messages in one request and downloads the largest preview", async () => {
    const document = (id: number) =>
      new Api.Document({
        id: helpers.returnBigInt(id),
        accessHash: helpers.returnBigInt(5),
        fileReference: Buffer.from([7]),
        date: 0,
        mimeType: "image/jpeg",
        size: helpers.returnBigInt(10),
        dcId: 4,
        attributes: [],
        thumbs: [new Api.PhotoSize({ type: "s", w: 90, h: 90, size: 1 }), new Api.PhotoSize({ type: "m", w: 320, h: 240, size: 2 })],
      });
    const message = (id: number) =>
      new Api.Message({
        id,
        peerId: new Api.PeerChannel({ channelId: helpers.returnBigInt(777) }),
        date: 0,
        message: "",
        media: new Api.MessageMediaDocument({ document: document(id) }),
      });
    const { storage, client, requests } = setup((request) =>
      request instanceof Api.channels.GetMessages
        ? new Api.messages.ChannelMessages({ pts: 0, count: 2, messages: request.id.map((i: any) => message(i.id)), topics: [], chats: [], users: [] })
        : true
    );
    const downloadFile = vi.fn(async () => Buffer.from([4, 2]));
    Object.assign(client, { downloadFile });

    const [a, b] = await Promise.all([storage.files.thumbnail!(10), storage.files.thumbnail!(11)]);
    expect([...a!]).toEqual([4, 2]);
    expect([...b!]).toEqual([4, 2]);
    expect(requests.filter((r) => r instanceof Api.channels.GetMessages)).toHaveLength(1);
    const [location, params] = downloadFile.mock.calls[0] as unknown as [Api.InputDocumentFileLocation, { dcId: number }];
    expect(location.thumbSize).toBe("m");
    expect(params.dcId).toBe(4);
  });

  it("has none for a message without a document", async () => {
    const { storage } = setup(() => new Api.messages.ChannelMessages({ pts: 0, count: 0, messages: [], topics: [], chats: [], users: [] }));
    expect(await storage.files.thumbnail!(3)).toBeNull();
  });
});

describe("sending to chats", () => {
  const user = (id: number, firstName: string, extra: Record<string, unknown> = {}) =>
    new Api.User({ id: helpers.returnBigInt(id), accessHash: helpers.returnBigInt(id * 10), firstName, ...extra });
  const doc = (id: number, fileName = "clip.mp4") =>
    new Api.Document({
      id: helpers.returnBigInt(id),
      accessHash: helpers.returnBigInt(3),
      fileReference: Buffer.from([1]),
      date: 0,
      mimeType: "video/mp4",
      size: helpers.returnBigInt(100),
      dcId: 2,
      attributes: [new Api.DocumentAttributeFilename({ fileName })],
    });
  const fileMessage = (id: number, caption = "", fromUser = 0) =>
    new Api.Message({
      id,
      peerId: fromUser ? new Api.PeerUser({ userId: helpers.returnBigInt(fromUser) }) : new Api.PeerChannel({ channelId: helpers.returnBigInt(777) }),
      fromId: fromUser ? new Api.PeerUser({ userId: helpers.returnBigInt(fromUser) }) : undefined,
      date: 100,
      message: caption,
      media: new Api.MessageMediaDocument({ document: doc(id) }),
    });

  it("posts stored documents again with the tag, labelling split and renamed files", async () => {
    let sent = 50;
    const { storage, requests } = setup((request) => {
      if (request instanceof Api.contacts.ResolvePhone) {
        return new Api.contacts.ResolvedPeer({ peer: new Api.PeerUser({ userId: helpers.returnBigInt(9) }), users: [user(9, "Alex")], chats: [] });
      }
      if (request instanceof Api.channels.GetMessages) {
        return new Api.messages.ChannelMessages({ pts: 0, count: 2, messages: request.id.map((i: any) => fileMessage(i.id)), topics: [], chats: [], users: [] });
      }
      if (request instanceof Api.messages.SendMedia) return sentAs(sent++, request);
      return true;
    });
    const [alex] = await storage.chats!.search("+1 (555) 010-9999");
    expect(alex).toMatchObject({ title: "Alex", kind: "user" });
    expect((requests.find((r) => r instanceof Api.contacts.ResolvePhone) as any).phone).toBe("15550109999");

    await storage.chats!.send(alex, [
      { messageId: 3, name: "movie.mkv", renamed: false, index: 0, count: 2 },
      { messageId: 4, name: "movie.mkv", renamed: false, index: 1, count: 2 },
      { messageId: 5, name: "clip.mp4", renamed: false, index: 0, count: 1 },
    ]);
    const sends = requests.filter((r) => r instanceof Api.messages.SendMedia) as any[];
    expect(sends.map((r) => r.message)).toEqual(["movie.mkv · part 1 of 2\n#CloudGram", "movie.mkv · part 2 of 2\n#CloudGram", "#CloudGram"]);
    expect(sends[0].peer).toMatchObject({ className: "InputPeerUser" });
    expect(sends[0].media.id).toMatchObject({ className: "InputDocument" });
  });

  it("finds files others sent, joining complete split files and skipping incomplete ones", async () => {
    const { storage } = setup((request) =>
      request instanceof Api.messages.SearchGlobal
        ? new Api.messages.Messages({
            messages: [
              fileMessage(13, "#CloudGram", 9),
              fileMessage(12, "movie.mkv · part 2 of 2\n#CloudGram", 9),
              fileMessage(11, "movie.mkv · part 1 of 2\n#CloudGram", 9),
              fileMessage(10, "lost.bin · part 1 of 3\n#CloudGram", 9),
            ],
            topics: [],
            chats: [],
            users: [user(9, "Alex", { lastName: "Rivera" })],
          })
        : true
    );
    const files = await storage.chats!.received();
    expect(files.map((f) => [f.name, f.from, f.parts.length, f.size])).toEqual([
      ["movie.mkv", "Alex Rivera", 2, 200],
      ["clip.mp4", "Alex Rivera", 1, 100],
    ]);
    expect(files[0].parts.every((p) => p.messageId < 0)).toBe(true);
  });
});

describe("sending folders", () => {
  const doc = (id: number) =>
    new Api.Document({
      id: helpers.returnBigInt(id),
      accessHash: helpers.returnBigInt(3),
      fileReference: Buffer.from([1]),
      date: 0,
      mimeType: "image/jpeg",
      size: helpers.returnBigInt(100),
      dcId: 2,
      attributes: [new Api.DocumentAttributeFilename({ fileName: "stored.jpg" })],
    });
  const fileMessage = (id: number, caption: string) =>
    new Api.Message({
      id,
      peerId: new Api.PeerUser({ userId: helpers.returnBigInt(9) }),
      fromId: new Api.PeerUser({ userId: helpers.returnBigInt(9) }),
      date: 100,
      message: caption,
      media: new Api.MessageMediaDocument({ document: doc(id) }),
    });

  it("labels each file with its name and folder, and reads them back", async () => {
    let sent = 50;
    const { storage, requests } = setup((request) => {
      if (request instanceof Api.contacts.ResolvePhone) {
        return new Api.contacts.ResolvedPeer({
          peer: new Api.PeerUser({ userId: helpers.returnBigInt(9) }),
          users: [new Api.User({ id: helpers.returnBigInt(9), accessHash: helpers.returnBigInt(90), firstName: "Alex" })],
          chats: [],
        });
      }
      if (request instanceof Api.channels.GetMessages) {
        return new Api.messages.ChannelMessages({ pts: 0, count: 1, messages: request.id.map((i: any) => fileMessage(i.id, "")), topics: [], chats: [], users: [] });
      }
      if (request instanceof Api.messages.SendMedia) return sentAs(sent++, request);
      if (request instanceof Api.messages.SearchGlobal) {
        return new Api.messages.Messages({
          messages: [
            fileMessage(21, "b.jpg\n📁 Trip/Day 1\n#CloudGram"),
            fileMessage(20, "b.jpg\n📁 Trip\n#CloudGram"),
            fileMessage(19, "odd.jpg\n📁 Trip/../x\n#CloudGram"),
          ],
          topics: [],
          chats: [],
          users: [new Api.User({ id: helpers.returnBigInt(9), accessHash: helpers.returnBigInt(90), firstName: "Alex" })],
        });
      }
      return true;
    });
    const [alex] = await storage.chats!.search("+1 555 010 9999");
    await storage.chats!.send(alex, [
      { messageId: 3, name: "a.jpg", renamed: false, index: 0, count: 1, folder: "Trip" },
      { messageId: 4, name: "b.jpg", renamed: false, index: 0, count: 1, folder: "Trip/Day 1" },
    ]);
    const sends = requests.filter((r) => r instanceof Api.messages.SendMedia) as any[];
    expect(sends.map((r) => r.message)).toEqual(["a.jpg\n📁 Trip\n#CloudGram", "b.jpg\n📁 Trip/Day 1\n#CloudGram"]);

    // Same name in two folders: two files. A folder that can't be one is dropped.
    const files = await storage.chats!.received();
    expect(files.map((f) => [f.name, f.folder])).toEqual(
      expect.arrayContaining([
        ["b.jpg", "Trip"],
        ["b.jpg", "Trip/Day 1"],
        ["odd.jpg", undefined],
      ])
    );
    expect(files).toHaveLength(3);
  });
});

describe("shared by me", () => {
  const doc = (id: number) =>
    new Api.Document({
      id: helpers.returnBigInt(id),
      accessHash: helpers.returnBigInt(3),
      fileReference: Buffer.from([1]),
      date: 0,
      mimeType: "video/mp4",
      size: helpers.returnBigInt(100),
      dcId: 2,
      attributes: [new Api.DocumentAttributeFilename({ fileName: "clip.mp4" })],
    });
  const message = (id: number, caption: string, peer: number, out: boolean) =>
    new Api.Message({
      id,
      out,
      peerId: new Api.PeerUser({ userId: helpers.returnBigInt(peer) }),
      fromId: out ? undefined : new Api.PeerUser({ userId: helpers.returnBigInt(peer) }),
      date: 100,
      message: caption,
      media: new Api.MessageMediaDocument({ document: doc(id) }),
    });

  it("finds sent files by chat, Saved Messages too, and deletes them for everyone", async () => {
    const { storage, requests } = setup((request) =>
      request instanceof Api.messages.SearchGlobal
        ? new Api.messages.Messages({
            messages: [
              message(14, "#CloudGram", 1, true),
              message(13, "#CloudGram", 9, false),
              message(12, "movie.mkv · part 2 of 2\n#CloudGram", 9, true),
              message(11, "movie.mkv · part 1 of 2\n#CloudGram", 9, true),
            ],
            topics: [],
            chats: [],
            users: [
              new Api.User({ id: helpers.returnBigInt(9), accessHash: helpers.returnBigInt(90), firstName: "Alex" }),
              new Api.User({ id: helpers.returnBigInt(1), accessHash: helpers.returnBigInt(10), firstName: "Me", self: true }),
            ],
          })
        : request instanceof Api.messages.DeleteMessages
          ? new Api.messages.AffectedMessages({ pts: 0, ptsCount: 0 })
          : true
    );
    const [sent, received] = await Promise.all([storage.chats!.sent(), storage.chats!.received()]);
    // One search serves both.
    expect(requests.filter((r) => r instanceof Api.messages.SearchGlobal)).toHaveLength(1);
    expect(received.map((f) => f.from)).toEqual(["Alex"]);
    expect(sent.map((f) => [f.name, f.to, f.chat, f.messageIds])).toEqual(
      expect.arrayContaining([
        ["movie.mkv", "Alex", "u9", [11, 12]],
        ["clip.mp4", "Saved Messages", "u1", [14]],
      ])
    );
    expect(sent).toHaveLength(2);

    await storage.chats!.unsend("u9", [11, 12]);
    const deleting = requests.find((r) => r instanceof Api.messages.DeleteMessages) as any;
    expect(deleting.id).toEqual([11, 12]);
    expect(deleting.revoke).toBe(true);
  });
});

describe("deleting", () => {
  it("deletes in batches of 100", async () => {
    const { storage, requests } = setup(() => new Api.messages.AffectedMessages({ pts: 0, ptsCount: 0 }));
    await storage.files.deleteMessages(Array.from({ length: 150 }, (_, i) => i + 1));
    expect(requests.map((r) => r.id.length)).toEqual([100, 50]);
    expect(requests[0].channel).toMatchObject({ className: "InputChannel" });
  });
});

describe("sentMessageId", () => {
  it("matches the random id among other updates", () => {
    const randomId = helpers.generateRandomLong(true);
    const updates = new Api.Updates({
      updates: [
        new Api.UpdateMessageID({ id: 1, randomId: helpers.returnBigInt(5) }),
        new Api.UpdateMessageID({ id: 2, randomId }),
      ],
      users: [],
      chats: [],
      date: 0,
      seq: 0,
    });
    expect(sentMessageId(updates, randomId)).toBe(2);
  });

  it("fails when Telegram does not say", () => {
    expect(() => sentMessageId(new Api.UpdatesTooLong(), helpers.returnBigInt(1))).toThrow();
  });
});
