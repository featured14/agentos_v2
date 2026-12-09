import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

export function signalGroup(
  group: number,
  signal: NodeJS.Signals | 0,
): boolean {
  if (!Number.isSafeInteger(group) || group <= 1)
    throw new Error("Invalid process group");
  return signalProcess(-group, signal);
}

export function signalProcess(
  pid: number,
  signal: NodeJS.Signals | 0,
): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH")
      return false;
    throw error;
  }
}

export async function groupMembers(group: number) {
  // BSD and GNU ps both expose PGID, but their -g selection differs.
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,pgid=,stat="], {
    timeout: 1000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.split("\n").flatMap((line) => {
    const [pid, parent, pgid, state] = line.trim().split(/\s+/);
    return Number(pgid) === group &&
      Number(pid) > 1 &&
      state &&
      !state.startsWith("Z")
      ? [{ pid: Number(pid), parent: Number(parent) }]
      : [];
  });
}

async function groupAlive(group: number): Promise<boolean> {
  try {
    if (!signalGroup(group, 0)) return false;
  } catch {
    // A group with only an exiting leader can fail a signal probe on macOS.
  }
  return (await groupMembers(group)).length > 0;
}

export async function reapGroup(
  group: number,
  graceMs: number,
): Promise<boolean> {
  for (const [signal, waitMs] of [
    ["SIGTERM", graceMs],
    ["SIGKILL", 1500],
  ] as const) {
    try {
      signalGroup(group, signal);
    } catch {
      // Verify independently even if delivery failed.
    }
    const deadline = performance.now() + waitMs;
    do {
      try {
        if (!(await groupAlive(group))) return true;
      } catch {
        // A failed inspection is not evidence of cleanup. Still escalate.
      }
      if (performance.now() >= deadline) break;
      await delay(Math.min(100, Math.max(0, deadline - performance.now())));
    } while (true);
  }
  return false;
}
