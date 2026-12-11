import { randomBytes } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

// Writes build outputs so that builds running at the same time in one
// checkout neither fail nor expose a missing or half-written file (as
// compileNative does for the native helpers): each file is written to a
// unique temp name next to it and renamed over the old one in one step.

export const tempName = (target) =>
  join(
    dirname(target),
    `.${basename(target)}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
const isTemp = (name) => /^\..+\.\d+-[0-9a-f]{8}\.tmp$/.test(name);

// Copies one file to `target`, replacing it atomically.
export async function replaceFile(source, target) {
  await mkdir(dirname(target), { recursive: true });
  const temp = tempName(target);
  try {
    await copyFile(source, temp);
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

// Makes the `target` folder an exact copy of the `source` folder. The folder
// itself stays in place and each file in it is replaced atomically, so a
// reader always finds every source file, old or new, even while another
// build replaces it. Files that already match are not touched. Files the
// sources no longer have are removed afterwards (replaced, not merged).
export async function replaceDir(source, target) {
  const files = (
    await readdir(source, { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => relative(source, join(entry.parentPath, entry.name)));
  await mkdir(target, { recursive: true });
  for (const file of files) {
    const from = join(source, file);
    const to = join(target, file);
    if (!(await sameFile(from, to))) await replaceFile(from, to);
  }
  const keep = new Set();
  for (const file of files)
    for (let path = file; path !== "."; path = dirname(path)) keep.add(path);
  // Retried because another build may remove a stale folder mid-walk.
  for (let attempt = 1; ; attempt++) {
    try {
      const entries = await readdir(target, {
        recursive: true,
        withFileTypes: true,
      });
      for (const entry of entries) {
        const path = relative(target, join(entry.parentPath, entry.name));
        // Another build's temp files are its own to rename or remove.
        if (keep.has(path) || isTemp(entry.name)) continue;
        await rm(join(target, path), { recursive: true, force: true });
      }
      return;
    } catch (error) {
      if (error.code !== "ENOENT" || attempt === 3) throw error;
    }
  }
}

async function sameFile(a, b) {
  try {
    const [x, y] = await Promise.all([readFile(a), readFile(b)]);
    return x.equals(y);
  } catch (error) {
    if (["ENOENT", "EISDIR", "ENOTDIR"].includes(error.code)) return false;
    throw error;
  }
}
