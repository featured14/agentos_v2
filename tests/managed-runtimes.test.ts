import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  catalogReader,
  fetchRelease,
  type Fetch,
} from "../src/runtimes/managed/catalog";
import { installRuntime } from "../src/runtimes/managed/install";
import { runtimeManifests } from "../src/runtimes/managed/manifest";
import { probeRuntime } from "../src/runtimes/managed/probe";
import { runtimeStore } from "../src/runtimes/managed/store";
import { verifyTeam } from "../src/runtimes/managed/verify";
import {
  fixtureBinary,
  fixtureDigest,
  fixtureReleases,
} from "./fixtures/managed-runtime/releases";

let data: string | undefined;
afterEach(async () => {
  if (data) await rm(data, { force: true, recursive: true });
  data = undefined;
});

it("keeps verified versions while queued activation waits for a lease and supports one rollback", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  let latest = "1.0.0";
  const service = fixtureReleases(data, async () => latest);
  expect(await service.detect("claude")).toBeNull();
  service.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.current?.version).toBe("1.0.0"),
  );
  const lease = service.resolve("claude")!;
  expect(lease.path).toBe(
    join(data!, "runtimes", "claude", "versions", "1.0.0-fixture", "claude"),
  );
  latest = "1.1.0";
  service.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.update?.phase).toBe("ready"),
  );
  expect(service.status().claude.current?.version).toBe("1.0.0");
  service.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.waiting).toBe("apply-update"),
  );
  expect(await readFile(lease.path)).toEqual(Buffer.from(fixtureBinary));
  expect(service.resolve("claude")).toBeUndefined();
  lease.release();
  lease.release();
  await vi.waitFor(() =>
    expect(service.status().claude).toMatchObject({
      current: { version: "1.1.0" },
      error: undefined,
    }),
  );
  service.action({ type: "rollback", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.current?.version).toBe("1.0.0"),
  );
  expect(service.status().claude.update).toEqual({
    version: "1.1.0",
    phase: "ready",
  });
  const persisted = await runtimeStore(data, "claude", "fixture").read();
  expect(persisted).toMatchObject({ current: "1.0.0", previous: "1.1.0" });
});

it("moves a tampered active version aside and uses the verified rollback when repair is offline", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  let latest = "1.0.0";
  const service = fixtureReleases(data, async () => latest);
  service.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude).toMatchObject({
      current: { version: latest },
    }),
  );
  latest = "1.1.0";
  service.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.update?.phase).toBe("ready"),
  );
  service.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude).toMatchObject({
      current: { version: latest },
    }),
  );
  const path = service.status().claude.current!.path;
  const { chmod } = await import("node:fs/promises");
  await chmod(path, 0o700);
  await writeFile(path, "tampered");
  service.stop();
  const offline = async () => {
    throw new Error("Offline");
  };
  const restarted = fixtureReleases(data, offline, offline);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude.current?.version).toBe("1.0.0"),
  );
  expect(restarted.status().claude.previous).toBeUndefined();
  expect(
    await readdir(join(data, "runtimes", "claude", "broken")),
  ).toHaveLength(1);
});

it.each(["hash", "team", "truncated"])(
  "discards a rejected %s download with no version published",
  async (failure) => {
    data = await mkdtemp(join(tmpdir(), "managed-test-"));
    const store = runtimeStore(data, "claude", "darwin-arm64");
    await store.prepare();
    const fetch = async () =>
      new Response(
        failure === "truncated" ? fixtureBinary.slice(0, 3) : fixtureBinary,
      );
    const manifest = runtimeManifests(fetch).claude;
    const version = "2.1.332";
    await expect(
      installRuntime(
        fetch,
        manifest,
        {
          url: "https://downloads.claude.ai/fixture",
          size: fixtureBinary.length,
          sha256: failure === "hash" ? "0".repeat(64) : fixtureDigest,
          packaging: "binary",
        },
        version,
        "darwin-arm64",
        store.stagePath(),
        store.versionPath(version),
        () => {},
        {
          checkTeam: async (_path, team) => {
            throw new Error(`Wrong Team ID, expected ${team}`);
          },
          probe: async () => {
            throw new Error("Unverified binary reached the probe");
          },
          quarantined: async () => false,
        },
      ),
    ).rejects.toThrow(
      failure === "hash"
        ? "SHA-256"
        : failure === "team"
          ? "Wrong Team ID, expected Q6L2SF6YDW"
          : "download size",
    );
    expect(await readdir(join(data, "runtimes", "claude", "staging"))).toEqual(
      [],
    );
    expect(await readdir(join(data, "runtimes", "claude", "versions"))).toEqual(
      [],
    );
  },
);

