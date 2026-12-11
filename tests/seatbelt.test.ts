import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  sandboxExec,
  seatbeltAvailable,
  seatbeltLauncher,
  seatbeltProfile,
} from "../src/core/seatbelt";

const policy = {
  grants: [
    { mode: "write" as const, path: '/work/quoted "path"' },
    { mode: "read" as const, path: "/work/reference" },
  ],
  protectedRoots: ["/app/data", "/Users/test/Library/Keychains"],
  writeProtectedRoots: ["/repo/metadata"],
  privateRoots: ["/app/data/workspaces/selected"],
  runtimeBin: "/runtime/bin",
  fullAccess: false,
};

it("snapshots the workspace profile and validates profile input", () => {
  expect(seatbeltProfile(policy)).toMatchSnapshot();
  expect(() =>
    seatbeltProfile({ ...policy, runtimeBin: "/bin/invalid\npath" }),
  ).toThrow("Invalid Seatbelt path");
});

it("keeps the protection and service rules in full access", () => {
  const profile = seatbeltProfile({ ...policy, fullAccess: true });
  const lines = profile.split("\n");
  const allowAll = lines.indexOf("(allow file-read* file-write*)");
  const denied = lines.findIndex((line) =>
    line.startsWith(
      '(deny file-read* file-write* file-link (subpath "/app/data")',
    ),
  );
  const writeDenied = lines.findIndex((line) =>
    line.startsWith('(deny file-write* file-link (subpath "/System")'),
  );
  expect(allowAll).toBeGreaterThan(0);
  expect(denied).toBeGreaterThan(allowAll);
  // Protective write denies come last so no allow can reopen them.
  const lastAllow = lines.reduce(
    (last, line, index) => (line.startsWith("(allow ") ? index : last),
    -1,
  );
  expect(writeDenied).toBeGreaterThan(lastAllow);
  expect(lines[writeDenied]).toContain('(subpath "/repo/metadata")');
  expect(profile).toContain(
    '(deny file-write* file-link (subpath "/work/reference"))',
  );
  // Seatbelt regexes do not support inline flags such as (?i).
  expect(lines[writeDenied]).toContain('(regex #"[.][Gg][Ii][Tt](/|$)")');
  expect(profile).not.toContain("(?");
  expect(profile).toContain('global-name "com.apple.windowserver.active"');
  expect(profile).not.toContain('global-name "com.apple.securityd"');
  // securityd serves system trust anchors for TLS; the keychain files and
  // the data protection keychain (secd) stay closed.
  expect(profile).toContain('(global-name "com.apple.SecurityServer")');
  expect(profile).not.toMatch(
    /global-name "com[.]apple[.](secd|securityd[.]xpc)"/,
  );
  expect(profile).toContain(
    '(deny file-read* file-write* file-link (subpath "/app/data") (subpath "/Users/test/Library/Keychains")',
  );
  expect(profile).toContain('(allow network-outbound (remote ip "*:*")');
  expect(profile).not.toContain("allow network-inbound");
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "seatbelt-test-")));
  const data = join(root, "data");
  const work = join(root, "work");
  const reference = join(work, "reference");
  const hostGit = join(root, "host-git");
  const git = join(hostGit, "worktrees", "one");
  const app = join(root, "app");
  const account = join(data, "runtime-accounts", "codex", "account");
  const auth = join(account, "auth.json");
  const other = join(data, "agent-workspaces", "other");
  // A read-only grant nested inside the write grant.
  const locked = join(work, "nest", "locked");
  // Host-executed locations: runtime search path, nvm and the host temp.
  const hostBin = join(root, ".local", "bin");
  const nvm = join(root, ".nvm");
  const hostTemp = join(root, "host-temp");
  const bare = join(root, "bare.git");
  const realSsh = join(root, "dotfiles", "ssh");
  await Promise.all(
    [
      reference,
      git,
      app,
      account,
      other,
      locked,
      hostBin,
      nvm,
      join(hostTemp, "T"),
      join(hostTemp, "C"),
      bare,
      realSsh,
      join(root, ".git"),
      join(root, "Library", "Keychains"),
      join(root, "Library", "Preferences"),
    ].map((path) => mkdir(path, { recursive: true })),
  );
  const control = join(data, "settings.json");
  const outside = join(root, "outside.txt");
  await Promise.all([
    writeFile(auth, "fixture credential"),
    writeFile(control, "fixture settings"),
    writeFile(join(other, "private.txt"), "fixture"),
    writeFile(outside, "fixture"),
    writeFile(join(work, ".git"), `gitdir: ${git}\n`),
    writeFile(join(git, "commondir"), "../..\n"),
    writeFile(join(git, "gitdir"), `${join(work, ".git")}\n`),
    writeFile(join(hostGit, "config"), "fixture config"),
    writeFile(join(realSsh, "id"), "fixture key"),
    writeFile(join(root, "dotfiles", "gitconfig"), "fixture"),
    symlink(realSsh, join(root, ".ssh")),
    symlink(join(root, "dotfiles", "gitconfig"), join(root, ".gitconfig")),
    symlink(control, join(work, "alias")),
  ]);
  const prepare = seatbeltLauncher(data, root, app, {
    executableDirs: [hostBin],
    tempDir: join(hostTemp, "T"),
  });
  return {
    root,
    work,
    reference,
    locked,
    hostBin,
    nvm,
    hostTemp,
    bare,
    realSsh,
    hostGit,
    account,
    auth,
    control,
    outside,
    other,
    data,
    prepare: (
      fullAccess = false,
      bin = process.execPath,
      extra: Partial<Parameters<typeof prepare>[0]> = {},
    ) =>
      prepare({
        agentId: "selected",
        accountId: "account",
        cwd: work,
        bin,
        env: { CODEX_HOME: account },
        folders: [
          { path: work, mode: "write" },
          { path: reference, mode: "read" },
          { path: locked, mode: "read" },
        ],
        fullAccess,
        ...extra,
      }),
  };
}

