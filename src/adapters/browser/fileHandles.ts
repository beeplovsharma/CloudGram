/**
 * Files picked or dropped to upload in Chrome and Edge, kept as file handles
 * so an upload a reload stopped carries on without the file being picked
 * again. A web page never learns a file's path, but these browsers let it keep
 * a handle to the file (in IndexedDB) and open it again later, after asking
 * the user once to allow it. Other browsers pick files the usual way.
 */
import { isTauri } from "./tauriFileSaver";

/** The parts of the File System Access API used here; not in TypeScript's own DOM types. */
interface ReadHandle {
  kind: "file" | "directory";
  getFile(): Promise<File>;
  queryPermission?(options: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "read" }): Promise<PermissionState>;
}
type OpenFilePicker = (options: { multiple: boolean }) => Promise<ReadHandle[]>;
type ItemWithHandle = DataTransferItem & { getAsFileSystemHandle?: () => Promise<ReadHandle | null> };

const openFilePicker = (): OpenFilePicker | undefined =>
  typeof window === "undefined" ? undefined : (window as unknown as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;

/** Chrome and Edge on a computer; not the app, which picks by path. */
export const keepsHandles = !isTauri() && typeof indexedDB !== "undefined" && Boolean(openFilePicker());

const PREFIX = "handle:";
const DATABASE = "cloudgram-files";
const STORE = "handles";

/** Origins of files picked or dropped in this session. */
const origins = new WeakMap<File, string>();
/**
 * Dropped files by name, size and date: a drop's File objects aren't always
 * the ones the drop handler reads, so they're matched on what they say.
 */
const dropped = new Map<string, string>();
const describe = (file: File) => `${file.name}\u0000${file.size}\u0000${file.lastModified}`;

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** Keeps a handle, now or once it arrives; its origin is known at once. */
function keep(handle: ReadHandle | Promise<ReadHandle | null>): string {
  const id = crypto.randomUUID();
  void Promise.resolve(handle)
    .then((found) => (found?.kind === "file" ? transact("readwrite", (store) => void store.put(found, id)) : undefined))
    .catch(() => {
      // Not kept: this file will need picking again after a reload.
    });
  return PREFIX + id;
}

/** Asks for files to upload, keeping a handle to each. Empty when the user closes the picker. */
export async function pickFilesWithHandles(): Promise<File[]> {
  const picker = openFilePicker();
  if (!picker) return [];
  let handles: ReadHandle[];
  try {
    handles = await picker({ multiple: true });
  } catch (error) {
    if ((error as Error).name === "AbortError") return [];
    throw error;
  }
  return Promise.all(
    handles.map(async (handle) => {
      const file = await handle.getFile();
      origins.set(file, keep(handle));
      return file;
    })
  );
}

/**
 * Notes handles for the files of a drop. Call it straight from the drop
 * event, before anything awaits: the drop's items are gone after it.
 */
export function rememberDrop(data: DataTransfer): void {
  if (!keepsHandles) return;
  for (const item of [...data.items] as ItemWithHandle[]) {
    if (item.kind !== "file" || !item.getAsFileSystemHandle) continue;
    const file = item.getAsFile();
    if (file) dropped.set(describe(file), keep(item.getAsFileSystemHandle()));
  }
}

/** Where a picked or dropped file can be opened again after a reload, if anywhere. */
export function handleOriginOf(file: File): string | undefined {
  return origins.get(file) ?? dropped.get(describe(file));
}

export const isHandleOrigin = (origin: string) => origin.startsWith(PREFIX);

/**
 * A file picked before, opened again. With `ask`, the browser may ask to allow
 * it (only from a click); without, it opens only if already allowed.
 * "ask" means it needs that permission; null, that the file is gone.
 */
export async function reopenHandle(origin: string, ask: boolean): Promise<File | "ask" | null> {
  if (!keepsHandles || !isHandleOrigin(origin)) return null;
  const handle = await transact<ReadHandle>("readonly", (store) => store.get(origin.slice(PREFIX.length))).catch(() => undefined);
  if (!handle) return null;
  let permission = (await handle.queryPermission?.({ mode: "read" })) ?? "granted";
  if (permission === "prompt" && ask) {
    // Refused without asking once the click's activation is used up: left for another click.
    permission = (await handle.requestPermission?.({ mode: "read" }).catch(() => "prompt" as const)) ?? "denied";
  }
  if (permission === "prompt") return "ask";
  if (permission !== "granted") return null;
  try {
    return await handle.getFile();
  } catch {
    // Moved or deleted since.
    return null;
  }
}

/** Forgets every kept handle but those of these origins. */
export async function keepOnlyHandles(keepOrigins: string[]): Promise<void> {
  if (!keepsHandles) return;
  const wanted = new Set(keepOrigins.filter(isHandleOrigin).map((origin) => origin.slice(PREFIX.length)));
  const ids = (await transact<IDBValidKey[]>("readonly", (store) => store.getAllKeys())) ?? [];
  const stale = ids.filter((id) => !wanted.has(String(id)));
  if (stale.length) await transact("readwrite", (store) => void stale.forEach((id) => store.delete(id)));
}
