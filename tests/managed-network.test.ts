import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { runtimeRequest } from "../src/main/runtime-request";
import { fetchRelease } from "../src/runtimes/managed/catalog";
import {
  networkChunkBytes,
  networkReply,
  networkRequest,
  runtimeNetwork,
  updaterFetch,
  type NetworkRequest,
} from "../src/runtimes/managed/network";

const hosts = ["downloads.claude.ai"];
const url = "https://downloads.claude.ai/release";
afterEach(() => vi.useRealTimers());

it("keeps Electron transport options and pulls bounded chunks without buffering the artifact", async () => {
  const source = Buffer.alloc(networkChunkBytes * 3 + 19, 42);
  const response = Object.assign(Readable.from([source]), {
    statusCode: 200,
    headers: { "content-length": String(source.length) },
  });
  const events = new EventEmitter();
  const request = Object.assign(events, {
    end: () => events.emit("response", response),
    abort: vi.fn(),
    followRedirect: vi.fn(),
  });
  const createRequest = vi.fn(() => request);
  const network = runtimeNetwork(
    runtimeRequest(
      createRequest as unknown as Parameters<typeof runtimeRequest>[0],
    ),
  );
  const call = vi.fn(async (request: NetworkRequest) =>
    networkReply.parse(await network.request(request)),
  );
  const fetch = updaterFetch(call);
  try {
    const result = await fetchRelease(fetch, hosts, url);
    expect(call.mock.calls.map(([r]) => r.type)).toEqual(["network-open"]);
    expect(createRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url, credentials: "omit", redirect: "manual" }),
    );
    const chunks: Buffer[] = [];
    const reader = result.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      expect(value.byteLength).toBeLessThanOrEqual(networkChunkBytes);
      chunks.push(Buffer.from(value));
    }
    expect(Buffer.concat(chunks)).toEqual(source);
    expect(
      call.mock.calls.filter(([r]) => r.type === "network-read"),
    ).toHaveLength(5);
  } finally {
    network.stop();
  }
});

it("forwards aborts during headers and body and cancels native I/O on child stop", async () => {
  const requests: {
    aborted: ReturnType<typeof vi.fn>;
    events: EventEmitter;
    signal: AbortSignal;
  }[] = [];
  const native = vi.fn(
    async (_url, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init.signal as AbortSignal;
        const aborted = vi.fn(() => reject(signal.reason));
        signal.addEventListener("abort", aborted, { once: true });
        const events = new EventEmitter();
        events.on("headers", () =>
          resolve(new Response(new ReadableStream({ cancel: aborted }))),
        );
        requests.push({ signal, aborted, events });
      }),
  );
  const network = runtimeNetwork(native);
  const fetch = updaterFetch((request) => network.request(request));
  const headersAbort = new AbortController();
  const opening = fetchRelease(fetch, hosts, url, {
    signal: headersAbort.signal,
  });
  headersAbort.abort(new Error("cancel headers"));
  await expect(opening).rejects.toThrow();
  expect(requests[0]!.signal.aborted).toBe(true);

  const bodyAbort = new AbortController();
  const next = fetchRelease(fetch, hosts, url, { signal: bodyAbort.signal });
  requests[1]!.events.emit("headers");
  const result = await next;
  const reading = result.text();
  bodyAbort.abort(new Error("cancel body"));
  await expect(reading).rejects.toThrow("cancel body");
  expect(requests[1]!.signal.aborted).toBe(true);

  const pending = fetchRelease(fetch, hosts, url);
  network.stop();
  await expect(pending).rejects.toThrow();
  expect(requests[2]!.signal.aborted).toBe(true);
});

it("bounds concurrency, expires abandoned streams and rejects expanded host and header policy", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const native = vi.fn(async (_url, init) => {
    signals.push(init.signal as AbortSignal);
    return new Response("bytes");
  });
  const network = runtimeNetwork(native);
  const open = (id: number) => ({
    type: "network-open" as const,
    id,
    url,
    hosts,
    headers: {},
    method: "GET" as const,
  });
  try {
    for (let id = 1; id <= 4; id++) await network.request(open(id));
    await expect(network.request(open(5))).rejects.toThrow("capacity");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await network.request(open(5));
    await network.request({ type: "network-cancel", id: 5 });
    await expect(
      network.request({
        ...open(6),
        hosts: ["attacker.test"],
        url: "https://attacker.test/",
      }),
    ).rejects.toThrow("Unapproved");
    await expect(
      network.request({
        ...open(6),
        url: "https://user:pass@downloads.claude.ai/",
      }),
    ).rejects.toThrow("Unapproved");
    await expect(
      Promise.resolve().then(() =>
        network.request(
          networkRequest.parse({
            ...open(6),
            headers: { authorization: "fixture" },
          }),
        ),
      ),
    ).rejects.toThrow();
    expect(native).toHaveBeenCalledTimes(5);
  } finally {
    network.stop();
  }
});

it("propagates premature body failure and releases the native request", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let signal!: AbortSignal;
  const network = runtimeNetwork(async (_url, init) => {
    signal = init.signal as AbortSignal;
    return new Response(
      new ReadableStream({
        start(c) {
          controller = c;
        },
      }),
    );
  });
  const response = await fetchRelease(
    updaterFetch((request) => network.request(request)),
    hosts,
    url,
  );
  const reading = response.text();
  controller.error(new Error("truncated"));
  await expect(reading).rejects.toThrow("truncated");
  expect(signal.aborted).toBe(true);
  network.stop();
});

it("keeps a restarted child's request when old header cleanup finishes late", async () => {
  let release!: (response: Response) => void;
  const native = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce(new Response("new child"));
  const network = runtimeNetwork(native);
  const open = {
    type: "network-open" as const,
    id: 1,
    url,
    hosts,
    method: "GET" as const,
    headers: {},
  };
  const stale = network.request(open);
  network.stop();
  await network.request(open);
  release(new Response("old child"));
  await expect(stale).rejects.toThrow();
  const reply = await network.request({ type: "network-read", id: 1 });
  expect(
    reply.type === "network-chunk" &&
      Buffer.from(reply.chunk, "base64").toString(),
  ).toBe("new child");
  network.stop();
});

it("resets the idle deadline when slow headers or body bytes arrive", async () => {
  vi.useFakeTimers();
  let releaseHeaders!: (response: Response) => void;
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let signal!: AbortSignal;
  const network = runtimeNetwork(async (_url, init) => {
    signal = init.signal!;
    return new Promise<Response>((resolve) => {
      releaseHeaders = resolve;
    });
  });
  try {
    const opening = network.request({
      type: "network-open",
      id: 1,
      url,
      hosts,
      method: "GET",
      headers: {},
    });
    await vi.advanceTimersByTimeAsync(29_000);
    releaseHeaders(
      new Response(
        new ReadableStream({
          start(c) {
            body = c;
          },
        }),
      ),
    );
    await opening;
    await vi.advanceTimersByTimeAsync(29_000);
    expect(signal.aborted).toBe(false);
    const reading = network.request({ type: "network-read", id: 1 });
    await vi.advanceTimersByTimeAsync(29_000);
    body.enqueue(Uint8Array.of(42));
    expect((await reading).type).toBe("network-chunk");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(signal.aborted).toBe(false);
    body.close();
    expect(await network.request({ type: "network-read", id: 1 })).toEqual({
      type: "network-end",
    });
  } finally {
    network.stop();
  }
});
