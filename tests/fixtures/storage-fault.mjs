// Uses the real storage worker and SQLite; only the failure injection is a fixture.
import { parentPort, workerData } from "node:worker_threads";
import { existsSync, readFileSync, unlinkSync } from "node:fs";

parentPort.on("message", (frame) => {
  const marker = workerData + ".action";
  if (frame.kind !== "request" || !existsSync(marker)) return;
  const action = readFileSync(marker, "utf8");
  unlinkSync(marker);
  if (action === "crash") process.exit(1);
  if (action === "hang")
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
await import(new URL("../../out/storage/worker.js", import.meta.url).href);
