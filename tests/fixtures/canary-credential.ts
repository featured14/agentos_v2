import { lstat, realpath, stat } from "node:fs/promises";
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
