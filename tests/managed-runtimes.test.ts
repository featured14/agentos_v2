import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { zstdCompressSync } from "node:zlib";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  catalogReader,
  fetchRelease,
  type Fetch,
} from "../src/runtimes/managed/catalog";
import { installRuntime } from "../src/runtimes/managed/install";
import { runtimeManifests } from "../src/runtimes/managed/manifest";
import { runtimeNetwork, updaterFetch } from "../src/runtimes/managed/network";
import {
  probeRuntime,
  RuntimeProbeTimeout,
} from "../src/runtimes/managed/probe";
import { runtimeRequest } from "../src/main/runtime-request";
import { runtimeStore } from "../src/runtimes/managed/store";
import {
  fileDigest,
  receiptFiles,
  tool,
  verifyReceipt,
  verifyTeam,
} from "../src/runtimes/managed/verify";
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

it("activates a verified update for new leases and supports one rollback", async () => {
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
  let duringSwitch: string | undefined;
  const unsubscribe = service.onChanged(() => {
    const { waiting, current } = service.status().claude;
    if (!waiting || current?.version !== "1.0.0") return;
    unsubscribe();
    const held = service.resolve("claude");
    duringSwitch = held?.version;
    held?.release();
  });
  service.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude).toMatchObject({
      current: { version: "1.1.0" },
      error: undefined,
    }),
  );
  expect(duringSwitch).toBe("1.0.0");
  expect(await readFile(lease.path)).toEqual(Buffer.from(fixtureBinary));
  const updated = service.resolve("claude")!;
  expect(updated.version).toBe("1.1.0");
  expect(service.status().claude.activeTurns).toBe(2);
  service.action({ type: "rollback", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.current?.version).toBe("1.0.0"),
  );
  expect(service.status().claude.update).toEqual({
    version: "1.1.0",
    phase: "ready",
  });
  expect(await readFile(updated.path)).toEqual(Buffer.from(fixtureBinary));
  lease.release();
  lease.release();
  updated.release();
  expect(service.status().claude.activeTurns).toBe(0);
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
  await service.stop();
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

it("keeps request cancellation active after Electron closes its writable side", async () => {
  const events = new EventEmitter();
  const request = Object.assign(events, {
    end: () => events.emit("close"),
    abort: vi.fn(),
  });
  const createRequest = () => request;
  const fetch = runtimeRequest(
    createRequest as unknown as Parameters<typeof runtimeRequest>[0],
  );
  const controller = new AbortController();
  const response = fetchRelease(
    fetch,
    ["github.com"],
    "https://github.com/download",
    { signal: controller.signal },
  );
  controller.abort(new Error("Fixture request timed out"));
  await expect(response).rejects.toThrow("Fixture request timed out");
  expect(request.abort).toHaveBeenCalledOnce();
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
  expect(
    new Headers(request.mock.calls[1]?.[1]?.headers).get("If-None-Match"),
  ).toBe('"stable-1"');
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

it("leaves an installed version in place when its startup probe times out and retries it", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  const latest = async () => "1.0.0";
  const service = fixtureReleases(data, latest);
  service.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(service.status().claude.current?.version).toBe("1.0.0"),
  );
  await service.stop();

  const probe = vi
    .fn()
    .mockRejectedValueOnce(
      new RuntimeProbeTimeout("Runtime version check timed out."),
    )
    .mockResolvedValue(undefined);
  const restarted = fixtureReleases(data, latest, undefined, probe);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      checking: false,
      error: "Runtime version check timed out.",
    }),
  );
  const store = runtimeStore(data, "claude", "fixture");
  expect((await store.read()).current).toBe("1.0.0");
  expect(await readFile(join(store.versionPath("1.0.0"), "claude"))).toEqual(
    Buffer.from(fixtureBinary),
  );
  expect(await readdir(join(data, "runtimes", "claude", "broken"))).toEqual([]);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      checking: false,
      current: { version: "1.0.0" },
      error: undefined,
    }),
  );
  expect(probe).toHaveBeenCalledTimes(2);
  await restarted.stop();
});

