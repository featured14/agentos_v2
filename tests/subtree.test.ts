import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { stopSubtree } from "../src/agent/subtree";
import { groupMembers } from "../src/core/group-members";

vi.mock("../src/core/group-members", () => ({
  groupMembers: vi.fn().mockRejectedValue(new Error("Enumeration unavailable")),
}));

it("still reaches SIGKILL and waits for the root to exit without a group listing", async () => {
  const child = spawn(
    process.execPath,
    [
      "-e",
      'process.on("SIGTERM", () => {}); process.send("ready"); setInterval(() => {}, 1000)',
    ],
    { stdio: ["ignore", "ignore", "ignore", "ipc"] },
  );
  const closed = once(child, "close");
  try {
    await once(child, "message");
    const pid = child.pid;
    if (!pid) throw new Error("Missing child PID");
    await stopSubtree(
      pid,
      100,
      () => child.signalCode === null && child.exitCode === null,
    );
    expect(groupMembers).toHaveBeenCalled();
    expect(child.signalCode).toBe("SIGKILL");
  } finally {
    child.kill("SIGKILL");
    await closed;
  }
});
