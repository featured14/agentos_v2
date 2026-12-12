import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readlink,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { RuntimeLaunch } from "./runtime-adapter";

export const sandboxExec = "/usr/bin/sandbox-exec";

type Grant = { path: string; mode: "read" | "write" };
type Policy = {
  grants: Grant[];
  fullAccess: boolean;
  protectedRoots: string[];
  bridgeFiles?: string[];
  writeProtectedRoots: string[];
  privateRoots: string[];
  /** Private folders this run may read but not change (reopened for reads
   *  inside the protected app data, then write-denied). */
  readOnlyPrivateRoots?: string[];
  runtimeBin: string;
  // Read-only package folder of the runtime program (its helpers, bundled
  // tools and resources). Reopened even inside a protected folder.
  runtimePackage?: string;
};

// Read-only system locations needed by dyld, node, /bin/sh and the CLIs.
// /private/var/select holds the /bin/sh and developer_dir selection links.
const toolchains = [
  "/System",
  "/usr",
  "/bin",
  "/sbin",
  "/opt/homebrew",
  "/Library/Developer/CommandLineTools",
  "/Library/Apple",
  "/Library/Fonts",
  "/private/etc",
  "/private/var/select",
];

// Narrow system reads: time zone data behind /etc/localtime and the
// xcode-select link (both inside the protected /private/var/db tree), and the
// Xcode license acceptance checked by the /usr/bin/git shim.
const systemReads = [
  "/private/var/db/timezone",
  "/private/var/db/xcode_select_link",
  "/Library/Preferences/com.apple.dt.Xcode.plist",
];

// Root-level symlinks into /private. Following a link needs metadata access
// to the link itself, while every other rule names the canonical path.
const systemLinks = ["/etc", "/tmp", "/var"];

const devices = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

// Seatbelt evaluates the canonical path (/private/var, /private/tmp, ...).
function pathFilter(kind: "subpath" | "literal", path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path))
    throw new Error("Invalid Seatbelt path.");
  return `(${kind} ${JSON.stringify(path)})`;
}

function ancestors(paths: string[]) {
  const result = new Set<string>();
  for (const path of paths)
    for (let dir = dirname(path); ; dir = dirname(dir)) {
      result.add(dir);
      if (dir === dirname(dir)) break;
    }
  return [...result];
}

