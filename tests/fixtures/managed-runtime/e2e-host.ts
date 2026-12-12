import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fetchRelease,
  releaseText,
} from "../../../src/runtimes/managed/catalog";
import { runtimeManifests } from "../../../src/runtimes/managed/manifest";
import { serveManagedRuntimes } from "../../../src/runtimes/managed/serve";
import { managedRuntimes } from "../../../src/runtimes/managed/updates";
import { tool } from "../../../src/runtimes/managed/verify";
import { fixtureBinary, fixtureDigest } from "./releases";

// Only external release data and platform trust/probes are fixtures. The server,
// supervisor, network bridge, installer, hashes, receipts and startup are real.
serveManagedRuntimes((data, fetch, options) => {
  const manifests = runtimeManifests(fetch);
  const codexArchive = (async () => {
    const root = join(data, "fixture-package");
    await mkdir(join(root, "bin"), { recursive: true });
    await writeFile(join(root, "bin/codex"), fixtureBinary);
    const archive = join(data, "fixture-codex.tar.gz");
    await tool("/usr/bin/tar", ["-czf", archive, "-C", root, "bin"], {
      env: {},
      timeout: 5000,
    });
    const bytes = await readFile(archive);
    return {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  })();
  for (const id of ["claude", "codex"] as const) {
    const manifest = manifests[id];
    const hosts = manifest.source.allowedHosts;
    const root = `https://${hosts[0]}/e2e/${id}`;
    manifest.targets = {
      fixture: {
        os: process.platform === "darwin" ? "darwin" : "linux",
        arch: process.arch === "x64" ? "x64" : "arm64",
      },
    };
    manifest.versionRange = { min: "1.0.0", testedUpTo: "1.2.0" };
    manifest.verify.layout = "single-binary";
    manifest.verify.executables = [manifest.entrypoint];
    manifest.source.latest = async () =>
      (
        await releaseText(await fetchRelease(fetch, hosts, `${root}/stable`))
      ).trim();
    manifest.source.release = async (version) => ({
      url: `${root}/${version}`,
      ...(id === "claude"
        ? { size: fixtureBinary.length, sha256: fixtureDigest }
        : await codexArchive),
      packaging: id === "claude" ? "binary" : "tar.gz",
    });
  }
  return managedRuntimes(data, fetch, {
    ...options,
    manifests,
    verification: {
      checkTeam: async () => {
        while (
          await access(join(data, "fixture-hold")).then(
            () => true,
            () => false,
          )
        )
          await new Promise((done) => setTimeout(done, 25));
      },
      probe: async () => {},
      quarantined: async () => false,
    },
  });
});
