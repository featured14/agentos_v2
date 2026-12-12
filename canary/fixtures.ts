// Shared setup for the opt-in canaries in this folder (`npm run canary:*`)
// and the credential guard that tests/canary.test.ts checks.
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { seatbeltLauncher } from "../src/core/seatbelt";
import type { RuntimeId } from "../src/shared/runtimes";

const identity = ({ dev, ino }: { dev: number; ino: number }) =>
  `${dev}:${ino}`;

/** Resolves the runtime canary's Codex credential and refuses live logins:
 *  anything inside ~/.codex, the configured CODEX_HOME, ~/Library/Application
 *  Support (AgentOS data) or a runtime-accounts folder, and hard-linked files. Folders are compared by
 *  device and inode, because one folder can have several resolved spellings
 *  (for example under /System/Volumes/Data). */
export async function canaryCredential(
  path: string,
  home: string,
  codexHome = process.env.CODEX_HOME,
) {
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
        [
          join(home, ".codex"),
          join(home, "Library/Application Support"),
          ...(codexHome ? [codexHome] : []),
        ].map((dir) => stat(dir).then(identity, () => undefined)),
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

// The login's home, not $HOME, which test runners may point elsewhere.
export const home = userInfo().homedir;
export const searchPath = [
  join(home, ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];
export const canaryBin = {
  codex: process.env.AGENTOS_CANARY_CODEX_BIN ?? join(home, ".local/bin/codex"),
  claude:
    process.env.AGENTOS_CANARY_CLAUDE_BIN ?? join(home, ".local/bin/claude"),
};
export const canaryLogin = {
  // auth.json of a dedicated canary sign-in (never ~/.codex/auth.json).
  codex: process.env.AGENTOS_CANARY_CODEX_AUTH,
  // A setup token (`claude setup-token`), passed only in the environment.
  claude: process.env.AGENTOS_CANARY_CLAUDE_TOKEN,
};

// Each run gets its own data folder inside a canary-only folder. A killed
// run skips its cleanup and its folder may hold a credential copy, so
// folders older than any canary run are removed at the next start. The data
// folder must sit outside the host temp parent, which the profile
// write-protects.
const runs = join(home, ".agentos-runtime-canary");
export const sweepCanaryRuns = () => canaryRoot(runs, 60 * 60_000);
export const canaryData = async () =>
  realpath(await mkdtemp(join(runs, "run-")));

/** Creates `runtime-accounts/<runtime>/<accountId>` in `data` and returns the
 *  account's environment, shaped like the provider's chat environment. With
 *  no credential the CLI gets a dummy key its provider rejects. */
export async function canaryAccount(
  data: string,
  runtime: RuntimeId,
  accountId: string,
  credential?: string,
): Promise<NodeJS.ProcessEnv> {
  const account = join(data, "runtime-accounts", runtime, accountId);
  await mkdir(account, { recursive: true, mode: 0o700 });
  const env = {
    PATH: searchPath.join(":"),
    LANG: "en_US.UTF-8",
    HOME: account,
    TMPDIR: account,
  };
  if (runtime === "codex") {
    const auth = join(account, "auth.json");
    if (credential)
      await copyFile(await canaryCredential(credential, home), auth);
    else
      await writeFile(auth, '{"OPENAI_API_KEY":"sk-agentos-canary-invalid"}', {
        mode: 0o600,
      });
    return { ...env, CODEX_HOME: account };
  }
  return {
    ...env,
    CLAUDE_CONFIG_DIR: account,
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    ...(credential
      ? { CLAUDE_CODE_OAUTH_TOKEN: credential }
      : { ANTHROPIC_API_KEY: "sk-ant-agentos-canary-invalid" }),
  };
}

/** The app's Seatbelt launcher for a canary data folder. */
export const canarySeatbelt = (data: string, executableDirs = searchPath) =>
  seatbeltLauncher(data, home, process.cwd(), {
    executableDirs,
    tempDir: tmpdir(),
  });