export function seatbeltProfile(policy: Policy) {
  const sub = (path: string) => pathFilter("subpath", path);
  const lit = (path: string) => pathFilter("literal", path);
  const rule = (action: string, operation: string, filters: string[]) =>
    filters.length ? [`(${action} ${operation} ${filters.join(" ")})`] : [];
  const runtime = [
    policy.runtimeBin,
    ...(policy.runtimePackage ? [policy.runtimePackage] : []),
  ];
  const readable = [
    ...toolchains,
    ...policy.grants.map(({ path }) => path),
    ...policy.privateRoots,
    ...(policy.readOnlyPrivateRoots ?? []),
    ...runtime,
    ...(policy.bridgeFiles ?? []),
  ];
  const readOnly = policy.grants
    .filter(({ mode }) => mode === "read")
    .map(({ path }) => path);
  // Renaming or deleting any parent of a protected path would let a process
  // recreate the path outside these rules, so every ancestor stays in place.
  const anchors = ancestors([
    ...policy.protectedRoots,
    ...policy.writeProtectedRoots,
    ...policy.privateRoots,
    ...readOnly,
    ...runtime,
    ...(policy.bridgeFiles ?? []),
  ]).filter((dir) => dir !== "/");

  // The last matching rule wins: broad allows first, then the protective
  // denies, then the few exceptions reopened inside protected trees, and the
  // write denies last so nothing earlier can reopen them.
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    '(allow sysctl-read (sysctl-name "hw.machine") (sysctl-name "hw.model") (sysctl-name "hw.ncpu") (sysctl-name "hw.activecpu") (sysctl-name "hw.logicalcpu") (sysctl-name "hw.logicalcpu_max") (sysctl-name "hw.physicalcpu") (sysctl-name "hw.pagesize") (sysctl-name "hw.pagesize_compat") (sysctl-name "hw.memsize") (sysctl-name-prefix "hw.optional.") (sysctl-name-prefix "hw.perflevel") (sysctl-name "machdep.cpu.brand_string") (sysctl-name "kern.ostype") (sysctl-name "kern.osrelease") (sysctl-name "kern.osversion") (sysctl-name "kern.osproductversion") (sysctl-name "kern.version") (sysctl-name "kern.hostname") (sysctl-name "kern.argmax") (sysctl-name "kern.boottime") (sysctl-name "kern.usrstack64") (sysctl-name "sysctl.proc_cputype") (sysctl-name "sysctl.proc_translated"))',
    '(allow network-outbound (remote ip "*:*") (literal "/private/var/run/mDNSResponder"))',
    "(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))",
    // TLS clients that trust the system roots (Codex's rustls reads them
    // through Security.framework) need securityd (com.apple.SecurityServer).
    // Keychain files stay denied below, so it cannot open user keychains.
    '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SecurityServer") (global-name "com.apple.trustd.agent") (global-name "com.apple.TrustEvaluationAgent") (global-name "com.apple.networkd") (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.windowserver.active") (global-name "com.apple.windowserver.session") (global-name "com.apple.fonts"))',
    ...(policy.fullAccess
      ? ["(allow file-read* file-write*)"]
      : [
          ...rule("allow", "file-read*", readable.map(sub)),
          ...rule(
            "allow",
            "file-write*",
            policy.grants
              .filter(({ mode }) => mode === "write")
              .map(({ path }) => sub(path)),
          ),
        ]),
    // file-link matches either end of a hard link, so protected files can
    // neither be linked out nor be linked into.
    ...rule("deny", "file-read* file-write* file-link", [
      ...policy.protectedRoots.map(sub),
      sub("/dev"),
    ]),
    // Read-only grants stay read-only in both modes. The agent's private
    // state is reopened after this, even if a read-only grant contains it.
    ...rule("deny", "file-write* file-link", readOnly.map(sub)),
    // Path resolution (realpath, getcwd, dyld) stats every ancestor and node
    // reads the root directory at startup. Metadata only, never contents.
    ...rule(
      "allow",
      "file-read-metadata",
      [...systemLinks, ...ancestors([...readable, ...systemReads])].map(lit),
    ),
    ...rule("allow", "file-read-data", [lit("/")]),
    // The runtime program may live inside a protected folder, for example
    // ~/.codex/packages/standalone/releases/<version>.
    ...rule("allow", "file-read*", [
      ...systemReads.map(sub),
      ...runtime.map(sub),
      ...(policy.bridgeFiles ?? []).map(lit),
      ...devices.map(lit),
    ]),
    ...rule("allow", "file-read* file-write*", policy.privateRoots.map(sub)),
    ...rule(
      "allow",
      "file-read*",
      (policy.readOnlyPrivateRoots ?? []).map(sub),
    ),
    ...rule("allow", "file-write-data", [lit("/dev/null")]),
    ...rule("deny", "file-write* file-link", [
      ...toolchains.map(sub),
      ...policy.writeProtectedRoots.map(sub),
      ...policy.privateRoots.map(lit),
      ...(policy.readOnlyPrivateRoots ?? []).map(sub),
      ...runtime.map(sub),
      ...(policy.bridgeFiles ?? []).map(lit),
      // Any path component ending in ".git": the .git directory or pointer of
      // a checkout and bare repositories such as repo.git. Seatbelt regexes
      // ignore inline flags such as (?i), so each case is spelled out.
      '(regex #"[.][Gg][Ii][Tt](/|$)")',
    ]),
    ...rule("deny", "file-write-unlink", anchors.map(lit)),
    "",
  ].join("\n");
}

/** Whether Seatbelt can apply a profile. Asynchronous: it runs during the
 *  startup checks and must not block the kernel's event loop. */
export function seatbeltAvailable(): Promise<boolean> {
  if (process.platform !== "darwin") return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(
      sandboxExec,
      [
        "-p",
        // Only proves a profile can be applied. A deny-default probe is too
        // fragile: dyld needs reads outside /usr and /System on recent macOS,
        // so it aborted and wrongly reported Seatbelt as unavailable.
        "(version 1)(allow default)(deny network*)",
        "/usr/bin/true",
      ],
      { env: {}, timeout: 3000 },
      (error) => resolve(!error),
    );
  });
}

/** Whether `path` is `root` or inside it. */
export function inside(path: string, root: string) {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
  );
}

async function gitPointer(path: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile()) throw new Error("Invalid Git pointer.");
    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead === buffer.length)
      throw new Error("Git pointer is too long.");
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

