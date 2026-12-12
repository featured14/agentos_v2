import { z } from "zod";
import type { RuntimeId } from "../../shared/runtimes";
import {
  artifactSize,
  catalogReader,
  fetchRelease,
  sha256,
  stableVersion,
  type Fetch,
  type Release,
} from "./catalog";

interface Target {
  os: "darwin" | "linux";
  arch: "arm64" | "x64";
}

export interface RuntimeBinaryManifest {
  id: string;
  label: string;
  targets: Record<string, Target>;
  source: {
    latest(channel: string): Promise<string>;
    release(version: string, target: string): Promise<Release>;
    channels: readonly string[];
    defaultChannel: string;
    allowedHosts: readonly string[];
  };
  verify: {
    appleTeamId: string;
    executables: readonly string[];
    layout:
      | "single-binary"
      | { manifestFile: string; supportedLayoutVersions: readonly number[] };
  };
  entrypoint: string;
  packageRoot?: boolean;
  probe: { args: readonly string[]; parse(output: string): string };
  versionRange: { min: string; testedUpTo: string };
  disableSelfUpdate: { env?: Record<string, string>; args?: readonly string[] };
  accountEnv(accountDir: string): Record<string, string>;
}

export const disableClaudeUpdates = {
  DISABLE_AUTOUPDATER: "1",
  DISABLE_UPDATES: "1",
  DISABLE_TELEMETRY: "1",
};

export const disableCodexUpdates = ["-c", "check_for_update_on_startup=false"];

const os = "darwin";
export const releaseHosts = {
  claude: ["downloads.claude.ai", "storage.googleapis.com"],
  codex: [
    "releases.openai.com",
    "api.github.com",
    "github.com",
    "release-assets.githubusercontent.com",
  ],
};
const stable = { channels: ["stable"], defaultChannel: "stable" };
const probe = {
  args: ["--version"],
  parse: (output: string) =>
    stableVersion.parse(output.match(/\b\d+\.\d+\.\d+(?=\s|$)/)?.[0]),
};

const claudeMetadata = z.object({
  version: stableVersion,
  platforms: z.record(
    z.string(),
    z.object({ checksum: sha256, size: artifactSize }),
  ),
});
const codexMetadata = z.object({
  tag_name: z.string().regex(/^rust-v[\d.]+$/),
  prerelease: z.boolean().optional(),
  draft: z.boolean().optional(),
  assets: z.array(
    z.object({
      name: z.string(),
      digest: z.string().nullable().optional(),
      size: artifactSize.optional(),
    }),
  ),
});

