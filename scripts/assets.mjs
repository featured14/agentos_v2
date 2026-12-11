import { randomBytes } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

// Copies build assets so that builds running at the same time in one checkout
// neither fail nor expose a half-copied file (as compileNative does for the
// native helpers): every copy goes to a unique temp name next to the target
// and is renamed into place in one step.

const tempName = (target, kind) =>
  join(
    dirname(target),
    `.${basename(target)}.${process.pid}-${randomBytes(4).toString("hex")}.${kind}`,
  );

// Copies one file to `target`, replacing it atomically.
export async function replaceFile(source, target) {
  await mkdir(dirname(target), { recursive: true });
  const temp = tempName(target, "tmp");
  try {
    await copyFile(source, temp);
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

// Makes `target` an exact copy of the `source` folder (replaced, not merged,
// so a file removed from the sources leaves the build). A target that already
// matches is left alone, so concurrent builds of one checkout don't touch it.
// Otherwise the copy is renamed into place; a folder can't be renamed over a
// non-empty one, so a stale target is first renamed aside and then removed.
export async function replaceDir(source, target) {
  if (await sameTree(source, target)) return;
  await mkdir(dirname(target), { recursive: true });
  const temp = tempName(target, "tmp");
  try {
    await cp(source, temp, { recursive: true });
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(temp, target);
        return;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      }
      // Another build put its copy in place first.
      if (await sameTree(temp, target)) return;
      if (attempt === 10)
        throw new Error(`could not replace ${target}: it keeps changing`);
      const old = tempName(target, "old");
      try {
        await rename(target, old);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await rm(old, { recursive: true, force: true });
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Whether two folders hold the same files with the same contents. A missing
// folder, or one that disappears while being compared, matches nothing.
async function sameTree(a, b) {
  const list = async (dir) =>
    (await readdir(dir, { recursive: true, withFileTypes: true }))
      .map((entry) => ({
        path: relative(dir, join(entry.parentPath, entry.name)),
        file: entry.isFile(),
      }))
      .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  try {
    const [left, right] = await Promise.all([list(a), list(b)]);
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      const [x, y] = [left[i], right[i]];
      if (x.path !== y.path || x.file !== y.file) return false;
      if (!x.file) continue;
      const [bx, by] = await Promise.all([
        readFile(join(a, x.path)),
        readFile(join(b, y.path)),
      ]);
      if (!bx.equals(by)) return false;
    }
    return true;
  } catch (error) {
    // Missing, or renamed aside by another build while being compared.
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}
