import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { access, constants, readdir, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { seatbeltAvailable } from "../core/seatbelt";
import { signalGroup } from "../core/process-group";
import type { Detection, RuntimeId } from "../shared/runtimes";
import type { CheckProvider } from "../core/startup";

export const searchPaths = () => [
  ...new Set(
    [
      ...(process.env.PATH ?? "").split(":"),
      "/usr/bin",
      "/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      join(homedir(), ".local/bin"),
    ].filter(isAbsolute),
  ),
];

export async function findExecutable(name: string) {
  for (const dir of searchPaths()) {
    const path = join(dir, name);
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {
      /* Try the next directory. */
    }
  }
}

/** Where version managers keep each Node version's binary, relative to the
 *  home folder: a GUI-launched app's PATH usually lacks them. */
const nodeManagers = [
  [".nvm/versions/node", "bin/node"],
  [".local/share/fnm/node-versions", "installation/bin/node"],
  [".volta/tools/image/node", "bin/node"],
] as const;

/** A Node binary for the tool bridge helper: the one on PATH, else the
 *  newest Node 22 or later a version manager installed. */
export async function findNode(home = homedir(), find = findExecutable) {
  const onPath = await find("node");
  if (onPath) return onPath;
  const found: { version: number[]; path: string }[] = [];
  for (const [root, binary] of nodeManagers) {
    const entries = await readdir(join(home, root)).catch(() => []);
    for (const entry of entries) {
      const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(entry);
      if (!match || Number(match[1]) < 22) continue;
      const path = join(home, root, entry, binary);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile())
          found.push({ version: match.slice(1).map(Number), path });
      } catch {
        /* Not an installed version. */
      }
    }
  }
  found.sort(
    (a, b) =>
      b.version[0]! - a.version[0]! ||
      b.version[1]! - a.version[1]! ||
      b.version[2]! - a.version[2]!,
  );
  return found[0]?.path;
}

function detectVersion(path: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(path, ["--version"], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      cwd: homedir(),
      env: { PATH: searchPaths().join(":"), HOME: homedir() },
    });
    let output = "";
    function abort() {
      clearTimeout(timer);
      try {
        if (child.pid !== undefined) signalGroup(child.pid, "SIGKILL");
      } catch {
        // If signaling fails, the version is still unavailable.
      } finally {
        child.stdout.destroy();
        resolve(undefined);
      }
    }
    const timer = setTimeout(abort, 3000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (Buffer.byteLength(output) > 4096) abort();
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(
        code === 0
          ? output.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0]
          : undefined,
      );
    });
  });
}

export async function detectRuntime(
  id: RuntimeId,
  find = findExecutable,
): Promise<Detection> {
  const path = await find(id);
  return path ? { path, version: await detectVersion(path) } : null;
}

export function runtimeCheck(
  id: RuntimeId,
  label: string,
  detect: (id: RuntimeId) => Promise<Detection>,
): CheckProvider {
  return {
    id,
    label,
    async run() {
      const found = await detect(id);
      return found?.version
        ? { state: "pass", detail: `${found.path} · v${found.version}` }
        : {
            state: "warning",
            detail: found
              ? `${found.path} · Version unavailable. Run ${id} --version in Terminal.`
              : `Not found. Install ${label} and make ${id} available on PATH.`,
          };
    },
  };
}

export const sandboxCheck: CheckProvider = {
  id: "sandbox",
  label: "Sandbox launcher",
  async run() {
    return (await seatbeltAvailable())
      ? { state: "pass", detail: "Seatbelt can confine runtime processes." }
      : {
          state: "warning",
          detail: "Seatbelt is unavailable. Live chat is disabled.",
        };
  },
};