it("checks Electron redirect targets synchronously before following them", async () => {
  class Request extends EventEmitter {
    private following = false;
    followRedirect = vi.fn(() => {
      this.following = true;
    });
    abort = vi.fn();
    end() {
      this.emit("redirect", 302, "GET", redirect);
      if (!this.following) return;
      this.emit(
        "response",
        Object.assign(Readable.from([Buffer.from("release")]), {
          headers: { "content-length": "7" },
          statusCode: 200,
        }),
      );
    }
  }
  let redirect = "https://release-assets.githubusercontent.com/asset";
  const createRequest = vi.fn(() => new Request());
  const request = runtimeRequest(
    createRequest as unknown as Parameters<typeof runtimeRequest>[0],
  );
  const hosts = ["github.com", "release-assets.githubusercontent.com"];
  const url = "https://github.com/download";
  const response = await fetchRelease(request, hosts, url);
  expect(await response.text()).toBe("release");
  expect(createRequest).toHaveBeenCalledWith(
    expect.objectContaining({ redirect: "manual", credentials: "omit" }),
  );
  expect(
    createRequest.mock.results[0]!.value.followRedirect,
  ).toHaveBeenCalledOnce();
  redirect = "https://unapproved.example/asset";
  await expect(fetchRelease(request, hosts, url)).rejects.toThrow(
    "Unapproved runtime release host",
  );
  expect(
    createRequest.mock.results[1]!.value.followRedirect,
  ).not.toHaveBeenCalled();
  expect(createRequest.mock.results[1]!.value.abort).toHaveBeenCalledOnce();
});

it.skipIf(process.platform !== "darwin")(
  "parses Codex release metadata and installs a listed tar archive",
  async () => {
    data = await mkdtemp(join(tmpdir(), "managed-test-"));
    const version = "0.177.3";
    const target = "aarch64-apple-darwin";
    const name = `codex-package-${target}.tar.gz`;
    const root = join(data, "package");
    const archive = join(data, name);
    const manifest = runtimeManifests(async () => new Response()).codex;
    await mkdir(join(root, "bin"), { recursive: true });
    await mkdir(join(root, "codex-path"));
    for (const file of manifest.verify.executables)
      await writeFile(join(root, file), fixtureBinary);
    await writeFile(
      join(root, "codex-package.json"),
      JSON.stringify({
        version,
        target,
        entrypoint: manifest.entrypoint,
        layoutVersion: 1,
      }),
    );
    await tool(
      "/usr/bin/tar",
      ["-czf", archive, "-C", root, "bin", "codex-path", "codex-package.json"],
      { env: {} },
    );
    const bytes = await readFile(archive);
    const sha256 = await fileDigest(archive);
    const metadata = {
      tag_name: `rust-v${version}`,
      assets: [{ name, digest: `sha256:${sha256}` }],
    };
    const fetch = vi.fn<Fetch>(async (url, init) => {
      if (url.endsWith("/channels/latest") || url.endsWith("/release.json"))
        return Response.json(metadata);
      if (url.endsWith("/codex-package_SHA256SUMS"))
        return new Response(`${sha256} *${name}\n`);
      if (url.endsWith(name))
        return init.method === "HEAD"
          ? new Response(null, {
              headers: { "content-length": String(bytes.length) },
            })
          : new Response(bytes);
      throw new Error(`Unexpected fixture URL ${url}`);
    });
    const codex = runtimeManifests(fetch).codex;
    expect(await codex.source.latest("stable")).toBe(version);
    const release = await codex.source.release(version, target);
    expect(release).toMatchObject({
      sha256,
      size: bytes.length,
      packaging: "tar.gz",
      crossCheck: { sha256 },
    });
    expect(fetch).toHaveBeenCalledWith(
      release.url,
      expect.objectContaining({ method: "HEAD" }),
      codex.source.allowedHosts,
    );
    const destination = join(data, "installed");
    const deps = {
      checkTeam: vi.fn(async () => {}),
      probe: async () => {},
      quarantined: async () => false,
    };
    await installRuntime(
      fetch,
      codex,
      release,
      version,
      target,
      join(data, "stage"),
      destination,
      () => {},
      deps,
    );
    expect(await readFile(join(destination, codex.entrypoint))).toEqual(
      Buffer.from(fixtureBinary),
    );
    expect(deps.checkTeam).toHaveBeenCalledTimes(
      codex.verify.executables.length,
    );

    await symlink("codex", join(root, "bin", "unsafe"));
    await tool("/usr/bin/tar", ["-czf", archive, "-C", root, "bin"], {
      env: {},
    });
    const unsafe = await readFile(archive);
    const unsafeRelease = {
      ...release,
      size: unsafe.length,
      sha256: await fileDigest(archive),
      crossCheck: undefined,
    };
    await expect(
      installRuntime(
        async () => new Response(unsafe),
        codex,
        unsafeRelease,
        version,
        target,
        join(data, "stage"),
        join(data, "unsafe"),
        () => {},
        deps,
      ),
    ).rejects.toThrow("unsafe entry");
  },
);

