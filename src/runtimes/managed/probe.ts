import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  sandboxExec,
  seatbeltAvailable,
  seatbeltProfile,
} from "../../core/seatbelt";
import { command, RuntimeCommandTimeout } from "../process";
import type { RuntimeBinaryManifest } from "./manifest";

export class RuntimeProbeTimeout extends Error {}

export async function probeRuntime(
  root: string,
  manifest: RuntimeBinaryManifest,
  expected: string,
) {
  const home = await mkdtemp(join(tmpdir(), "agentos-runtime-probe-"));
  try {
    const scratch = await realpath(home);
    const cwd = join(scratch, "home");
    const temp = join(scratch, "tmp");
    await Promise.all([
      mkdir(cwd, { mode: 0o700 }),
      mkdir(temp, { mode: 0o700 }),
    ]);
    const runtimeRoot = await realpath(root);
    const bin = join(runtimeRoot, manifest.entrypoint);
    const args = [
      ...(manifest.disableSelfUpdate.args ?? []),
      ...manifest.probe.args,
    ];
    const confined = await seatbeltAvailable();
    const profile =
      seatbeltProfile({
        fullAccess: false,
        grants: [],
        protectedRoots: [runtimeRoot],
        writeProtectedRoots: [runtimeRoot],
        // Codex creates transient helper links even during --version.
        privateRoots: [scratch],
        runtimeBin: bin,
        runtimePackage: manifest.packageRoot ? runtimeRoot : undefined,
      }) + "(deny network*)\n";
    const result = await command(
      confined ? sandboxExec : bin,
      confined ? ["-p", profile, bin, ...args] : args,
      {
        cwd,
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "en_US.UTF-8",
          TMPDIR: temp,
          CLAUDE_CODE_TMPDIR: temp,
          ...manifest.accountEnv(cwd),
          ...manifest.disableSelfUpdate.env,
        },
        timeout: 45_000,
        group: "inherit",
      },
    );
    if (result.code !== 0 || manifest.probe.parse(result.output) !== expected) {
      throw new Error("Runtime version probe did not match the release.");
    }
  } catch (error) {
    if (error instanceof RuntimeCommandTimeout)
      throw new RuntimeProbeTimeout(
        "Runtime version check timed out. Retry the check.",
      );
    throw error;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
