import { workerData } from "node:worker_threads";

if (typeof workerData !== "number" || !Number.isFinite(workerData)) {
  throw new Error("Invalid demo duration");
}
const end = performance.now() + workerData;
while (performance.now() < end) {
  // Intentionally busy. This thread is only used by the echo demo.
}
