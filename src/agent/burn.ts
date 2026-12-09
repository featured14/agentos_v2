import { workerData } from "node:worker_threads";

if (typeof workerData !== "number" || !Number.isFinite(workerData)) {
  throw new Error("Invalid workload duration");
}
const end = performance.now() + workerData;
while (performance.now() < end) {
  // Intentionally busy. This workload exercises CPU-bound worker shutdown.
}
