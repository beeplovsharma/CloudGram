/**
 * Streams drive files to <video>, <audio> and <img> as ordinary URLs.
 *
 * Requests for /__stream/<token>/<name> are answered from the page that
 * opened the file: the worker asks it, over a MessageChannel, for the byte
 * range the browser wants, and passes the chunks on one at a time as the
 * browser reads them. So playback starts at once, seeking fetches only what
 * is needed, and nothing piles up in memory. Every other request is left
 * alone.
 */
const PREFIX = "/__stream/";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.includes(PREFIX)) return;
  event.respondWith(stream(event, url));
});

/** "bytes=100-" gives [100, null]; anything else, or none, gives null. */
function parseRange(header) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header ?? "");
  return match ? [Number(match[1]), match[2] ? Number(match[2]) : null] : null;
}

async function pageFor(event) {
  const own = event.clientId && (await self.clients.get(event.clientId));
  if (own) return own;
  const windows = await self.clients.matchAll({ type: "window" });
  return windows.find((client) => client.focused) ?? windows[0];
}

async function stream(event, url) {
  const token = url.pathname.slice(url.pathname.indexOf(PREFIX) + PREFIX.length).split("/")[0];
  const range = parseRange(event.request.headers.get("range"));
  const page = await pageFor(event);
  if (!page) return new Response("The app is closed.", { status: 404 });

  const channel = new MessageChannel();
  const port = channel.port1;
  /** Resolves with each message from the page, in turn. */
  let waiting = null;
  const queue = [];
  port.onmessage = ({ data }) => {
    if (waiting) {
      waiting(data);
      waiting = null;
    } else {
      queue.push(data);
    }
  };
  const next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((resolve) => (waiting = resolve)));

  page.postMessage(
    { type: "cloudgram-stream", token, start: range ? range[0] : 0, end: range ? range[1] : null },
    [channel.port2]
  );
  const head = await next();
  if (head.error) {
    port.close();
    return new Response(head.error, { status: head.status ?? 500 });
  }

  const body = new ReadableStream({
    async pull(controller) {
      port.postMessage("pull");
      const message = await next();
      if (message.error) {
        controller.error(new Error(message.error));
        port.close();
      } else if (message.done) {
        controller.close();
        port.close();
      } else {
        controller.enqueue(message.chunk);
      }
    },
    cancel() {
      // The browser has what it needs, for now: seeking, or closed.
      port.postMessage("cancel");
      port.close();
    },
  }, { highWaterMark: 1 });

  const headers = {
    "Content-Type": head.type || "application/octet-stream",
    "Content-Length": String(head.end - head.start + 1),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (!range) return new Response(body, { status: 200, headers });
  return new Response(body, {
    status: 206,
    headers: { ...headers, "Content-Range": `bytes ${head.start}-${head.end}/${head.size}` },
  });
}