it("wraps the executable and scopes state and Git metadata", async () => {
  const f = await fixture();
  try {
    const { launch, env } = await f.prepare();
    const command = launch(
      { bin: process.execPath, args: ["--version"] },
      {
        agentId: "selected",
        revisionId: "revision",
        cwd: f.work,
      },
    );
    expect(command.bin).toBe(sandboxExec);
    expect(command.args.slice(2)).toEqual([
      await realpath(process.execPath),
      "--version",
    ]);
    const profile = command.args[1]!;
    expect(profile).toContain(`(subpath "${f.hostGit}")`);
    expect(profile).not.toContain(f.auth);
    // Discovery never walks above the agent home or a grant.
    expect(profile).not.toContain(`"${join(f.root, ".git")}"`);
    // Symlinked protected home paths are covered at both ends.
    expect(profile).toContain(`(subpath "${join(f.root, ".ssh")}")`);
    expect(profile).toContain(`(subpath "${f.realSsh}")`);
    // A worktree pointer whose entry does not point back is not trusted.
    await writeFile(
      join(f.hostGit, "worktrees", "one", "gitdir"),
      `${join(f.root, "elsewhere", ".git")}\n`,
    );
    const forged = (await f.prepare()).launch(
      { bin: process.execPath, args: [] },
      { agentId: "selected", revisionId: "revision", cwd: f.work },
    ).args[1];
    expect(forged).not.toContain(f.hostGit);
    const state = join(f.data, "runtime-turns", "selected", "account");
    expect(env.CODEX_HOME).toBe(state);
    // Claude Code's own temp folder follows the agent's private TMPDIR.
    expect(env.TMPDIR).toBe(join(state, "tmp"));
    expect(env.CLAUDE_CODE_TMPDIR).toBe(env.TMPDIR);
    const copy = join(state, "auth.json");
    expect((await lstat(copy)).isFile()).toBe(true);
    expect(await readFile(copy, "utf8")).toBe("fixture credential");

    // A refreshed copy survives later turns.
    await writeFile(copy, "refreshed");
    await f.prepare();
    expect(await readFile(copy, "utf8")).toBe("refreshed");
    // A newer host account file (reconnect) reseeds the copy.
    const later = new Date(Date.now() + 60_000);
    await writeFile(f.auth, "reconnected");
    await utimes(f.auth, later, later);
    await f.prepare();
    expect(await readFile(copy, "utf8")).toBe("reconnected");
    // A planted link is replaced, never written through.
    await rm(copy);
    await symlink(f.outside, copy);
    await f.prepare();
    expect((await lstat(copy)).isFile()).toBe(true);
    expect(await readFile(f.outside, "utf8")).toBe("fixture");
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

// Run on a macOS host outside any enclosing Seatbelt policy.
const available =
  process.env.AGENTOS_REQUIRE_SEATBELT === "1" || (await seatbeltAvailable());
it.skipIf(!available).each([false, true])(
  "enforces real Seatbelt file access (full access = %s)",
  async (fullAccess) => {
    const f = await fixture();
    try {
      const { launch, env } = await f.prepare(fullAccess);
      const script = `
        const assert = require("node:assert/strict");
        const fs = require("node:fs");
        const path = require("node:path");
        const { spawnSync } = require("node:child_process");
        const p = JSON.parse(process.argv[1]);
        const denied = (fn) => assert.throws(fn, { code: /^(EPERM|EACCES)$/ });
        fs.writeFileSync(path.join(p.work, "ok"), "ok");
        fs.writeFileSync(path.join(process.env.HOME, "session"), "ok");
        fs.writeFileSync(path.join(process.env.TMPDIR, "scratch"), "ok");
        fs.writeFileSync(path.join(process.env.CLAUDE_CODE_TMPDIR, "claude"), "ok");
        // Trust anchors come through securityd; keychain files stay closed.
        denied(() => fs.readFileSync("/Library/Keychains/System.keychain"));
        denied(() => fs.readdirSync(path.join(p.root, "Library", "Keychains")));
        fs.writeFileSync(process.env.xcrun_db, "ok");
        const copy = path.join(process.env.CODEX_HOME, "auth.json");
        assert.equal(fs.readFileSync(copy, "utf8"), "fixture credential");
        fs.writeFileSync(copy, "refreshed");
        denied(() => fs.readFileSync(path.join(p.account, "auth.json")));
        denied(() => fs.writeFileSync(path.join(p.account, "auth.json"), "no"));
        assert.ok(require("node:os").userInfo().username);
        assert.equal(fs.realpathSync(process.cwd()), p.work);
        assert.equal(spawnSync("/bin/sh", ["-c", "exit 7"]).status, 7);
        assert.ok(fs.readFileSync(path.join(p.git, "worktrees", "one", "commondir"), "utf8"));
        denied(() => fs.readFileSync(p.control));
        const child = spawnSync(process.execPath, [
          "-e",
          \`try { require("node:fs").readFileSync(process.argv[1]); }
           catch (error) { process.exit(["EPERM", "EACCES"].includes(error.code) ? 42 : 1); }\`,
          p.control,
        ]);
        assert.equal(child.status, 42, String(child.stderr));
        denied(() => fs.readFileSync(path.join(p.work, "alias")));
        denied(() => fs.readFileSync(path.join(p.other, "private.txt")));
        // Git metadata, including bare repositories named *.git.
        denied(() => fs.writeFileSync(path.join(p.work, ".git"), "no"));
        denied(() => fs.writeFileSync(path.join(p.work, ".GIT"), "no"));
        denied(() => fs.writeFileSync(path.join(p.git, "config"), "no"));
        denied(() => fs.mkdirSync(path.join(p.work, "repo.git")));
        denied(() => fs.writeFileSync(path.join(p.work, "notes.Git"), "no"));
        fs.mkdirSync(path.join(p.work, ".github"));
        fs.writeFileSync(path.join(p.work, ".gitignore"), "ok");
        fs.writeFileSync(path.join(p.work, "notes.gitx"), "ok");
        fs.writeFileSync(path.join(p.work, "git"), "ok");
        // Hard links: fine inside the workspace, never to protected files.
        fs.linkSync(path.join(p.work, "ok"), path.join(p.work, "ok-link"));
        denied(() => fs.linkSync(path.join(p.git, "config"), path.join(p.work, "config")));
        denied(() => fs.linkSync(p.control, path.join(p.work, "settings")));
        denied(() => fs.linkSync(path.join(p.work, "ok"), path.join(p.reference, "planted")));
        // Ancestors of protected paths and read-only grants stay in place.
        denied(() => fs.renameSync(path.dirname(path.dirname(p.other)), path.join(p.work, "moved")));
        denied(() => fs.renameSync(path.dirname(p.locked), path.join(p.work, "moved")));
        denied(() => fs.rmdirSync(p.locked));
        denied(() => fs.writeFileSync(path.join(p.reference, "blocked"), "no"));
        denied(() => fs.writeFileSync(path.join(p.locked, "blocked"), "no"));
        // Symlinked protected home paths are protected at the target too.
        denied(() => fs.readFileSync(path.join(p.realSsh, "id")));
        denied(() => fs.readFileSync(path.join(p.root, ".ssh", "id")));
        denied(() => fs.writeFileSync(path.join(p.root, ".gitconfig"), "no"));
        denied(() => fs.writeFileSync(path.join(p.root, "Library", "Preferences", "com.apple.security.plist"), "no"));
        denied(() => fs.renameSync(path.join(p.root, "Library", "Preferences"), path.join(p.root, "moved")));
        denied(() => fs.writeFileSync(path.join(p.root, "dotfiles", "gitconfig"), "no"));
        // Locations the host executes from outside the sandbox.
        denied(() => fs.writeFileSync(path.join(p.hostBin, "claude"), "no"));
        denied(() => fs.writeFileSync(path.join(p.nvm, "nvm.sh"), "no"));
        denied(() => fs.writeFileSync(path.join(p.hostTemp, "C", "xcrun_db"), "no"));
        denied(() => fs.writeFileSync(path.join(p.hostTemp, "T", "xcrun_db"), "no"));
        denied(() => fs.writeFileSync(path.join(p.bare, "config"), "no"));
        if (p.full) {
          fs.writeFileSync(p.outside, "ok");
        } else {
          denied(() => fs.readFileSync(p.outside));
          denied(() => fs.writeFileSync(p.outside, "no"));
        }
      `;
      const command = launch(
        {
          bin: process.execPath,
          args: [
            "-e",
            script,
            JSON.stringify({
              root: f.root,
              work: f.work,
              reference: f.reference,
              locked: f.locked,
              git: f.hostGit,
              account: f.account,
              control: f.control,
              outside: f.outside,
              other: f.other,
              realSsh: f.realSsh,
              hostBin: f.hostBin,
              nvm: f.nvm,
              hostTemp: f.hostTemp,
              bare: f.bare,
              full: fullAccess,
            }),
          ],
        },
        { agentId: "selected", revisionId: "revision", cwd: f.work },
      );
      const result = spawnSync(command.bin, command.args, {
        cwd: f.work,
        env,
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.status, result.stderr || result.error?.message).toBe(0);
      expect(await readFile(f.auth, "utf8")).toBe("fixture credential");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);

it("keeps the agent home read-only for a summary run, and its runtime state writable", async () => {
  const f = await fixture();
  try {
    const home = join(f.data, "agent-workspaces", "selected");
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "notes.md"), "fixture");
    const readOnly = { cwd: home, folders: [], readOnlyHome: true };
    const { launch, env } = await f.prepare(false, process.execPath, readOnly);
    const context = { agentId: "selected", revisionId: "r", cwd: home };
    const profile = launch({ bin: process.execPath, args: [] }, context)
      .args[1]!;
    const writes = profile
      .split("\n")
      .filter((line) => line.startsWith("(allow file-read* file-write*"));
    expect(writes.join("\n")).not.toContain(`(subpath "${home}")`);
    // The last rules win: the home is reopened for reads after the app
    // data deny, and write-denied after that.
    const lines = profile.split("\n");
    const last = (test: (line: string) => boolean) =>
      lines.reduce((found, line, index) => (test(line) ? index : found), -1);
    const dataDeny = last(
      (line) =>
        line.startsWith("(deny file-read* file-write* file-link") &&
        line.includes(`(subpath "${f.data}")`),
    );
    const readable = last(
      (line) =>
        line.startsWith("(allow file-read* ") &&
        line.includes(`(subpath "${home}")`),
    );
    const writeDeny = last(
      (line) =>
        line.startsWith("(deny file-write* file-link") &&
        line.includes(`(subpath "${home}")`),
    );
    expect(dataDeny).toBeGreaterThan(-1);
    expect(readable).toBeGreaterThan(dataDeny);
    expect(writeDeny).toBeGreaterThan(readable);
    // An ordinary run may write its home.
    const normal = (
      await f.prepare(false, process.execPath, { cwd: home, folders: [] })
    ).launch({ bin: process.execPath, args: [] }, context).args[1]!;
    expect(
      normal
        .split("\n")
        .filter((line) => line.startsWith("(allow file-read* file-write*"))
        .join("\n"),
    ).toContain(`(subpath "${home}")`);
    if (!available) return;
    const script = `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const path = require("node:path");
      const [home, other] = process.argv.slice(1);
      const denied = (fn) => assert.throws(fn, { code: /^(EPERM|EACCES)$/ });
      denied(() => fs.writeFileSync(path.join(home, "x"), "no"));
      assert.equal(fs.readFileSync(path.join(home, "notes.md"), "utf8"), "fixture");
      fs.readdirSync(home);
      const session = path.join(process.env.HOME, "session");
      fs.writeFileSync(session, "ok");
      denied(() => fs.linkSync(session, path.join(home, "linked")));
      denied(() => fs.renameSync(session, path.join(home, "moved")));
      denied(() => fs.renameSync(path.join(home, "notes.md"), path.join(process.env.HOME, "notes.md")));
      denied(() => fs.readFileSync(path.join(other, "private.txt")));
      denied(() => fs.readdirSync(other));
    `;
    const command = launch(
      { bin: process.execPath, args: ["-e", script, home, f.other] },
      context,
    );
    const result = spawnSync(command.bin, command.args, {
      cwd: home,
      env,
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status, result.stderr || result.error?.message).toBe(0);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

// A runtime installed inside a protected home folder, like standalone Codex
// in ~/.codex/packages/standalone/releases/<version>/bin/codex.
async function installRuntime(root: string) {
  const release = join(
    root,
    ".codex",
    "packages",
    "standalone",
    "releases",
    "1.0.0",
  );
  await mkdir(join(release, "bin"), { recursive: true });
  await mkdir(join(release, "codex-path"), { recursive: true });
  await Promise.all([
    writeFile(
      join(release, "codex-package.json"),
      '{"entrypoint":"bin/codex"}',
    ),
    writeFile(join(release, "codex-path", "rg"), "fixture helper"),
    writeFile(join(root, ".codex", "auth.json"), "host credential"),
    writeFile(join(root, ".codex", "config.toml"), "host config"),
    // A cloned copy of node stands in for the runtime program.
    copyFile(
      await realpath(process.execPath),
      join(release, "bin", "codex"),
      constants.COPYFILE_FICLONE,
    ),
  ]);
  return { release, bin: join(release, "bin", "codex") };
}

it("reopens only the runtime package inside a protected folder", async () => {
  const f = await fixture();
  try {
    const { release, bin } = await installRuntime(f.root);
    const render = async () =>
      (await f.prepare(true, bin)).launch(
        { bin, args: [] },
        { agentId: "selected", revisionId: "revision", cwd: f.work },
      ).args[1]!;
    const profile = await render();
    expect(profile).toContain(`(subpath "${release}")`);
    expect(profile).toContain(`(subpath "${join(f.root, ".codex")}")`);
    // A manifest at the protected folder itself never reopens it.
    await writeFile(join(f.root, ".codex", "package.json"), "{}");
    await rm(join(release, "codex-package.json"));
    await rm(join(release, "bin", "codex"));
    await mkdir(join(f.root, ".codex", "bin"));
    await copyFile(
      await realpath(process.execPath),
      join(f.root, ".codex", "bin", "codex"),
      constants.COPYFILE_FICLONE,
    );
    const guarded = await (
      await f.prepare(true, join(f.root, ".codex", "bin", "codex"))
    ).launch(
      { bin, args: [] },
      { agentId: "selected", revisionId: "revision", cwd: f.work },
    ).args[1]!;
    // Only the protected-root deny names the folder itself.
    expect(guarded.split(`(subpath "${join(f.root, ".codex")}")`)).toHaveLength(
      2,
    );
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

it.skipIf(!available).each([false, true])(
  "starts a runtime installed inside a protected folder (full access = %s)",
  async (fullAccess) => {
    const f = await fixture();
    try {
      const { release, bin } = await installRuntime(f.root);
      const { launch, env } = await f.prepare(fullAccess, bin);
      const script = `
        const assert = require("node:assert/strict");
        const fs = require("node:fs");
        const path = require("node:path");
        const [release, codex] = process.argv.slice(1);
        const denied = (fn) => assert.throws(fn, { code: /^(EPERM|EACCES)$/ });
        assert.ok(fs.readFileSync(path.join(release, "codex-package.json"), "utf8"));
        assert.equal(fs.readFileSync(path.join(release, "codex-path", "rg"), "utf8"), "fixture helper");
        assert.equal(fs.realpathSync(process.execPath), path.join(release, "bin", "codex"));
        denied(() => fs.writeFileSync(path.join(release, "codex-path", "rg"), "no"));
        denied(() => fs.writeFileSync(path.join(release, "planted"), "no"));
        denied(() => fs.renameSync(release, path.join(path.dirname(release), "moved")));
        denied(() => fs.readFileSync(path.join(codex, "auth.json")));
        denied(() => fs.readFileSync(path.join(codex, "config.toml")));
        denied(() => fs.readdirSync(codex));
        assert.equal(fs.readFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "utf8"), "fixture credential");
      `;
      const command = launch(
        { bin, args: ["-e", script, release, join(f.root, ".codex")] },
        { agentId: "selected", revisionId: "revision", cwd: f.work },
      );
      const result = spawnSync(command.bin, command.args, {
        cwd: f.work,
        env,
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.status, result.stderr || result.error?.message).toBe(0);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
