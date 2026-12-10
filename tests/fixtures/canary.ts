import { lstat, mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const identity = ({ dev, ino }: { dev: number; ino: number }) =>
  `${dev}:${ino}`;

/** Resolves the runtime canary's Codex credential and refuses live logins:
 *  anything inside ~/.codex, ~/Library/Application Support (AgentOS data) or
 *  a runtime-accounts folder, and hard-linked files. Folders are compared by
 *  device and inode, because one folder can have several resolved spellings
 *  (for example under /System/Volumes/Data). */
export async function canaryCredential(path: string, home: string) {
  const refuse = () => {
    throw new Error(
      "AGENTOS_CANARY_CODEX_AUTH must be a dedicated canary sign-in, not a live login.",
    );
  };
  const source = await realpath(path);
  const file = await lstat(source);
  if (!file.isFile() || file.nlink !== 1) refuse();
  const live = new Set(
    (
      await Promise.all(
        [".codex", "Library/Application Support"].map((dir) =>
          stat(join(home, dir)).then(identity, () => undefined),
        ),
      )
    ).filter(Boolean),
  );
  for (let dir = dirname(source); ; dir = dirname(dir)) {
    if (
      basename(dir) === "runtime-accounts" ||
      live.has(identity(await stat(dir)))
    )
      refuse();
    if (dir === dirname(dir)) break;
  }
  return source;
}

/** Creates the canary-only folder and removes run folders older than
 *  `stale` ms, left behind by a killed run. Refuses a root that is a symlink
 *  or not the user's own directory, so the sweep never reaches elsewhere. */
export async function canaryRoot(root: string, stale: number) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (!info.isDirectory() || info.uid !== process.getuid?.())
    throw new Error(`${root} must be a plain directory owned by this user.`);
  for (const name of await readdir(root)) {
    const dir = join(root, name);
    if (
      name.startsWith("run-") &&
      Date.now() - (await lstat(dir)).mtimeMs > stale
    )
      await rm(dir, { recursive: true, force: true });
  }
  return root;
}
