/**
 * The vault's cryptography, all through the platform's Web Crypto.
 *
 *   password ──PBKDF2-SHA256──► wrapping key ──AES-GCM──► vault key (random)
 *   vault key ──AES-GCM──► each file's sealed details: name, type, size, file key
 *   file key (random, one per file) ──AES-GCM──► the file, chunk by chunk
 *
 * The password only ever unwraps the vault key, so changing it re-wraps one
 * key and re-encrypts no files. A wrong password fails GCM's check.
 *
 * Files are cut into chunks that encrypt to exactly CHUNK bytes (the last may
 * be shorter), so any byte range maps to whole chunks. Each chunk's nonce is
 * its index, which is safe because every file has its own key, and the last
 * chunk is marked in the authenticated data, so a file can't be cut short or
 * have chunks swapped without failing to decrypt.
 */

/** Bytes per encrypted chunk: Telegram's upload piece, so chunks line up with requests. */
export const CHUNK = 512 * 1024;
/** AES-GCM's authentication tag, added to every chunk. */
export const TAG = 16;
/** Plain bytes per chunk. */
export const PLAIN_CHUNK = CHUNK - TAG;
/** PBKDF2 rounds for a new vault: OWASP's figure for SHA-256. */
export const PBKDF2_ROUNDS = 600_000;

/** How the vault key is stored, wrapped by the password. Nothing here reveals the password. */
export interface VaultSetup {
  salt: string;
  rounds: number;
  iv: string;
  /** The vault key, encrypted with the key derived from the password. */
  key: string;
}

/** Encrypted bytes, as stored in the catalog. */
export interface Sealed {
  iv: string;
  data: string;
}

/** A file's details, readable only with the vault key. */
export interface VaultDetails {
  name: string;
  type: string;
  /** Plain size in bytes. */
  size: number;
  /** The file's own key, raw, base64. */
  key: string;
  /** Epoch milliseconds. */
  at: number;
}

/** The password didn't open the vault. */
export class WrongPassword extends Error {
  constructor() {
    super("That password doesn’t open the vault.");
    this.name = "WrongPassword";
  }
}

import type { ByteSource } from "../ports/storage";

const subtle = () => globalThis.crypto.subtle;
const random = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
const bytes = (data: Uint8Array) => data as Uint8Array<ArrayBuffer>;

export function toBase64(data: Uint8Array): string {
  let text = "";
  for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Size of a file of `plain` bytes once encrypted. */
export function encryptedSize(plain: number): number {
  return plain + Math.max(1, Math.ceil(plain / PLAIN_CHUNK)) * TAG;
}

export function chunkCount(plain: number): number {
  return Math.max(1, Math.ceil(plain / PLAIN_CHUNK));
}

async function wrappingKey(password: string, salt: Uint8Array, rounds: number): Promise<CryptoKey> {
  const material = await subtle().importKey("raw", bytes(new TextEncoder().encode(password)), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: bytes(salt), iterations: rounds },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

const importAes = (raw: Uint8Array) =>
  subtle().importKey("raw", bytes(raw), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);

/** Wraps raw vault key bytes with a password. */
async function wrap(vaultKey: Uint8Array, password: string, rounds: number): Promise<VaultSetup> {
  const salt = random(16);
  const iv = random(12);
  const kek = await wrappingKey(password, salt, rounds);
  const key = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: bytes(iv) }, kek, bytes(vaultKey)));
  return { salt: toBase64(salt), rounds, iv: toBase64(iv), key: toBase64(key) };
}

async function unwrapRaw(password: string, setup: VaultSetup): Promise<Uint8Array> {
  const kek = await wrappingKey(password, fromBase64(setup.salt), setup.rounds);
  try {
    return new Uint8Array(
      await subtle().decrypt({ name: "AES-GCM", iv: bytes(fromBase64(setup.iv)) }, kek, bytes(fromBase64(setup.key)))
    );
  } catch {
    throw new WrongPassword();
  }
}

/** Makes a new vault: a random vault key, wrapped by the password. */
export async function createVault(password: string, rounds = PBKDF2_ROUNDS): Promise<{ setup: VaultSetup; key: CryptoKey }> {
  const raw = random(32);
  const setup = await wrap(raw, password, rounds);
  return { setup, key: await importAes(raw) };
}

