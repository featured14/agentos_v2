import {
  parentPort as port,
  workerData,
  resourceLimits,
} from "node:worker_threads";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
const state = typeof workerData === "string" ? workerData : workerData.root;
const starts =
  Number(
    existsSync(state + ".starts") ? readFileSync(state + ".starts", "utf8") : 0,
  ) + 1;
writeFileSync(state + ".starts", String(starts));
if (typeof workerData === "string")
  port.postMessage({ version: 1, kind: "event", data: "ready" });
port.on("message", (frame) => {
  if (frame.kind === "ping") {
    port.postMessage({ version: 1, kind: "pong", id: frame.id });
    return;
  }
  if (existsSync(state + ".action")) {
    const action = readFileSync(state + ".action", "utf8");
    unlinkSync(state + ".action");
    if (action === "crash") process.exit(1);
    if (action === "hang")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  if (frame.op) {
    port.postMessage({
      id: frame.id,
      value: resourceLimits.maxOldGenerationSizeMb,
    });
    return;
  }
  if (frame.data.type === "storage.snapshot")
    port.postMessage({
      version: 1,
      kind: "reply",
      id: frame.id,
      data: { path: String(resourceLimits.maxOldGenerationSizeMb) },
    });
  else if (frame.data.type === "storage.close") {
    port.postMessage({ version: 1, kind: "reply", id: frame.id, data: null });
    port.close();
  }
});
