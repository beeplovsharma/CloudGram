import { describe, expect, it } from "vitest";
import { createMemoryStorage } from "@/adapters/memory/memoryStorage";
import type { LocalFile } from "../../ports/storage";
import { DriveController } from "../controller";
import { listFiles } from "../view";
import {
  CHUNK,
  PLAIN_CHUNK,
  createVault,
  decryptChunk,
  encryptedSize,
  encryptingSource,
  fileKey,
  newFileKey,
  rewrapVault,
  unlockVault,
  WrongPassword,
} from "../vaultCrypto";

const ROUNDS = 1000;
const PASSWORD = "correct horse battery";

/** A file whose byte i is i % 251, and whose name must never reach Telegram. */
const patterned = (name: string, size: number): LocalFile => ({
  name,
  type: "image/png",
  size,
  read: async (offset, length) => Uint8Array.from({ length }, (_, i) => (offset + i) % 251),
});

async function collect(source: AsyncIterable<Uint8Array>): Promise<number[]> {
  const out: number[] = [];
  for await (const chunk of source) for (const byte of chunk) out.push(byte);
  return out;
}

async function settled(drive: DriveController) {
  for (let i = 0; i < 200 && drive.getState().uploads.some((t) => !["done", "failed", "cancelled"].includes(t.status)); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("vault cryptography", () => {
  it("opens only with the right password, and survives a password change", async () => {
    const { setup } = await createVault(PASSWORD, ROUNDS);
    await expect(unlockVault("wrong password", setup)).rejects.toBeInstanceOf(WrongPassword);
    await expect(unlockVault(PASSWORD, setup)).resolves.toBeDefined();
    const changed = await rewrapVault(PASSWORD, "a new passphrase", setup);
    await expect(unlockVault(PASSWORD, changed)).rejects.toBeInstanceOf(WrongPassword);
    await expect(unlockVault("a new passphrase", changed)).resolves.toBeDefined();
    await expect(rewrapVault("wrong password", "x".repeat(10), setup)).rejects.toBeInstanceOf(WrongPassword);
  });

  it("encrypts in whole chunks and catches chunks swapped, altered or cut short", async () => {
    const size = PLAIN_CHUNK * 2 + 100;
    const key = await fileKey(newFileKey());
    const source = encryptingSource(patterned("x", size), key);
    expect(source.size).toBe(encryptedSize(size));
    expect(source.size).toBe(size + 3 * 16);
    const first = await source.read(0, CHUNK);
    const second = await source.read(CHUNK, CHUNK);
    const last = await source.read(2 * CHUNK, source.size - 2 * CHUNK);
    expect([...first.subarray(0, 8)]).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

    const plain = await decryptChunk(key, 1, second, false);
    expect(plain[0]).toBe(PLAIN_CHUNK % 251);
    // In the wrong place, or passed off as the last chunk, it fails.
    await expect(decryptChunk(key, 0, second, false)).rejects.toThrow("didn’t decrypt");
    await expect(decryptChunk(key, 1, second, true)).rejects.toThrow("didn’t decrypt");
    const altered = last.slice();
    altered[3] ^= 1;
    await expect(decryptChunk(key, 2, altered, true)).rejects.toThrow("didn’t decrypt");
    await expect(decryptChunk(key, 2, last, true)).resolves.toHaveLength(100);
  });
});

describe("the vault", () => {
  async function vaultWith(storage = createMemoryStorage({ maxPartBytes: CHUNK * 2 })) {
    const drive = new DriveController(storage, { vaultRounds: ROUNDS });
    await drive.load();
    await drive.setUpVault(PASSWORD);
    return { drive, storage };
  }

  it("stores only ciphertext under a meaningless name, and reads back any range", async () => {
    const { drive, storage } = await vaultWith();
    const size = CHUNK * 3 + 1234;
    await drive.uploadToVault([patterned("holiday-photo.png", size)]);
    await settled(drive);
    const [item] = listFiles(drive.getState().items, { section: "vault", folder: "/", query: "" });
    expect(item).toMatchObject({ name: "holiday-photo.png", size, vault: true });
    expect(item.parts!.length).toBeGreaterThan(1);

    const everything = [...storage.messages.values()];
    expect(everything.some((m) => m.text?.includes("holiday") || m.name?.includes("holiday"))).toBe(false);
    expect(everything.filter((m) => m.name).every((m) => /^vault-.+\.bin(\.\d{3})?$/.test(m.name!))).toBe(true);
    const storedStart = everything.find((m) => m.data)!.data![0].subarray(0, 8);
    expect([...storedStart]).not.toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

    for (const [start, end] of [[0, size], [5, 17], [PLAIN_CHUNK - 3, PLAIN_CHUNK + 3], [size - 10, size], [CHUNK * 2, size - 5]]) {
      const bytes = await collect(drive.readRange(item, start, end));
      expect(bytes).toHaveLength(end - start);
      expect(bytes.every((byte, i) => byte === (start + i) % 251)).toBe(true);
    }
    // Kept out of everything else.
    expect(listFiles(drive.getState().items, { section: "my-files", folder: "/", query: "holiday" })).toEqual([]);
  });

  it("locks, refuses a wrong password, and unlocks on any device with the right one", async () => {
    const { drive, storage } = await vaultWith();
    await drive.uploadToVault([patterned("secret.txt", 3000)]);
    await settled(drive);
    drive.lockVault();
    expect(drive.getState().vault.status).toBe("locked");
    expect(drive.getState().items.some((item) => item.vault)).toBe(false);
    await expect(drive.unlockVault("not it at all")).rejects.toThrow("doesn’t open the vault");

    // A second device sees only that a vault exists.
    const other = new DriveController(storage, { vaultRounds: ROUNDS });
    await other.load();
    expect(other.getState().vault.status).toBe("locked");
    expect(other.getState().items.some((item) => item.vault)).toBe(false);
    await other.unlockVault(PASSWORD);
    const [item] = other.getState().items.filter((i) => i.vault);
    expect(item.name).toBe("secret.txt");
    expect(await collect(other.readRange(item, 0, 3))).toEqual([0, 1, 2]);
  });

  it("moves files in and out, deleting each original only once the copy is saved", async () => {
    const { drive, storage } = await vaultWith();
    drive.upload([patterned("plain.png", 5000)], "/Photos");
    await settled(drive);
    const original = drive.getState().items.find((item) => item.name === "plain.png")!;
    const originalMessage = original.parts![0].messageId;

    await drive.moveToVault([original.id]);
    await settled(drive);
    expect(drive.getState().items.some((item) => item.id === original.id)).toBe(false);
    expect(storage.messages.has(originalMessage)).toBe(false);
    const vaulted = drive.getState().items.find((item) => item.vault)!;
    expect(vaulted.name).toBe("plain.png");

    await drive.moveOutOfVault([vaulted.id], "/Back");
    await settled(drive);
    expect(drive.getState().items.some((item) => item.vault)).toBe(false);
    const back = drive.getState().items.find((item) => item.name === "plain.png")!;
    expect(back.folderPath).toBe("/Back");
    const bytes = await collect(drive.readRange(back, 0, 5000));
    expect(bytes.every((byte, i) => byte === i % 251)).toBe(true);
  });

  it("renames with a sealed entry, deletes for good, and changes the password", async () => {
    const { drive, storage } = await vaultWith();
    await drive.uploadToVault([patterned("a.txt", 100)]);
    await settled(drive);
    const [item] = drive.getState().items.filter((i) => i.vault);
    await drive.rename(item.id, "b.txt");
    expect(drive.getState().items.find((i) => i.id === item.id)?.name).toBe("b.txt");
    expect([...storage.messages.values()].some((m) => m.text?.includes("b.txt"))).toBe(false);

    await drive.changeVaultPassword(PASSWORD, "another long one");
    drive.lockVault();
    await expect(drive.unlockVault(PASSWORD)).rejects.toThrow();
    await drive.unlockVault("another long one");
    expect(drive.getState().items.find((i) => i.vault)?.name).toBe("b.txt");

    const message = item.parts![0].messageId;
    await drive.deleteForever([item.id]);
    expect(drive.getState().items.some((i) => i.vault)).toBe(false);
    expect(storage.messages.has(message)).toBe(false);
  });

  it("asks for a long enough password, and only one vault", async () => {
    const drive = new DriveController(createMemoryStorage(), { vaultRounds: ROUNDS });
    await drive.load();
    await expect(drive.setUpVault("short")).rejects.toThrow("at least 8");
    await drive.setUpVault(PASSWORD);
    await expect(drive.setUpVault(PASSWORD)).rejects.toThrow("already");
  });
});

describe("removing the password", () => {
  it("needs the right password and an empty vault, then turns the vault off everywhere", async () => {
    const storage = createMemoryStorage();
    const drive = new DriveController(storage, { vaultRounds: ROUNDS });
    await drive.load();
    await drive.setUpVault(PASSWORD);
    await drive.uploadToVault([patterned("kept.txt", 10)]);
    await settled(drive);

    await expect(drive.removeVaultPassword("not it at all")).rejects.toThrow("password is wrong");
    await expect(drive.removeVaultPassword(PASSWORD)).rejects.toThrow("Move or delete");
    expect(drive.getState().vault.status).toBe("unlocked");

    await drive.deleteForever(drive.getState().items.filter((i) => i.vault).map((i) => i.id));
    await drive.removeVaultPassword(PASSWORD);
    expect(drive.getState().vault.status).toBe("none");

    const other = new DriveController(storage, { vaultRounds: ROUNDS });
    await other.load();
    expect(other.getState().vault.status).toBe("none");
    // And a new one can be set up with another password.
    await other.setUpVault("a fresh password");
    expect(other.getState().vault.status).toBe("unlocked");
  });
});

describe("locking hides names", () => {
  it("clears finished vault transfers and leaves no vault names on screen", async () => {
    const drive = new DriveController(createMemoryStorage(), { vaultRounds: ROUNDS });
    await drive.load();
    await drive.setUpVault(PASSWORD);
    drive.upload([patterned("ordinary.txt", 10)], "/");
    await drive.uploadToVault([patterned("diary.txt", 10)]);
    await settled(drive);
    expect(drive.getState().uploads.map((t) => t.name).sort()).toEqual(["diary.txt", "ordinary.txt"]);
    drive.lockVault();
    expect(drive.getState().uploads.map((t) => t.name)).toEqual(["ordinary.txt"]);
    expect(JSON.stringify(drive.getState())).not.toContain("diary");
  });
});