// Git metadata of a granted folder that is itself a checkout: its .git
// directory, or for a linked worktree the worktree and common Git directories,
// accepted only when the worktree entry points back at this folder. Never walk
// above the folder, so a repository around the agent home or a grant (such as
// a dotfiles repository in the home folder) is never opened to the agent.
async function gitRoots(folder: string) {
  const marker = join(folder, ".git");
  const entry = await lstat(marker).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (entry?.isDirectory()) return [marker];
  if (!entry?.isFile()) return [];
  const pointer = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await gitPointer(marker));
  if (!pointer?.[1]) return [];
  const optional = (error: NodeJS.ErrnoException) => {
    if (!["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) throw error;
  };
  const git = await realpath(resolve(folder, pointer[1])).catch(optional);
  if (!git || !(await stat(git)).isDirectory()) return [];
  const [back, common] = await Promise.all(
    ["gitdir", "commondir"].map((name) =>
      gitPointer(join(git, name)).catch(optional),
    ),
  );
  if (!back || !common) return [];
  const [backPath, commonPath] = await Promise.all([
    realpath(resolve(git, back.trimEnd())).catch(optional),
    realpath(resolve(git, common.trimEnd())).catch(optional),
  ]);
  if (
    backPath !== marker ||
    !commonPath ||
    dirname(git) !== join(commonPath, "worktrees")
  )
    return [];
  return [git, commonPath];
}

// The runtime program's own package folder: the nearest folder, at most
// three levels above the resolved executable, holding a package manifest
// (codex-package.json for standalone Codex, package.json for npm installs).
// Rejected if it is the home folder or one of its ancestors, or if it
// contains any protected or private root, so it can never reopen credentials.
async function runtimePackage(bin: string, home: string, guarded: string[]) {
  let dir = dirname(bin);
  for (let level = 0; level < 3 && dir !== dirname(dir); level++) {
    for (const manifest of ["codex-package.json", "package.json"]) {
      const found = await lstat(join(dir, manifest)).then(
        (entry) => entry.isFile(),
        () => false,
      );
      if (!found) continue;
      return inside(home, dir) || guarded.some((root) => inside(root, dir))
        ? undefined
        : dir;
    }
    dir = dirname(dir);
  }
}

// Adds the canonical location of each path that is, or sits under, a
// symlink, so a rule covers both the link and what it points to.
async function withTargets(paths: string[]) {
  const targets = await Promise.all(
    paths.map(async (path) => {
      const target = await realpath(path).catch(async () => {
        const link = await readlink(path).catch(() => undefined);
        const parent = await realpath(dirname(path)).catch(() => undefined);
        return parent && resolve(parent, link ?? basename(path));
      });
      return target ? [path, target] : [path];
    }),
  );
  return [...new Set(targets.flat())];
}

// Codex refreshes its token by rewriting $CODEX_HOME/auth.json. Each agent
// gets its own writable copy of the selected account file, so a sandboxed
// process can only rewrite or corrupt its own copy, never the host account
// file shared with other agents. The copy is reseeded when the host file is
// newer (reconnect) or when the copy is not a plain, singly linked file.
async function seedCredential(source: string, target: string) {
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  let contents: Buffer;
  let sourceTime: number;
  try {
    const info = await input.stat();
    if (!info.isFile()) throw new Error("Invalid runtime credential.");
    sourceTime = info.mtimeMs;
    contents = await input.readFile();
  } finally {
    await input.close();
  }
  const current = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (current?.isFile() && current.nlink === 1 && current.mtimeMs >= sourceTime)
    return;
  await writeCredentialAtomically(target, contents);
  return contents;
}

export async function writeCredentialAtomically(
  target: string,
  contents: Buffer,
) {
  const temp = join(dirname(target), `.auth-${randomUUID()}.tmp`);
  try {
    const output = await open(
      temp,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await output.writeFile(contents);
      await output.sync();
    } finally {
      await output.close();
    }
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

/** An agent's app-created folders: its home (the default workspace) and its
 *  runtime state (HOME, CODEX_HOME or CLAUDE_CONFIG_DIR per account). */
export function agentFolders(data: string, agentId: string) {
  return {
    home: join(data, "agent-workspaces", agentId),
    state: join(data, "runtime-turns", agentId),
  };
}

export function seatbeltLauncher(
  dataPath: string,
  hostHome: string,
  appPath: string,
  // Locations the host itself executes from outside the sandbox: the
  // runtime search path and the host temp folder (os.tmpdir()), whose
  // parent also holds the per-user cache folder.
  host: { executableDirs: string[]; tempDir: string },
) {
  return async (turn: {
    agentId: string;
    accountId: string;
    cwd: string;
    bin: string;
    env: NodeJS.ProcessEnv;
    folders: Grant[];
    fullAccess: boolean;
    bridgeFiles?: string[];
    /** The agent's home (its default workspace) is read-only for this run;
     *  only its runtime state stays writable. */
    readOnlyHome?: boolean;
    /** A disposable subdirectory of the account state. */
    stateNonce?: string;
  }) => {
    const data = await realpath(dataPath);
    const hostTemp = dirname(await realpath(host.tempDir));
    const home = await realpath(hostHome);
    const bin = await realpath(turn.bin);
    const app = await realpath(appPath);
    const grants = await Promise.all(
      turn.folders.map(async (grant) => {
        if (
          (await realpath(grant.path)) !== grant.path ||
          !(await stat(grant.path)).isDirectory()
        )
          throw new Error("A workspace grant changed.");
        return grant;
      }),
    );
    const { home: agentHome, state: agentState } = agentFolders(
      data,
      turn.agentId,
    );
    const accountState = join(agentState, turn.accountId);
    const state = turn.stateNonce
      ? join(accountState, turn.stateNonce)
      : accountState;
    // A separate temp folder: Codex refuses to place helper links in a
    // CODEX_HOME that is (inside) TMPDIR.
    const temp = join(state, "tmp");
    for (const root of new Set([agentHome, accountState, state, temp])) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      if ((await realpath(root)) !== root)
        throw new Error("A runtime directory changed.");
    }
    if (
      !grants.some(({ path }) => inside(turn.cwd, path)) &&
      !inside(turn.cwd, agentHome)
    )
      throw new Error("Runtime working directory is not granted.");

    let disposableCredential:
      { source: string; copy: string; seed: Buffer } | undefined;
    if (turn.env.CODEX_HOME) {
      const source = join(
        data,
        "runtime-accounts",
        "codex",
        turn.accountId,
        "auth.json",
      );
      if ((await realpath(join(turn.env.CODEX_HOME, "auth.json"))) !== source)
        throw new Error("Invalid runtime credential location.");
      const copy = join(state, "auth.json");
      const seed = await seedCredential(source, copy);
      if (turn.stateNonce && seed)
        disposableCredential = { source, copy, seed };
    }
    // /usr/bin/git and other shims run the selected developer tools. An Xcode
    // selection also loads frameworks and Info.plist from the whole bundle.
    const developer = await realpath("/private/var/select/developer_dir")
      .then(
        (path) => /^(.+[.]app)\/Contents\/Developer$/.exec(path)?.[1] ?? path,
      )
      .catch(() => undefined);
    const dependencies = [
      "/usr/local/bin",
      "/usr/local/lib/node_modules",
      ...(developer && !toolchains.some((root) => inside(developer, root))
        ? [developer]
        : []),
    ];
    // Linked worktrees need their Git metadata readable but never writable.
    const git = (
      await Promise.all(
        [agentHome, ...grants.map(({ path }) => path)].map(gitRoots),
      )
    ).flat();
    const protectedRoots = [
      data,
      dataPath,
      "/Library/Keychains",
      "/private/var/db",
      "/private/var/run",
      ...(await withTargets(
        [
          "Library/Keychains",
          ".codex",
          ".claude",
          ".claude.json",
          ".config/gh",
          ".ssh",
          ".aws",
          ".gnupg",
          ".netrc",
        ].map((path) => join(home, path)),
      )),
    ];
    const privateRoots = turn.readOnlyHome ? [state] : [agentHome, state];
    const runtimeRoot = await runtimePackage(bin, home, [
      ...protectedRoots,
      ...privateRoots,
    ]);
    const profile = seatbeltProfile({
      fullAccess: turn.fullAccess,
      grants: [
        ...grants,
        ...[...dependencies, ...git].map((path) => ({
          path,
          mode: "read" as const,
        })),
      ],
      protectedRoots,
      bridgeFiles: await Promise.all(
        (turn.bridgeFiles ?? []).map((path) => realpath(path)),
      ),
      writeProtectedRoots: [
        app,
        ...dependencies,
        hostTemp,
        ...(await withTargets([
          ...host.executableDirs.filter(isAbsolute),
          ...[
            ".zshenv",
            ".zshrc",
            ".zprofile",
            ".zlogin",
            ".bashrc",
            ".bash_profile",
            ".profile",
            ".gitconfig",
            ".config/git",
            "Library/LaunchAgents",
            // Keychain search list and default keychain: a planted default
            // would collect secrets that host programs save later.
            "Library/Preferences/com.apple.security.plist",
            "Library/Application Support/com.apple.backgroundtaskmanagementagent",
            ".nvm",
            ".local/bin",
          ].map((path) => join(home, path)),
        ])),
        ...git,
      ],
      privateRoots,
      ...(turn.readOnlyHome && { readOnlyPrivateRoots: [agentHome] }),
      runtimeBin: bin,
      runtimePackage: runtimeRoot,
    });
    const launch: RuntimeLaunch = ({ args }) => ({
      bin: sandboxExec,
      args: ["-p", profile, bin, ...args],
    });
    const env: NodeJS.ProcessEnv = {
      ...turn.env,
      HOME: state,
      TMPDIR: temp,
      // Claude Code ignores TMPDIR and otherwise uses the shared
      // /tmp/claude-<uid>, which the sandbox cannot write.
      CLAUDE_CODE_TMPDIR: temp,
      // xcrun otherwise caches tool paths in the shared per-user temp folder.
      xcrun_db: join(state, "xcrun_db"),
      ...(turn.env.CODEX_HOME ? { CODEX_HOME: state } : {}),
      ...(turn.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: state } : {}),
    };
    return {
      launch,
      env,
      ...(disposableCredential && { disposableCredential }),
    };
  };
}