it("parses Claude manifests and verifies the downloaded and decompressed zstd content", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-test-"));
  const version = "2.1.332";
  const target = "darwin-arm64";
  const bytes = zstdCompressSync(fixtureBinary);
  const compressedHash = createHash("sha256").update(bytes).digest("hex");
  let unpackedHash = fixtureDigest;
  const fetch: Fetch = async (url) => {
    if (url.endsWith("/stable")) return new Response(version);
    if (url.endsWith("/claude.zst")) return new Response(bytes);
    const plain = url.endsWith("/manifest.json");
    return Response.json({
      version,
      platforms: {
        [target]: {
          size: plain ? fixtureBinary.length : bytes.length,
          checksum: plain ? unpackedHash : compressedHash,
        },
      },
    });
  };
  const claude = runtimeManifests(fetch).claude;
  expect(await claude.source.latest("stable")).toBe(version);
  const release = await claude.source.release(version, target);
  expect(release).toMatchObject({
    packaging: "binary.zst",
    sha256: compressedHash,
    unpacked: { size: fixtureBinary.length, sha256: fixtureDigest },
  });
  const deps = {
    checkTeam: async () => {},
    probe: async () => {},
    quarantined: async () => false,
  };
  const dest = join(data, "installed");
  const stage = join(data, "stage");
  await installRuntime(
    fetch,
    claude,
    release,
    version,
    target,
    stage,
    dest,
    () => {},
    deps,
  );
  expect(await readFile(join(dest, "claude"))).toEqual(
    Buffer.from(fixtureBinary),
  );
  unpackedHash = "0".repeat(64);
  const tampered = await claude.source.release(version, target);
  await expect(
    installRuntime(
      fetch,
      claude,
      tampered,
      version,
      target,
      stage,
      join(data, "tampered"),
      () => {},
      deps,
    ),
  ).rejects.toThrow("SHA-256");
  await expect(claude.source.release("2.1.333", target)).rejects.toThrow(
    "does not match",
  );
});

it("publishes current from its receipt before probing current or validating previous", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-warm-"));
  let latest = "1.0.0";
  const installed = fixtureReleases(data, async () => latest);
  installed.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  latest = "1.1.0";
  installed.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.update?.phase).toBe("ready"),
  );
  installed.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  await installed.stop();
  let finishProbe!: () => void;
  const probe = vi.fn(
    () =>
      new Promise<void>((done) => {
        finishProbe = done;
      }),
  );
  const restarted = fixtureReleases(data, async () => latest, undefined, probe);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude.current?.version).toBe(latest),
  );
  expect(restarted.status().claude.previous).toBeUndefined();
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
  expect(await restarted.detect("claude")).toMatchObject({ version: latest });
  const stopped = restarted.stop();
  finishProbe();
  await stopped;
});

