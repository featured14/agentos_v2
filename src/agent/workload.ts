import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { join } from "node:path";

const [kind, duration] = process.argv.slice(2);
const ms = Number(duration);
if (kind === "cpu") {
  new Worker(join(__dirname, "burn.js"), { workerData: ms });
} else {
  if (kind === "tree") {
    const child = spawn(
      process.execPath,
      [__filename, "stubborn", duration ?? ""],
      {
        env: {},
        stdio: "ignore",
      },
    );
    child.on("error", () => {
      process.exitCode = 1;
    });
  } else if (kind === "stubborn") {
    process.on("SIGTERM", () => {});
  }
  setTimeout(() => {}, ms);
}