export function runtimeManifests(
  fetch: Fetch,
  directory?: string,
): Record<RuntimeId, RuntimeBinaryManifest> {
  const { claude: claudeHosts, codex: codexHosts } = releaseHosts;
  const claudeRoot = "https://downloads.claude.ai/claude-code-releases";
  const codexRoot = "https://releases.openai.com/codex";
  const githubApi = "https://api.github.com/repos/openai/codex/releases";
  const claudeGet = catalogReader(fetch, claudeHosts, directory);
  const codexGet = catalogReader(fetch, codexHosts, directory);

  async function codexCatalog(key: string, url: string) {
    const release = codexMetadata.parse(JSON.parse(await codexGet(key, url)));
    if (release.prerelease || release.draft)
      throw new Error("Expected a stable Codex release.");
    return {
      ...release,
      version: stableVersion.parse(release.tag_name.slice(6)),
    };
  }

  return {
    claude: {
      id: "claude",
      label: "Claude Code",
      targets: {
        "darwin-arm64": { os, arch: "arm64" },
        "darwin-x64": { os, arch: "x64" },
      },
      source: {
        ...stable,
        allowedHosts: claudeHosts,
        latest: async () =>
          stableVersion.parse(
            (await claudeGet("claude-stable", `${claudeRoot}/stable`)).trim(),
          ),
        async release(version, target) {
          stableVersion.parse(version);
          if (!/^darwin-(arm64|x64)$/.test(target))
            throw new Error("Unsupported Claude target.");
          const root = `${claudeRoot}/${version}`;
          async function metadata(file: string) {
            const list = claudeMetadata.parse(
              JSON.parse(await claudeGet(`claude-${file}`, `${root}/${file}`)),
            );
            const platform = list.platforms[target];
            if (list.version !== version || !platform) {
              throw new Error(
                "Claude release list does not match the requested version and target.",
              );
            }
            const { size, checksum } = platform;
            return { size, sha256: checksum };
          }
          const binary = await metadata("manifest.json");
          try {
            const compressed = await metadata("manifest.zst.json");
            return {
              ...compressed,
              url: `${root}/${target}/claude.zst`,
              packaging: "binary.zst",
              unpacked: binary,
            };
          } catch {
            return {
              ...binary,
              url: `${root}/${target}/claude`,
              packaging: "binary",
            };
          }
        },
      },
      verify: {
        appleTeamId: "Q6L2SF6YDW",
        executables: ["claude"],
        layout: "single-binary",
      },
      entrypoint: "claude",
      probe,
      versionRange: { min: "2.1.322", testedUpTo: "2.1.322" },
      disableSelfUpdate: { env: disableClaudeUpdates },
      accountEnv: (dir) => ({ HOME: dir, CLAUDE_CONFIG_DIR: dir }),
    },
    codex: {
      id: "codex",
      label: "Codex",
      targets: {
        "aarch64-apple-darwin": { os, arch: "arm64" },
        "x86_64-apple-darwin": { os, arch: "x64" },
      },
      source: {
        ...stable,
        allowedHosts: codexHosts,
        async latest() {
          const release = await codexCatalog(
            "codex-latest",
            `${codexRoot}/channels/latest`,
          ).catch(() => codexCatalog("codex-latest", `${githubApi}/latest`));
          return release.version;
        },
        async release(version, target) {
          stableVersion.parse(version);
          if (!/^(aarch64|x86_64)-apple-darwin$/.test(target))
            throw new Error("Unsupported Codex target.");
          const name = `codex-package-${target}.tar.gz`;
          async function from(
            root: string,
            metadataUrl: string,
          ): Promise<Release> {
            const release = await codexCatalog("codex-release", metadataUrl);
            if (release.version !== version)
              throw new Error("Codex release version mismatch.");
            const asset = release.assets.find((entry) => entry.name === name);
            const digest = sha256.parse(
              asset?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1],
            );
            const sums = await codexGet(
              "codex-sha256sums",
              `${root}/codex-package_SHA256SUMS`,
            );
            const matches = sums.split(/\r?\n/).flatMap((line) => {
              const entry = line.match(/^([a-f0-9]{64}) +\*?([^\s]+)$/);
              return entry?.[2] === name ? [entry[1]] : [];
            });
            if (matches.length !== 1 || matches[0] !== digest)
              throw new Error("Codex release checksums disagree.");
            const url = `${root}/${name}`;
            const size =
              asset?.size ??
              artifactSize.parse(
                Number(
                  (
                    await fetchRelease(fetch, codexHosts, url, {
                      method: "HEAD",
                    })
                  ).headers.get("content-length"),
                ),
              );
            return {
              url,
              size,
              sha256: digest,
              crossCheck: { sha256: matches[0] },
              packaging: "tar.gz",
            };
          }
          const vendor = `${codexRoot}/releases/${version}`;
          return from(vendor, `${vendor}/release.json`).catch(() =>
            from(
              `https://github.com/openai/codex/releases/download/rust-v${version}`,
              `${githubApi}/tags/rust-v${version}`,
            ),
          );
        },
      },
      verify: {
        appleTeamId: "2DC432GLL2",
        executables: [
          "bin/codex",
          "bin/codex-exec-server",
          "bin/codex-code-mode-host",
          "codex-path/rg",
        ],
        layout: {
          manifestFile: "codex-package.json",
          supportedLayoutVersions: [1],
        },
      },
      entrypoint: "bin/codex",
      packageRoot: true,
      probe,
      versionRange: { min: "0.177.3", testedUpTo: "0.177.3" },
      disableSelfUpdate: { args: disableCodexUpdates },
      accountEnv: (dir) => ({ HOME: dir, CODEX_HOME: dir }),
    },
  };
}
