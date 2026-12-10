import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readlink,
  realpath,
  stat,
  symlink,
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
  authFile?: string;
};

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
];

function pathFilter(kind: "subpath" | "literal", path: string) {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path))
    throw new Error("Invalid Seatbelt path.");
  return `(${kind} ${JSON.stringify(path)})`;
}

export function seatbeltProfile(policy: Policy) {
  const sub = (path: string) => pathFilter("subpath", path);
  const lit = (path: string) => pathFilter("literal", path);
  const rule = (action: string, operation: string, filters: string[]) =>
    filters.length ? [`(${action} ${operation} ${filters.join(" ")})`] : [];
  const privatePaths = policy.privateRoots.map(sub);
  const protectedPaths = policy.protectedRoots.map(sub);
  const auth = policy.authFile ? [lit(policy.authFile)] : [];
  const anchors = new Set<string>();
  for (const root of [
    ...policy.protectedRoots,
    ...policy.writeProtectedRoots,
    policy.runtimeBin,
  ]) {
    for (let dir = dirname(root); dir !== "/"; dir = dirname(dir))
      anchors.add(dir);
  }
  const device = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"].map(
    lit,
  );

  // Later matching rules override earlier rules. Only explicitly provisioned
  // state and the selected read-only auth file can reopen userData paths.
  return [
    "(version 1)",
    "(deny default)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    '(allow sysctl-read (sysctl-name "hw.machine") (sysctl-name "hw.ncpu") (sysctl-name "hw.logicalcpu") (sysctl-name "hw.memsize") (sysctl-name-prefix "hw.optional.arm.") (sysctl-name "kern.osrelease") (sysctl-name "kern.osproductversion") (sysctl-name "kern.argmax"))',
    '(allow network-outbound (remote ip "*:*"))',
    "(allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))",
    '(allow mach-lookup (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.trustd.agent") (global-name "com.apple.TrustEvaluationAgent") (global-name "com.apple.networkd") (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.windowserver.active") (global-name "com.apple.windowserver.session") (global-name "com.apple.fonts"))',
    ...(policy.fullAccess
      ? ["(allow file-read* file-write*)"]
      : [
          ...rule("allow", "file-read*", [
            ...toolchains.map(sub),
            ...policy.grants.map(({ path }) => sub(path)),
            lit(policy.runtimeBin),
          ]),
          ...rule(
            "allow",
            "file-write*",
            policy.grants
              .filter(({ mode }) => mode === "write")
              .map(({ path }) => sub(path)),
          ),
          ...rule(
            "deny",
            "file-write*",
            policy.grants
              .filter(({ mode }) => mode === "read")
              .map(({ path }) => sub(path)),
          ),
        ]),
    ...rule("deny", "file-read* file-write*", [...protectedPaths, sub("/dev")]),
    ...rule("allow", "file-read* file-write*", privatePaths),
    ...rule("allow", "file-read*", [...auth, ...device]),
    ...rule("allow", "file-write-data", [lit("/dev/null")]),
    ...rule("deny", "file-write*", [
      ...toolchains.map(sub),
      ...policy.writeProtectedRoots.map(sub),
      ...policy.privateRoots.map(lit),
      lit(policy.runtimeBin),
      ...auth,
      '(regex #"(?i)(^|/)[.]git(/|$)")',
    ]),
    ...rule("deny", "file-write-unlink", [...anchors].map(lit)),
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

    let authFile: string | undefined;
    if (turn.env.CODEX_HOME) {
      const expected = join(
        data,
        "runtime-accounts",
        "codex",
        turn.accountId,
        "auth.json",
      );
      if (
        (await realpath(join(turn.env.CODEX_HOME, "auth.json"))) !== expected ||
        !(await stat(expected)).isFile()
      )
        throw new Error("Invalid runtime credential location.");
      authFile = expected;
      const link = join(state, "auth.json");
      await symlink(expected, link).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      if ((await readlink(link)) !== expected)
        throw new Error("Invalid runtime credential link.");
    }
    const dependencies = [
      "/usr/local/bin",
      "/usr/local/lib/node_modules",
      join(home, ".nvm/versions/node"),
      join(home, ".local/share/claude"),
    ];
    const profile = seatbeltProfile({
      fullAccess: turn.fullAccess,
      grants: [
        ...grants,
        ...dependencies.map((path) => ({ path, mode: "read" as const })),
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
        ...(
          await Promise.all(
            [agentHome, ...grants.map(({ path }) => path)].map(gitRoots),
          )
        ).flat(),
        join(state, "auth.json"),
      ],
      privateRoots: [agentHome, state],
      runtimeBin: bin,
      authFile,
    });
    const launch: RuntimeLaunch = ({ args }) => ({
      bin: sandboxExec,
      args: ["-p", profile, bin, ...args],
    });
    return {
      launch,
      env: {
        ...turn.env,
        HOME: state,
        TMPDIR: state,
        ...(turn.env.CODEX_HOME ? { CODEX_HOME: state } : {}),
        ...(turn.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: state } : {}),
      },
    };
  };
}
