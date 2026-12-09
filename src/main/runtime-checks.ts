import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { access, constants, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { CheckProvider } from "../core/startup";

const execute = promisify(execFile);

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

export function runtimeCheck(
  id: "claude" | "codex",
  label: string,
  find = findExecutable,
  version = async (path: string) => {
    const { stdout } = await execute(path, ["--version"], {
      timeout: 3000,
      maxBuffer: 4096,
      killSignal: "SIGKILL",
      cwd: homedir(),
      env: { PATH: searchPaths().join(":"), HOME: homedir() },
    });
    return stdout.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0];
  },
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
