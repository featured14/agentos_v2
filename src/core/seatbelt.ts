import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RuntimeLaunch } from "./runtime-adapter";

export const sandboxExec = "/usr/bin/sandbox-exec";

type Grant = { path: string; mode: "read" | "write" };
type Policy = {
  grants: Grant[];
  fullAccess: boolean;
  protectedRoots: string[];
  writeProtectedRoots: string[];
  privateRoots: string[];
  runtimeBin: string;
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
  const readable = [
    ...toolchains,
    ...policy.grants.map(({ path }) => path),
    ...policy.privateRoots,
    policy.runtimeBin,
  ];
  const anchors = ancestors([
    ...policy.protectedRoots,
    ...policy.writeProtectedRoots,
    ...policy.privateRoots,
    policy.runtimeBin,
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
    '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd.agent") (global-name "com.apple.TrustEvaluationAgent") (global-name "com.apple.networkd") (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.windowserver.active") (global-name "com.apple.windowserver.session") (global-name "com.apple.fonts"))',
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
    ...rule("deny", "file-read* file-write*", [
      ...policy.protectedRoots.map(sub),
      sub("/dev"),
    ]),
    // Read-only grants stay read-only in both modes. The agent's private
    // state is reopened after this, even if a read-only grant contains it.
    ...rule(
      "deny",
      "file-write*",
      policy.grants
        .filter(({ mode }) => mode === "read")
        .map(({ path }) => sub(path)),
    ),
    // Path resolution (realpath, getcwd, dyld) stats every ancestor and node
    // reads the root directory at startup. Metadata only, never contents.
    ...rule(
      "allow",
      "file-read-metadata",
      [...systemLinks, ...ancestors([...readable, ...systemReads])].map(lit),
    ),
    ...rule("allow", "file-read-data", [lit("/")]),
    ...rule("allow", "file-read*", [
      ...systemReads.map(sub),
      ...devices.map(lit),
    ]),
    ...rule("allow", "file-read* file-write*", policy.privateRoots.map(sub)),
    ...rule("allow", "file-write-data", [lit("/dev/null")]),
    ...rule("deny", "file-write*", [
      ...toolchains.map(sub),
      ...policy.writeProtectedRoots.map(sub),
      ...policy.privateRoots.map(lit),
      lit(policy.runtimeBin),
      '(regex #"/[.][Gg][Ii][Tt](/|$)")',
    ]),
    ...rule("deny", "file-write-unlink", anchors.map(lit)),
    "",
  ].join("\n");
}

export function seatbeltAvailable() {
  return (
    process.platform === "darwin" &&
    spawnSync(
      sandboxExec,
      [
        "-p",
        '(version 1)(deny default)(allow process-exec)(allow file-read* (subpath "/usr") (subpath "/System"))',
        "/usr/bin/true",
      ],
      {
        env: {},
        stdio: "ignore",
        timeout: 3000,
      },
    ).status === 0
  );
}

function inside(path: string, root: string) {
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

async function gitRoots(folder: string) {
  for (let dir = folder; ; dir = dirname(dir)) {
    const marker = join(dir, ".git");
    const entry = await lstat(marker).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (entry) {
      let git = marker;
      if (entry.isFile()) {
        const contents = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(
          await gitPointer(marker),
        );
        if (!contents?.[1]) throw new Error("Invalid Git worktree metadata.");
        git = resolve(dir, contents[1]);
      }
      git = await realpath(git);
      if (!(await stat(git)).isDirectory())
        throw new Error("Invalid Git directory.");
      const common = await gitPointer(join(git, "commondir")).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      return common
        ? [git, await realpath(resolve(git, common.trimEnd()))]
        : [git];
    }
    if (dir === dirname(dir)) return [];
  }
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

export function seatbeltLauncher(
  dataPath: string,
  hostHome: string,
  appPath: string,
) {
  return async (turn: {
    agentId: string;
    accountId: string;
    cwd: string;
    bin: string;
    env: NodeJS.ProcessEnv;
    folders: Grant[];
    fullAccess: boolean;
  }) => {
    const data = await realpath(dataPath);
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
    const agentHome = join(data, "agent-workspaces", turn.agentId);
    const state = join(data, "runtime-turns", turn.agentId, turn.accountId);
    for (const root of [agentHome, state]) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      if ((await realpath(root)) !== root)
        throw new Error("A runtime directory changed.");
    }
    if (
      !grants.some(({ path }) => inside(turn.cwd, path)) &&
      !inside(turn.cwd, agentHome)
    )
      throw new Error("Runtime working directory is not granted.");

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
      await seedCredential(source, join(state, "auth.json"));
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
      join(home, ".nvm/versions/node"),
      join(home, ".local/share/claude"),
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
    const profile = seatbeltProfile({
      fullAccess: turn.fullAccess,
      grants: [
        ...grants,
        ...[...dependencies, ...git].map((path) => ({
          path,
          mode: "read" as const,
        })),
      ],
      protectedRoots: [
        data,
        dataPath,
        join(home, "Library/Keychains"),
        "/Library/Keychains",
        "/private/var/db",
        "/private/var/run",
        ...[
          ".codex",
          ".claude",
          ".claude.json",
          ".config/gh",
          ".ssh",
          ".aws",
          ".gnupg",
          ".netrc",
        ].map((path) => join(home, path)),
      ],
      writeProtectedRoots: [
        app,
        ...dependencies,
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
          "Library/Application Support/com.apple.backgroundtaskmanagementagent",
        ].map((path) => join(home, path)),
        ...git,
      ],
      privateRoots: [agentHome, state],
      runtimeBin: bin,
    });
    const launch: RuntimeLaunch = ({ args }) => ({
      bin: sandboxExec,
      args: ["-p", profile, bin, ...args],
    });
    const env: NodeJS.ProcessEnv = {
      ...turn.env,
      HOME: state,
      TMPDIR: state,
      // xcrun otherwise caches tool paths in the shared per-user temp folder.
      xcrun_db: join(state, "xcrun_db"),
      ...(turn.env.CODEX_HOME ? { CODEX_HOME: state } : {}),
      ...(turn.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: state } : {}),
    };
    return { launch, env };
  };
}
