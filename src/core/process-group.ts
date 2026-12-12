import { setTimeout as delay } from "node:timers/promises";
import { groupMembers } from "./group-members";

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

/**
 * Stops orphaned members of this host's process group after a runtime exits,
 * preserving the process trees of other live children.
 */
export async function sweepGroup(graceMs: number) {
  // Keep the listing helper and any runtime still running beside the one
  // that exited. Helpers orphaned when their runtime exited are swept.
  const others = async () => {
    const members = await groupMembers(process.pid);
    const kept = new Set([process.pid]);
    for (let grown = true; grown;) {
      grown = false;
      for (const { pid, parent } of members)
        if (!kept.has(pid) && kept.has(parent)) {
          kept.add(pid);
          grown = true;
        }
    }
    return members.filter(({ pid }) => !kept.has(pid)).map(({ pid }) => pid);
  };
  for (const [signal, waitMs] of [
    ["SIGTERM", graceMs],
    ["SIGKILL", 1500],
  ] as const) {
    let live = await others();
    if (!live.length) return;
    for (const pid of live) {
      try {
        signalProcess(pid, signal);
      } catch {
        // Verified below.
      }
    }
    const deadline = performance.now() + waitMs;
    while (performance.now() < deadline) {
      await delay(50);
      live = await others();
      if (!live.length) return;
    }
  }
  throw new Error("Runtime processes outlived their parent");
}