/** Opens the vault. Rejects with WrongPassword. */
export async function unlockVault(password: string, setup: VaultSetup): Promise<CryptoKey> {
  return importAes(await unwrapRaw(password, setup));
}

/** The same vault key, wrapped by a new password. Rejects with WrongPassword if the old one is wrong. */
export async function rewrapVault(oldPassword: string, newPassword: string, setup: VaultSetup): Promise<VaultSetup> {
  return wrap(await unwrapRaw(oldPassword, setup), newPassword, setup.rounds);
}

export async function seal(key: CryptoKey, details: VaultDetails): Promise<Sealed> {
  const iv = random(12);
  const data = await subtle().encrypt({ name: "AES-GCM", iv: bytes(iv) }, key, bytes(new TextEncoder().encode(JSON.stringify(details))));
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/** A file's details, or null if they don't decrypt (another vault's, or damaged). */
export async function unseal(key: CryptoKey, sealed: Sealed): Promise<VaultDetails | null> {
  try {
    const plain = await subtle().decrypt({ name: "AES-GCM", iv: bytes(fromBase64(sealed.iv)) }, key, bytes(fromBase64(sealed.data)));
    const details = JSON.parse(new TextDecoder().decode(plain));
    const valid =
      typeof details?.name === "string" &&
      typeof details.type === "string" &&
      Number.isSafeInteger(details.size) &&
      typeof details.key === "string" &&
      Number.isSafeInteger(details.at);
    return valid ? details : null;
  } catch {
    return null;
  }
}

/** A new key for one file: raw base64, as sealed into its details. */
export const newFileKey = (): string => toBase64(random(32));

export const fileKey = (raw: string): Promise<CryptoKey> => importAes(fromBase64(raw));

function nonce(index: number): Uint8Array<ArrayBuffer> {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setBigUint64(4, BigInt(index));
  return iv;
}

const lastFlag = (last: boolean) => new Uint8Array([last ? 1 : 0]);

export async function encryptChunk(key: CryptoKey, index: number, plain: Uint8Array, last: boolean): Promise<Uint8Array> {
  return new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv: nonce(index), additionalData: lastFlag(last) }, key, bytes(plain))
  );
}

/** Rejects if the chunk was altered, moved or cut short. */
export async function decryptChunk(key: CryptoKey, index: number, sealed: Uint8Array, last: boolean): Promise<Uint8Array> {
  try {
    return new Uint8Array(
      await subtle().decrypt({ name: "AES-GCM", iv: nonce(index), additionalData: lastFlag(last) }, key, bytes(sealed))
    );
  } catch {
    throw new Error("A vault file didn’t decrypt: it may be damaged.");
  }
}

/**
 * A plain source read as its encrypted form, chunk by chunk as asked for, so
 * uploading never holds more than a chunk or two. Reads line up with chunks
 * (both are 512 KB), and the last chunk made is kept for neighbouring reads.
 */
export function encryptingSource(plain: ByteSource, key: CryptoKey): ByteSource {
  const count = chunkCount(plain.size);
  let cached: { index: number; data: Promise<Uint8Array> } | null = null;
  const chunk = (index: number) => {
    if (cached?.index !== index) {
      const from = index * PLAIN_CHUNK;
      const data = plain
        .read(from, Math.min(PLAIN_CHUNK, plain.size - from))
        .then((bytes) => encryptChunk(key, index, bytes, index === count - 1));
      cached = { index, data };
    }
    return cached.data;
  };
  return {
    size: encryptedSize(plain.size),
    async read(offset, length) {
      const out = new Uint8Array(length);
      let filled = 0;
      while (filled < length) {
        const at = offset + filled;
        const index = Math.floor(at / CHUNK);
        const data = await chunk(index);
        const piece = data.subarray(at - index * CHUNK, at - index * CHUNK + (length - filled));
        out.set(piece, filled);
        filled += piece.length;
        if (piece.length === 0) break;
      }
      return filled === length ? out : out.subarray(0, filled);
    },
  };
}
