import { Worker } from "node:worker_threads";
import { join } from "node:path";

const [kind, duration] = process.argv.slice(2);
const ms = Number(duration);
if (kind === "cpu") {
  new Worker(join(__dirname, "burn.js"), { workerData: ms });
} else {
  const allocation =
    kind === "memory" ? Buffer.alloc(96 * 1024 * 1024, 1) : null;
  setTimeout(() => {
    allocation?.at(0);
  }, ms);
}
