import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { access, constants, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { signalGroup } from "../core/process-group";
import type { CheckProvider } from "../core/startup";

const searchPaths = () => [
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

export function runtimeCheck(
  id: "claude" | "codex",
  label: string,
  find = findExecutable,
  version = detectVersion,
): CheckProvider {
  return {
    id,
    label,
    async run() {
      const path = await find(id);
      if (!path)
        return {
          state: "warning",
          detail: `Not found. Install ${label} and make ${id} available on PATH.`,
        };
      const installed = await version(path).catch(() => undefined);
      return installed
        ? {
            state: "pass",
            detail: `${path} · v${installed} · Sign-in not checked`,
          }
        : {
            state: "warning",
            detail: `${path} · Version unavailable. Run ${id} --version in Terminal.`,
          };
    },
  };
}

export const runtimeChecks: CheckProvider[] = [
  runtimeCheck("claude", "Claude Code"),
  runtimeCheck("codex", "Codex"),
  {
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
  },
  {
    id: "credentials",
    label: "Credentials",
    run: () => ({
      state: "warning",
      detail: "Account provisioning is not available in this release.",
    }),
  },
];
