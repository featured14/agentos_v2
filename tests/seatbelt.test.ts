import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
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
  authFile: "/app/data/accounts/selected/auth.json",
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
  const denied = '(deny file-read* file-write* (subpath "/app/data")';
  expect(profile.indexOf(denied)).toBeGreaterThan(
    profile.indexOf("(allow file-read* file-write*)"),
  );
  expect(profile).toContain('(subpath "/repo/metadata")');
  expect(profile).toContain("(?i)(^|/)[.]git(/|$)");
  expect(profile).toContain('global-name "com.apple.windowserver.active"');
  expect(profile).not.toContain('global-name "com.apple.securityd"');
  expect(profile).toContain('(allow network-outbound (remote ip "*:*"))');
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
  await Promise.all(
    [reference, git, app, account, other].map((path) =>
      mkdir(path, { recursive: true }),
    ),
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
    symlink(control, join(work, "alias")),
  ]);
  const prepare = seatbeltLauncher(data, root, app);
  return {
    root,
    work,
    reference,
    hostGit,
    account,
    auth,
    control,
    outside,
    other,
    data,
    prepare: (fullAccess = false) =>
      prepare({
        agentId: "selected",
        accountId: "account",
        cwd: work,
        bin: process.execPath,
        env: { CODEX_HOME: account },
        folders: [
          { path: work, mode: "write" },
          { path: reference, mode: "read" },
        ],
        fullAccess,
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
    expect(command.args[1]).toContain(`(subpath "${f.hostGit}")`);
    expect(env.CODEX_HOME).toBe(
      join(f.data, "runtime-turns", "selected", "account"),
    );
    expect(await realpath(join(env.CODEX_HOME!, "auth.json"))).toBe(f.auth);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});

// Run on a macOS host outside any enclosing Seatbelt policy.
const available =
  process.env.AGENTOS_REQUIRE_SEATBELT === "1" || seatbeltAvailable();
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
        const [work, reference, git, account, control, outside, other, full] = process.argv.slice(1);
        const denied = (fn) => assert.throws(fn, { code: /^(EPERM|EACCES)$/ });
        fs.writeFileSync(path.join(work, "ok"), "ok");
        fs.writeFileSync(path.join(process.env.HOME, "session"), "ok");
        assert.ok(fs.readFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "utf8"));
        denied(() => fs.writeFileSync(path.join(account, "auth.json"), "no"));
        denied(() => fs.readFileSync(control));
        const child = require("node:child_process").spawnSync(process.execPath, [
          "-e",
          \`try { require("node:fs").readFileSync(process.argv[1]); }
           catch (error) { process.exit(["EPERM", "EACCES"].includes(error.code) ? 42 : 1); }\`,
          control,
        ]);
        assert.equal(child.status, 42, String(child.stderr));
        denied(() => fs.readFileSync(path.join(work, "alias")));
        denied(() => fs.readFileSync(path.join(other, "private.txt")));
        denied(() => fs.writeFileSync(path.join(work, ".git"), "no"));
        denied(() => fs.writeFileSync(path.join(git, "config"), "no"));
        denied(() => fs.renameSync(path.dirname(path.dirname(other)), path.join(work, "moved")));
        if (full === "true") {
          fs.writeFileSync(outside, "ok");
        } else {
          denied(() => fs.readFileSync(outside));
          denied(() => fs.writeFileSync(outside, "no"));
          denied(() => fs.writeFileSync(path.join(reference, "blocked"), "no"));
        }
      `;
      const command = launch(
        {
          bin: process.execPath,
          args: [
            "-e",
            script,
            f.work,
            f.reference,
            f.hostGit,
            f.account,
            f.control,
            f.outside,
            f.other,
            String(fullAccess),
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
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
