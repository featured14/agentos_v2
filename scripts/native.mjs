import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

// Compiles one C helper so that builds running at the same time in one
// checkout never expose a half-written binary: the compiler writes a unique
// temp file that is renamed over `output` in one step, so a process that runs
// the old binary keeps its file while the new one appears. (A compile takes
// well under a second, so there is no up-to-date cache to get wrong.)
export async function compileNative({ compiler, args, source, output }) {
  await mkdir(dirname(output), { recursive: true });
  const temp = join(
    dirname(output),
    `.${basename(output)}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    await promisify(execFile)(compiler[0], [
      ...compiler.slice(1),
      ...args,
      source,
      "-o",
      temp,
    ]);
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
}
