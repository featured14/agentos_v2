import { setTimeout as delay } from "node:timers/promises";
import { groupMembers } from "../core/group-members";
import { signalProcess } from "../core/process-group";

export async function stopSubtree(
  root: number,
  graceMs: number,
  rootAlive: () => boolean,
): Promise<void> {
  if (!Number.isSafeInteger(root) || root <= 1)
    throw new Error("Invalid subagent PID");
  const targets = new Set([root]);

  function signal(pid: number, sig: NodeJS.Signals | 0): boolean {
    try {
      return signalProcess(pid, sig);
    } catch {
      // A failure is not proof of exit and must not prevent signalling peers.
      return true;
    }
  }

  async function members() {
    let group;
    try {
      group = await groupMembers(process.pid);
    } catch {
      // Enumeration is optional. Still stop the run and any descendants we
      // already discovered, and wait for confirmation before freeing its slot.
      return [...targets].filter((pid) =>
        pid === root ? rootAlive() : signal(pid, 0),
      );
    }
    // Keep known descendants even if the run root exited and they were adopted.
    let previousSize;
    do {
      previousSize = targets.size;
      for (const { pid, parent } of group) {
        if (targets.has(parent)) targets.add(pid);
      }
    } while (targets.size !== previousSize);
    const live = group
      .map(({ pid }) => pid)
      .filter((pid) => pid !== root && targets.has(pid));
    if (rootAlive()) live.push(root);
    return live;
  }

  for (const pid of await members()) signal(pid, "SIGTERM");
  const deadline = performance.now() + graceMs;
  while (true) {
    const live = await members();
    if (live.length === 0) return;
    if (performance.now() >= deadline) {
      for (const pid of live) signal(pid, "SIGKILL");
      break;
    }
    await delay(Math.min(100, Math.max(0, deadline - performance.now())));
  }
  const killedBy = performance.now() + 1500;
  while ((await members()).length > 0) {
    if (performance.now() >= killedBy)
      throw new Error("Run subtree still alive");
    await delay(50);
  }
}
