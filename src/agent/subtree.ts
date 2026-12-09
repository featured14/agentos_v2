import { setTimeout as delay } from "node:timers/promises";
import { groupMembers, signalProcess } from "../core/process-group";

export async function stopSubtree(
  root: number,
  graceMs: number,
): Promise<void> {
  const targets = new Set([root]);
  async function members() {
    const group = await groupMembers(process.pid);
    // Keep known descendants even if the run root exited and they were adopted.
    let previousSize;
    do {
      previousSize = targets.size;
      for (const { pid, parent } of group) {
        if (targets.has(parent)) targets.add(pid);
      }
    } while (targets.size !== previousSize);
    return group.filter(({ pid }) => targets.has(pid));
  }

  for (const { pid } of await members()) signalProcess(pid, "SIGTERM");
  const deadline = performance.now() + graceMs;
  while (true) {
    const live = await members();
    if (live.length === 0) return;
    if (performance.now() >= deadline) {
      for (const { pid } of live) signalProcess(pid, "SIGKILL");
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
