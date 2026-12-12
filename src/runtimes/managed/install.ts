import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import {
  artifactSize,
  fetchRelease,
  sha256,
  type Fetch,
  type Release,
} from "./catalog";
import type { RuntimeBinaryManifest } from "./manifest";
import { probeRuntime } from "./probe";
import {
  quarantined,
  receiptFiles,
  tool,
  verifyArtifact,
  verifyTeam,
  verifyTree,
  type Receipt,
} from "./verify";

type Progress = (phase: "downloading" | "verifying", progress?: number) => void;
export const downloadIdleMs = 30_000;

function limitBytes(limit: number, progress?: (bytes: number) => void) {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (total > limit)
        return done(new Error("Runtime download exceeded its expected size."));
      progress?.(total);
      done(null, chunk);
    },
  });
}

async function* responseChunks(body: NonNullable<Response["body"]>) {
  const reader = body.getReader();
  try {
    for (;;) {
      let timer: NodeJS.Timeout | undefined;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Runtime download stalled.")),
            downloadIdleMs,
          );
        }),
      ]).finally(() => clearTimeout(timer));
      if (done) return;
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

async function download(
  fetch: Fetch,
  hosts: readonly string[],
  release: Release,
  destination: string,
  report: Progress,
) {
  const size = artifactSize.parse(release.size);
  report("downloading", 0);
  for (let attempt = 0; attempt < 2; attempt++) {
    const offset = await lstat(destination).then(
      (file) => file.size,
      () => 0,
    );
    if (offset === size) return;
    const controller = new AbortController();
    const headerTimer = setTimeout(
      () => controller.abort(new Error("Runtime download stalled.")),
      downloadIdleMs,
    );
    const response = await fetchRelease(fetch, hosts, release.url, {
      headers: offset ? { Range: `bytes=${offset}-` } : {},
      signal: controller.signal,
    }).finally(() => clearTimeout(headerTimer));
    const resume = response.status === 206;
    if (
      !response.body ||
      (resume &&
        (!offset ||
          response.headers.get("content-range") !==
            `bytes ${offset}-${size - 1}/${size}`)) ||
      (!resume && response.status !== 200)
    ) {
      await response.body?.cancel();
      throw new Error("Runtime server returned an invalid download range.");
    }
    const start = resume ? offset : 0;
    try {
      await pipeline(
        Readable.from(responseChunks(response.body)),
        limitBytes(size - start, (bytes) =>
          report("downloading", (start + bytes) / size),
        ),
        createWriteStream(destination, {
          flags: resume ? "a" : "w",
          mode: 0o600,
        }),
      );
    } catch (error) {
      controller.abort();
      if (attempt === 1) throw error;
      continue;
    }
  }
}

async function extract(archive: string, root: string) {
  const options = {
    env: { LC_ALL: "C" },
    timeout: 90_000,
    maxBuffer: 128 * 1024,
  };
  const { stdout } = await tool("/usr/bin/tar", ["-tvzf", archive], options);
  const seen = new Set<string>();
  let total = 0;
  for (const line of stdout.trimEnd().split("\n")) {
    const item =
      /^([d-])[rwx-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+[\d:]+\s+([A-Za-z0-9._/-]+)$/.exec(
        line,
      );
    if (!item) throw new Error("Runtime archive contains an unsafe entry.");
    const path = item[3]!.replace(/\/$/, "");
    const parts = path.split("/");
    if (
      parts.some((part) => !part || part === "." || part === "..") ||
      seen.has(path) ||
      path === "install.json"
    ) {
      throw new Error("Runtime archive contains an invalid path.");
    }
    seen.add(path);
    total += Number(item[2]);
    if (seen.size > 512 || total > 768 * 1024 * 1024)
      throw new Error("Runtime archive exceeds the extraction limit.");
  }
  // Keep bsdtar's default absolute path, dot-dot and symlink protections.
  await tool(
    "/usr/bin/tar",
    [
      "-xzf",
      archive,
      "-C",
      root,
      "--no-same-owner",
      "--no-same-permissions",
      "--no-acls",
      "--no-fflags",
    ],
    options,
  );
}

export const runtimeVerification = {
  checkTeam: verifyTeam,
  probe: probeRuntime,
  quarantined,
};

export async function installRuntime(
  fetch: Fetch,
  manifest: RuntimeBinaryManifest,
  release: Release,
  version: string,
  target: string,
  staging: string,
  destination: string,
  report: Progress,
  dependencies = runtimeVerification,
): Promise<Receipt> {
  const archive = join(staging, "download");
  const root = join(staging, "runtime");
  try {
    await mkdir(staging, { mode: 0o700 });
    if (
      release.crossCheck &&
      sha256.parse(release.sha256) !== release.crossCheck.sha256
    ) {
      throw new Error("Runtime release checksums disagree.");
    }
    await download(
      fetch,
      manifest.source.allowedHosts,
      release,
      archive,
      report,
    );
    report("verifying");
    await verifyArtifact(archive, release);
    let quarantine = await dependencies.quarantined(archive);
    if (quarantine && release.packaging !== "binary") {
      throw new Error(
        "macOS marked the runtime archive as quarantined. The archive was not unpacked.",
      );
    }
    await mkdir(root, { mode: 0o700 });
    if (release.packaging === "tar.gz") {
      await extract(archive, root);
    } else {
      const binary = join(root, manifest.entrypoint);
      if (release.packaging === "binary") await rename(archive, binary);
      else {
        const unpacked = release.unpacked;
        if (!unpacked) throw new Error("Missing unpacked runtime checksum.");
        await pipeline(
          createReadStream(archive),
          createZstdDecompress(),
          limitBytes(artifactSize.parse(unpacked.size)),
          createWriteStream(binary, { mode: 0o600, flags: "wx" }),
        );
        await verifyArtifact(binary, unpacked);
      }
    }
    const { files, signed } = await verifyTree(
      root,
      manifest,
      version,
      target,
      dependencies.checkTeam,
    );
    for (const { path } of files) {
      const executable = signed.has(path);
      if (executable && (await dependencies.quarantined(join(root, path))))
        quarantine = true;
      await chmod(join(root, path), executable ? 0o555 : 0o444);
    }
    await dependencies.probe(root, manifest, version);
    const receipt: Receipt = {
      version,
      target,
      source: release.url,
      archiveSha256: release.sha256,
      teamId: manifest.verify.appleTeamId,
      verifiedAt: new Date().toISOString(),
      quarantined: quarantine,
      files: await receiptFiles(root, files, signed),
    };
    await writeFile(join(root, "install.json"), JSON.stringify(receipt), {
      mode: 0o444,
      flag: "wx",
    });
    await rename(root, destination);
    return receipt;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
