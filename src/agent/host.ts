import { agentBus } from "../core/agent-bus";
import { signalGroup } from "../core/process-group";
import { RunQueue } from "./run-queue";

let queue: RunQueue | undefined;
const bus = agentBus((frame) => {
  if (process.connected) process.send?.(frame, () => {});
});
bus.onRequest = (request) => {
  if (request.type === "start") {
    if (queue) throw new Error("Already started");
    queue = new RunQueue(request.settings, (event) => bus.emit(event));
    return { type: "ready" };
  }
  if (!queue) throw new Error("Not ready");
  if (request.type === "echo") return { type: "echo", text: request.text };
  if (request.type === "stopSubagent")
    return { type: "stopped", found: queue.stop(request.runId) };
  return { type: "accepted", count: queue.submit(request.count, request) };
};
process.on("message", (message) => {
  void bus.receive(message);
});
process.on("disconnect", () => {
  // The host is the group leader. This also cleans up cooperative children
  // when IPC disappears before the supervisor can send its normal signals.
  signalGroup(process.pid, "SIGKILL");
});
