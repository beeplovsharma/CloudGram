/**
 * Gives drive files URLs that <video>, <audio> and <img> can play directly.
 *
 * With the service worker (public/stream-sw.js) the browser fetches byte
 * ranges as it plays and seeks, and this page answers each from Telegram.
 * Without one (a hard reload, some private windows) smaller files are read
 * whole into memory instead.
 */

export interface StreamSource {
  name: string;
  size: number;
  type: string;
  /** Bytes `start` up to `end` (exclusive), in order. */
  read(start: number, end: number, signal: AbortSignal): AsyncIterable<Uint8Array>;
}

/** Files read whole when streaming isn't available. */
export const MEMORY_PLAY_BYTES = 200 * 1024 * 1024;
const WORKER_TIMEOUT_MS = 4000;

interface StreamRequest {
  type: "cloudgram-stream";
  token: string;
  start: number;
  end: number | null;
}

export interface MediaStreamer {
  /** A URL for the file, or null when this browser can't play it from here. */
  open(source: StreamSource): Promise<string | null>;
  /** Stops serving a URL from open(). */
  close(url: string): void;
  /** Whether files stream through the service worker here; the desktop app's webview has none. */
  streams(): Promise<boolean>;
}

export function createMediaStreamer(): MediaStreamer {
  const sources = new Map<string, StreamSource>();
  const blobs = new Set<string>();
  let worker: Promise<boolean> | null = null;

  /** Installs the worker and waits until it handles this page's requests. */
  function ready(): Promise<boolean> {
    worker ??= (async () => {
      if (!("serviceWorker" in navigator)) return false;
      try {
        navigator.serviceWorker.addEventListener("message", (event) => {
          const request = event.data as StreamRequest | undefined;
          if (request?.type === "cloudgram-stream" && event.ports[0]) serve(request, event.ports[0]);
        });
        await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}stream-sw.js`);
        await navigator.serviceWorker.ready;
        if (navigator.serviceWorker.controller) return true;
        // First visit: the worker takes over this page once it activates.
        return await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), WORKER_TIMEOUT_MS);
          navigator.serviceWorker.addEventListener("controllerchange", () => {
            clearTimeout(timer);
            resolve(true);
          }, { once: true });
        });
      } catch {
        return false;
      }
    })();
    return worker;
  }

  /** Sends one range: a header, then a chunk each time the worker pulls. */
  function serve(request: StreamRequest, port: MessagePort): void {
    const source = sources.get(request.token);
    if (!source) {
      port.postMessage({ error: "Not found", status: 404 });
      return;
    }
    const start = request.start;
    const end = Math.min(request.end ?? source.size - 1, source.size - 1);
    if (start > end) {
      port.postMessage({ error: "Range not satisfiable", status: 416 });
      return;
    }
    const abort = new AbortController();
    const chunks = source.read(start, end + 1, abort.signal)[Symbol.asyncIterator]();
    port.onmessage = async ({ data }) => {
      if (data === "cancel") {
        abort.abort();
        void chunks.return?.();
        port.close();
        return;
      }
      try {
        const next = await chunks.next();
        port.postMessage(next.done ? { done: true } : { chunk: next.value });
      } catch (error) {
        if (!abort.signal.aborted) port.postMessage({ error: error instanceof Error ? error.message : "Read failed" });
      }
    };
    port.postMessage({ head: true, start, end, size: source.size, type: source.type });
  }

  return {
    async open(source) {
      if (await ready()) {
        const token = crypto.randomUUID();
        sources.set(token, source);
        return `${import.meta.env.BASE_URL}__stream/${token}/${encodeURIComponent(source.name)}`;
      }
      if (source.size > MEMORY_PLAY_BYTES) return null;
      const parts: BlobPart[] = [];
      for await (const chunk of source.read(0, source.size, new AbortController().signal)) {
        parts.push(chunk as Uint8Array<ArrayBuffer>);
      }
      const url = URL.createObjectURL(new Blob(parts, { type: source.type }));
      blobs.add(url);
      return url;
    },
    streams: () => ready(),
    close(url) {
      if (blobs.delete(url)) URL.revokeObjectURL(url);
      const token = url.split("__stream/")[1]?.split("/")[0];
      if (token) sources.delete(token);
    },
  };
}
