import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { canaryCredential, canaryRoot } from "../canary/fixtures";

let root: string;
afterEach(() => rm(root, { recursive: true, force: true }));

async function fixture() {
  root = await realpath(await mkdtemp(join(tmpdir(), "canary-fixture-")));
  const home = join(root, "home");
  const files = {
    codex: join(home, ".codex", "auth.json"),
    app: join(home, "Library", "Application Support", "agentos-v2", "a.json"),
    account: join(root, "data", "runtime-accounts", "codex", "x", "auth.json"),
    canary: join(root, "canary", "auth.json"),
    custom: join(root, "custom-codex", "auth.json"),
  };
  for (const file of Object.values(files)) {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "{}");
  }
  const refused = (path: string) =>
    expect(canaryCredential(path, home)).rejects.toThrow(/dedicated canary/);
  return { home, refused, ...files };
}

it("accepts a dedicated canary sign-in", async () => {
  const f = await fixture();
  await expect(canaryCredential(f.canary, f.home)).resolves.toBe(f.canary);
});

it("refuses live logins, also through symlinks", async () => {
  const f = await fixture();
  await f.refused(f.codex);
  await f.refused(f.app);
  await f.refused(f.account);
  await symlink(f.codex, join(root, "alias.json"));
  await f.refused(join(root, "alias.json"));
});

// The same folder under another resolved spelling on macOS. The fixture root
// is already resolved (/private/var/folders/...), so the data volume spelling
// of it exists. The file has a single link, so only the folder identity check
// can refuse it.
it.runIf(process.platform === "darwin")(
  "refuses a live login through the data volume path",
  async () => {
    const f = await fixture();
    const alias = "/System/Volumes/Data" + f.codex;
    expect(existsSync(alias)).toBe(true);
    expect(await realpath(alias)).not.toBe(f.codex);
    await f.refused(alias);
  },
);

it("refuses a live login in a custom CODEX_HOME", async () => {
  const f = await fixture();
  const codexHome = join(f.custom, "..");
  await expect(canaryCredential(f.custom, f.home, codexHome)).rejects.toThrow(
    /dedicated canary/,
  );
  // A relative spelling of the same folder is refused too.
  await expect(
    canaryCredential(f.custom, f.home, relative(process.cwd(), codexHome)),
  ).rejects.toThrow(/dedicated canary/);
  await expect(canaryCredential(f.canary, f.home, codexHome)).resolves.toBe(
    f.canary,
  );
});

it("refuses a hard-linked credential", async (context) => {
  const f = await fixture();
  const copy = join(root, "canary", "linked.json");
  try {
    await link(f.codex, copy);
  } catch {
    context.skip(); // Hard links are not allowed here.
  }
  await f.refused(copy);
});

it("sweeps only stale run folders inside a plain canary folder", async () => {
  const f = await fixture();
  const runs = join(f.home, ".agentos-runtime-canary");
  await mkdir(join(runs, "run-old"), { recursive: true });
  await mkdir(join(runs, "run-new"));
  await mkdir(join(runs, "keep-old"));
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  await utimes(join(runs, "run-old"), old, old);
  await utimes(join(runs, "keep-old"), old, old);
  await canaryRoot(runs, 60 * 60_000);
  expect((await readdir(runs)).sort()).toEqual(["keep-old", "run-new"]);

  // A symlinked root is refused before anything is removed.
  const elsewhere = join(root, "elsewhere");
  await mkdir(join(elsewhere, "run-backup"), { recursive: true });
  await utimes(join(elsewhere, "run-backup"), old, old);
  const linked = join(root, "linked-root");
  await symlink(elsewhere, linked);
  await expect(canaryRoot(linked, 60 * 60_000)).rejects.toThrow(/plain/);
  expect(await readdir(elsewhere)).toEqual(["run-backup"]);
});
