import type { SecretStore } from "@/core/ports/secretStore";

const STORE = "secrets";
const KEY_ID = "encryption-key";

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

/**
 * Secrets encrypted in IndexedDB with a key that scripts cannot read out.
 *
 * This keeps the session from sitting in readable form in the browser's files.
 * It does not stop a malicious script running on this site, which could ask for
 * the secrets to be decrypted. The content security policy guards against that.
 */
export function createBrowserSecretStore(databaseName = "cloudgram"): SecretStore {
  let database: Promise<IDBDatabase> | undefined;
  const open = () =>
    (database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }));

  async function transact<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  }

  async function encryptionKey(): Promise<CryptoKey> {
    const read = () => transact<CryptoKey | undefined>("readonly", (s) => s.get(KEY_ID));
    const existing = await read();
    if (existing) return existing;
    const created = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    try {
      await transact("readwrite", (s) => s.add(created, KEY_ID));
      return created;
    } catch (error) {
      // Another tab may have stored its key first; use that one.
      const winner = await read();
      if (winner) return winner;
      throw error;
    }
  }

  return {
    async get(name) {
      const sealed = await transact<Sealed | undefined>("readonly", (s) => s.get(name));
      if (!sealed) return null;
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: sealed.iv },
        await encryptionKey(),
        sealed.data
      );
      return new TextDecoder().decode(plain);
    },
    async set(name, value) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        await encryptionKey(),
        new TextEncoder().encode(value)
      );
      await transact("readwrite", (s) => s.put({ iv, data } satisfies Sealed, name));
    },
    async delete(name) {
      await transact("readwrite", (s) => s.delete(name));
    },
  };
}