it("sweeps interrupted staging and orphan versions and rejects traversal in persisted state", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  const store = runtimeStore(data, "claude", "fixture");
  await store.prepare();
  const staging = store.stagePath();
  await mkdir(staging);
  await mkdir(store.versionPath("1.1.0"));
  await mkdir(store.versionPath("1.2.0"));
  await store.prepare();
  await store.sweep(new Set(["1.1.0"]));
  expect(await readdir(join(data, "runtimes", "claude", "staging"))).toEqual(
    [],
  );
  expect(await readdir(join(data, "runtimes", "claude", "versions"))).toEqual([
    "1.1.0-fixture",
  ]);
  await writeFile(
    join(data, "runtimes", "claude", "state.json"),
    '{"channel":"stable","current":"../unsafe"}',
  );
  await expect(store.read()).rejects.toThrow();
});

it("rejects redirect hosts before issuing a request to them", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://example.test/unapproved" },
      }),
  );
  await expect(
    fetchRelease(
      fetch,
      ["downloads.claude.ai"],
      "https://downloads.claude.ai/start",
    ),
  ).rejects.toThrow("Unapproved");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.skipIf(process.platform !== "darwin")(
  "rejects Apple-signed system code when signed by the wrong Team ID",
  async () => {
    await expect(verifyTeam("/usr/bin/true", "Q6L2SF6YDW")).rejects.toThrow(
      "Team ID Q6L2SF6YDW",
    );
  },
);

it("resumes a short download over HTTP and verifies the complete file", async () => {
  const { createServer } = await import("node:http");
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  const store = runtimeStore(data, "claude", "darwin-arm64");
  await store.prepare();
  const requests: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    requests.push(request.headers.range);
    if (!request.headers.range) response.end(fixtureBinary.slice(0, 3));
    else {
      response.writeHead(206, { "Content-Range": "bytes 3-4/5" });
      response.end(fixtureBinary.slice(3));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing HTTP fixture address");
    const localFetch: Fetch = (_url, init) =>
      fetch(`http://127.0.0.1:${address.port}/artifact`, init);
    const manifest = runtimeManifests(localFetch).claude;
    const version = "2.1.332";
    const destination = store.versionPath(version);
    await installRuntime(
      localFetch,
      manifest,
      {
        url: "https://downloads.claude.ai/fixture",
        size: fixtureBinary.length,
        sha256: fixtureDigest,
        packaging: "binary",
      },
      version,
      "darwin-arm64",
      store.stagePath(),
      destination,
      () => {},
      {
        checkTeam: async () => {},
        probe: async () => {},
        quarantined: async () => false,
      },
    );
    expect(requests).toEqual([undefined, "bytes=3-"]);
    expect(await readFile(join(destination, "claude"))).toEqual(
      Buffer.from(fixtureBinary),
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it("uses the last release list on 304 and preserves a failed check as an error", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  const request = vi
    .fn<Fetch>()
    .mockResolvedValueOnce(
      new Response("2.1.332", { headers: { etag: '"stable-1"' } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const read = catalogReader(
    request,
    ["downloads.claude.ai"],
    join(data, "catalog"),
  );
  const url = "https://downloads.claude.ai/fixture";
  expect(await read("stable", url)).toBe("2.1.332");
  expect(await read("stable", url)).toBe("2.1.332");
  expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({
    "If-None-Match": '"stable-1"',
  });
  await expect(read("stable", url)).rejects.toThrow("HTTP 503");
});

it("runs version probes with an initially empty, writable private HOME", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  await writeFile(
    join(data, "claude"),
    [
      "#!/bin/sh",
      'test "$PWD" = "$HOME" || exit 1',
      'test "$HOME" != "$TMPDIR" || exit 2',
      'test -z "$(/bin/ls -A "$HOME")" || exit 3',
      '> "$HOME/helper" || exit 4',
      'printf "%s\n" "2.1.332 (Claude Code)"',
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  const manifest = runtimeManifests(async () => new Response()).claude;
  await expect(
    probeRuntime(data, manifest, "2.1.332"),
  ).resolves.toBeUndefined();
});