it("retries repair after discarding an invalid previous version with no current version", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-previous-"));
  const previous = fixtureReleases(data, async () => "1.0.0");
  previous.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(previous.status().claude.current?.version).toBe("1.0.0"),
  );
  await previous.stop();
  const path = previous.status().claude.current!.path;
  await chmod(path, 0o700);
  await writeFile(path, "tampered");
  const store = runtimeStore(data, "claude", "fixture");
  await store.write({
    channel: "stable",
    previous: "1.0.0",
    repairVersion: "1.1.0",
  });
  const fetch = vi
    .fn(async () => new Response(fixtureBinary))
    .mockRejectedValueOnce(new Error("Offline"));
  const restarted = fixtureReleases(data, async () => "1.1.0", fetch);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      checking: false,
      phase: "error",
      update: { version: "1.1.0", phase: "failed" },
    }),
  );
  expect(await restarted.detect("claude")).toBeNull();
  expect(
    await readdir(join(data, "runtimes", "claude", "broken")),
  ).toHaveLength(1);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      checking: false,
      current: { version: "1.1.0" },
    }),
  );
  await restarted.stop();
  const saved = await store.read();
  expect(saved.current).toBe("1.1.0");
  expect(saved.previous).toBeUndefined();
  expect(saved.repairVersion).toBeUndefined();
});

it("rejects a Codex helper with an invalid signature during receipt verification", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-quick-signature-"));
  const manifest = runtimeManifests(async () => new Response()).codex;
  const executables = manifest.verify.executables;
  const root = data;
  for (const path of executables) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), fixtureBinary, { mode: 0o555 });
  }
  const files = await receiptFiles(
    root,
    executables.map((path) => ({
      path,
      size: fixtureBinary.length,
      sha256: fixtureDigest,
    })),
    new Set(executables),
  );
  const receipt = {
    version: manifest.versionRange.min,
    target: "darwin-arm64",
    source: "https://example.test/fixture",
    archiveSha256: fixtureDigest,
    teamId: manifest.verify.appleTeamId,
    verifiedAt: new Date().toISOString(),
    quarantined: false,
    files,
  };
  const checkTeam = vi.fn(async (path: string) => {
    if (path === join(root, "codex-path/rg"))
      throw new Error("Invalid signature");
  });
  await expect(
    verifyReceipt(root, manifest, receipt, checkTeam),
  ).rejects.toThrow("Invalid signature");
  expect(checkTeam.mock.calls.map(([path]) => path)).toEqual(
    executables.map((path) => join(root, path)),
  );
});

it("retries timed-out probes soon, keeps a usable receipt, and bounds the retry budget", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-retry-"));
  const installed = fixtureReleases(data, async () => "1.0.0");
  installed.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current).toBeDefined(),
  );
  await installed.stop();
  const probe = vi.fn(async () => {
    throw new RuntimeProbeTimeout("Try again");
  });
  const restarted = fixtureReleases(
    data,
    async () => "1.0.0",
    undefined,
    probe,
    { retryDelaysMs: [5, 10, 15] },
  );
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(4));
  expect(restarted.status().claude.current?.version).toBe("1.0.0");
  await new Promise((done) => setTimeout(done, 60));
  expect(probe).toHaveBeenCalledTimes(4);
  await restarted.stop();
  const recovery = fixtureReleases(data, async () => "1.0.0");
  recovery.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(recovery.status().claude).toMatchObject({
      current: { version: "1.0.0" },
      checking: false,
    }),
  );
  expect(recovery.status().claude.error).toBeUndefined();
  await recovery.stop();
});

it("serves verified rollback while the repair download is still pending", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-repair-"));
  let latest = "1.0.0";
  const installed = fixtureReleases(data, async () => latest);
  installed.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  latest = "1.1.0";
  installed.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.update?.phase).toBe("ready"),
  );
  installed.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  await installed.stop();
  const path = installed.status().claude.current!.path;
  const { chmod } = await import("node:fs/promises");
  await chmod(path, 0o700);
  await writeFile(
    path,
    fixtureBinary.map((byte) => byte ^ 1),
  );
  await chmod(path, 0o555);
  let finishDownload!: (value: Response) => void;
  const download = vi.fn(
    () =>
      new Promise<Response>((done) => {
        finishDownload = done;
      }),
  );
  const restarted = fixtureReleases(data, async () => latest, download);
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  expect(restarted.status().claude.current?.version).toBe("1.0.0");
  expect(restarted.resolve("claude")?.version).toBe("1.0.0");
  expect(restarted.status().claude.rolledBack).toBe(true);
  finishDownload(new Response(fixtureBinary));
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      current: { version: latest },
      checking: false,
    }),
  );
  await restarted.stop();
});

