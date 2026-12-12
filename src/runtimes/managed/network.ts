import { z } from "zod";
import { releaseUrl, type Fetch } from "./catalog";
import { releaseHosts } from "./manifest";

export const networkChunkBytes = 64 * 1024;
const requestId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const networkRequest = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("network-open"),
    id: requestId,
    url: z.string().max(4096),
    hosts: z.array(z.string().max(100)).min(1).max(4),
    method: z.enum(["GET", "HEAD"]),
    headers: z.partialRecord(
      z.enum(["user-agent", "range", "if-none-match"]),
      z
        .string()
        .max(1024)
        .regex(/^[\x20-\x7e]*$/),
    ),
  }),
  z.strictObject({ type: z.literal("network-read"), id: requestId }),
  z.strictObject({ type: z.literal("network-cancel"), id: requestId }),
]);
export const networkReply = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("network-response"),
    status: z.number().int().min(200).max(599),
    headers: z
      .array(z.tuple([z.string().max(100), z.string().max(4096)]))
      .max(8),
  }),
  z.strictObject({
    type: z.literal("network-chunk"),
    // JSON IPC has no binary transfer. Each reply represents at most 64 KiB.
    chunk: z
      .string()
      .max(4 * Math.ceil(networkChunkBytes / 3))
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  z.strictObject({ type: z.literal("network-end") }),
]);
export type NetworkRequest = z.infer<typeof networkRequest>;
export type NetworkReply = z.infer<typeof networkReply>;
type Transfer = {
  controller: AbortController;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  pending?: Uint8Array;
  reading: boolean;
  timer?: NodeJS.Timeout;
};

/** Electron owns only transport, preserving macOS proxy and certificate trust.
 * The updater pulls one bounded chunk at a time; it owns parsing and disk I/O. */
export function runtimeNetwork(fetch: Fetch) {
  const active = new Map<number, Transfer>();
  function cancel(id: number, expected?: Transfer) {
    const row = active.get(id);
    if (!row || (expected && row !== expected)) return;
    active.delete(id);
    clearTimeout(row.timer);
    row.controller.abort();
    void row.reader?.cancel().catch(() => undefined);
  }
  function touch(id: number) {
    const row = active.get(id)!;
    clearTimeout(row.timer);
    row.timer = setTimeout(() => cancel(id, row), 30_000);
  }
  return {
    async request(input: NetworkRequest): Promise<NetworkReply> {
      const request = networkRequest.parse(input);
      const { id } = request;
      if (request.type === "network-cancel") {
        cancel(id);
        return { type: "network-end" };
      }
      if (request.type === "network-open") {
        if (active.has(id) || active.size >= 4)
          throw new Error("Runtime network capacity exceeded.");
        // The child's host list may narrow the catalog policy, never widen it.
        if (
          !Object.values(releaseHosts).some((hosts) =>
            request.hosts.every((host) => hosts.includes(host)),
          )
        )
          throw new Error("Unapproved runtime release host.");
        releaseUrl(request.url, request.hosts);
        const row: Transfer = {
          controller: new AbortController(),
          reading: false,
        };
        active.set(id, row);
        touch(id);
        try {
          const response = await fetch(
            request.url,
            {
              method: request.method,
              headers: request.headers,
              signal: row.controller.signal,
            },
            request.hosts,
          );
          row.reader = response.body?.getReader();
          if (row.controller.signal.aborted) {
            void row.reader?.cancel().catch(() => undefined);
            row.controller.signal.throwIfAborted();
          }
          const headers: [string, string][] = [];
          for (const name of [
            "content-length",
            "content-range",
            "etag",
            "location",
          ]) {
            const value = response.headers.get(name);
            if (value) headers.push([name, value]);
          }
          touch(id);
          return networkReply.parse({
            type: "network-response",
            status: response.status,
            headers,
          });
        } catch (error) {
          cancel(id, row);
          throw error;
        }
      }
      const row = active.get(id);
      if (!row || row.reading)
        throw new Error("Runtime network stream unavailable.");
      row.reading = true;
      touch(id);
      try {
        const chunk = row.pending ?? (await row.reader?.read())?.value;
        row.controller.signal.throwIfAborted();
        if (!chunk) {
          cancel(id, row);
          return { type: "network-end" };
        }
        row.pending =
          chunk.byteLength > networkChunkBytes
            ? chunk.subarray(networkChunkBytes)
            : undefined;
        touch(id);
        return {
          type: "network-chunk",
          chunk: Buffer.from(chunk.subarray(0, networkChunkBytes)).toString(
            "base64",
          ),
        };
      } catch (error) {
        cancel(id, row);
        throw error;
      } finally {
        row.reading = false;
      }
    },
    stop() {
      for (const id of active.keys()) cancel(id);
    },
  };
}

/** Child-side fetch: cancellation also reaches pending headers and native I/O. */
export function updaterFetch(
  call: (request: NetworkRequest) => Promise<NetworkReply>,
): Fetch {
  let nextId = 0;
  return async (url, init, hosts) => {
    const id = ++nextId;
    const signal = init.signal;
    signal?.throwIfAborted();
    let finished = false;
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancel = () => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", abort);
      void call({ type: "network-cancel", id }).catch(() => undefined);
    };
    const abort = () => {
      cancel();
      body?.error(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const headers: Record<string, string> = {};
      new Headers(init.headers).forEach((value, name) => {
        headers[name] = value;
      });
      const response = await call(
        networkRequest.parse({
          type: "network-open",
          id,
          url,
          hosts,
          method: init.method ?? "GET",
          headers,
        }),
      );
      signal?.throwIfAborted();
      if (response.type !== "network-response")
        throw new Error("Invalid runtime network response.");
      if (init.method === "HEAD" || [204, 205, 304].includes(response.status)) {
        cancel();
        return new Response(null, response);
      }
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            start(controller) {
              body = controller;
            },
            async pull(controller) {
              try {
                const reply = await call({ type: "network-read", id });
                if (finished) return;
                if (reply.type === "network-end") {
                  cancel();
                  controller.close();
                } else if (reply.type === "network-chunk") {
                  controller.enqueue(Buffer.from(reply.chunk, "base64"));
                } else throw new Error("Invalid runtime network chunk.");
              } catch (error) {
                if (!finished) {
                  cancel();
                  controller.error(error);
                }
              }
            },
            cancel,
          },
          { highWaterMark: 0 },
        ),
        response,
      );
    } catch (error) {
      cancel();
      throw error;
    }
  };
}
