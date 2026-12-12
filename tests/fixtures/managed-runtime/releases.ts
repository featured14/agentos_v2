import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { RuntimeId } from "../../../src/shared/runtimes";
import type { Fetch } from "../../../src/runtimes/managed/catalog";
import { runtimeManifests } from "../../../src/runtimes/managed/manifest";
import { managedRuntimes } from "../../../src/runtimes/managed/updates";

export const fixtureBinary = Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe, 0x00);
export const fixtureDigest = createHash("sha256")
  .update(fixtureBinary)
  .digest("hex");

export function fixtureReleases(
  data: string,
  latest: (id: RuntimeId) => Promise<string>,
  fetch: Fetch = async () => new Response(fixtureBinary),
  probe = async () => {},
  options: {
    retryDelaysMs?: number[];
    retained?: (id: RuntimeId) => string[];
    startupKeep?: (id: RuntimeId) => string[];
    canRetire?: (id: RuntimeId, version: string) => Promise<boolean>;
  } = {},
) {
  const manifests = runtimeManifests(fetch);
  for (const id of ["claude", "codex"] as const) {
    const manifest = manifests[id];
    manifest.targets = {
      fixture: {
        os: process.platform === "darwin" ? "darwin" : "linux",
        arch: process.arch === "x64" ? "x64" : "arm64",
      },
    };
    manifest.versionRange = { min: "1.0.0", testedUpTo: "1.1.0" };
    manifest.verify.layout = "single-binary";
    manifest.verify.executables = [id];
    manifest.entrypoint = id;
    manifest.source.allowedHosts = ["runtime.example.test"];
    manifest.source.latest = () => latest(id);
    manifest.source.release = async (version) => ({
      url: `https://runtime.example.test/${id}/${version}`,
      size: fixtureBinary.length,
      sha256: fixtureDigest,
      packaging: "binary",
    });
  }
  return managedRuntimes(data, fetch, {
    ...options,
    manifests,
    verification: {
      // A hold file keeps verification busy so a test can see the switching state.
      checkTeam: async () => {
        while (
          await access(join(data, "fixture-hold")).then(
            () => true,
            () => false,
          )
        )
          await new Promise((done) => setTimeout(done, 50));
      },
      probe,
      quarantined: async () => false,
    },
  });
}
