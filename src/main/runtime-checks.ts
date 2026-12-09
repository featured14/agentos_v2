import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { access, constants, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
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

async function findExecutable(name: string) {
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
    const available = await access(
      "/usr/bin/sandbox-exec",
      constants.X_OK,
    ).then(
      () => true,
      () => false,
    );
    return {
      state: "warning",
      detail: available
        ? "sandbox-exec is available. The executor is not built yet."
        : "sandbox-exec was not found. Execution is unavailable.",
    };
  },
};