it("does not push install changes on lease acquisition or idempotent release", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-lease-"));
  const installed = fixtureReleases(data, async () => "1.0.0");
  installed.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude).toMatchObject({
      current: { version: "1.0.0" },
      checking: false,
    }),
  );
  const changed = vi.fn();
  installed.onChanged(changed);
  const lease = installed.resolve("claude")!;
  expect(installed.status().claude.activeTurns).toBe(1);
  lease.release();
  lease.release();
  expect(installed.status().claude.activeTurns).toBe(0);
  expect(changed).not.toHaveBeenCalled();
  await installed.stop();
});

it.each([false, true])(
  "resumes after a download idle timeout without a fixed overall transfer cap (transport bridge: %s)",
  async (bridge) => {
    data = await mkdtemp(join(tmpdir(), "managed-idle-"));
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (new Headers(init.headers).has("range")) {
        return new Response(fixtureBinary.slice(2), {
          status: 206,
          headers: { "content-range": `bytes 2-4/5` },
        });
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(fixtureBinary.slice(0, 2));
          },
        }),
      );
    });
    const network = runtimeNetwork(fetch);
    const download = bridge
      ? updaterFetch((request) => network.request(request))
      : fetch;
    const manifest = runtimeManifests(download).claude;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const work = installRuntime(
        download,
        manifest,
        {
          url: "https://downloads.claude.ai/fixture",
          size: fixtureBinary.length,
          sha256: fixtureDigest,
          packaging: "binary",
        },
        "2.1.332",
        "darwin-arm64",
        join(data, "stage"),
        join(data, "installed"),
        () => {},
        {
          checkTeam: async () => {},
          probe: async () => {},
          quarantined: async () => false,
        },
      );
      // Wait for the first chunk to be written before advancing the idle clock.
      await vi.waitFor(async () =>
        expect((await readFile(join(data!, "stage", "download"))).length).toBe(
          2,
        ),
      );
      await vi.advanceTimersByTimeAsync(30_001);
      await work;
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(await readFile(join(data, "installed", "claude"))).toEqual(
        Buffer.from(fixtureBinary),
      );
      expect((fetch.mock.calls[0]![1].signal as AbortSignal).aborted).toBe(
        true,
      );
    } finally {
      network.stop();
      vi.useRealTimers();
    }
  },
);

it("retains a pinned damaged path until release, then repairs without waiting for the periodic check", async () => {
  data = await mkdtemp(join(tmpdir(), "managed-pinned-repair-"));
  let latest = "1.0.0";
  const installed = fixtureReleases(data, async () => latest);
  installed.action({ type: "install", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  latest = "1.1.0";
  installed.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.update?.phase).toBe("ready"),
  );
  installed.action({ type: "apply-update", runtime: "claude" });
  await vi.waitFor(() =>
    expect(installed.status().claude.current?.version).toBe(latest),
  );
  await installed.stop();
  const path = installed.status().claude.current!.path;
  const { chmod } = await import("node:fs/promises");
  await chmod(path, 0o700);
  await writeFile(path, "tampered");
  let retained = [latest];
  const fetch = vi.fn(async () => new Response(fixtureBinary));
  const restarted = fixtureReleases(
    data,
    async () => latest,
    fetch,
    undefined,
    { retained: () => retained },
  );
  restarted.action({ type: "check-updates", runtime: "claude" });
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      current: { version: "1.0.0" },
      checking: false,
    }),
  );
  expect(await readFile(path, "utf8")).toBe("tampered");
  expect(fetch).not.toHaveBeenCalled();
  retained = [];
  restarted.retentionChanged();
  await vi.waitFor(() =>
    expect(restarted.status().claude).toMatchObject({
      current: { version: latest },
      checking: false,
    }),
  );
  expect(await readFile(path)).toEqual(Buffer.from(fixtureBinary));
  expect(restarted.status().claude.update).toBeUndefined();
  await restarted.stop();
});
