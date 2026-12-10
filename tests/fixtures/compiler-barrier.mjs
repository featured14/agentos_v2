// A compiler wrapper for tests: waits until `count` builds have reached their
// compile step, then runs the real compiler, so the builds overlap for sure.
import { spawnSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [barrier, count, ...command] = process.argv.slice(2);
writeFileSync(join(barrier, String(process.pid)), "");
const deadline = Date.now() + 10_000;
while (readdirSync(barrier).length < Number(count)) {
  if (Date.now() > deadline) process.exit(3);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
const run = spawnSync(command[0], command.slice(1), { stdio: "inherit" });
process.exit(run.status ?? 1);
