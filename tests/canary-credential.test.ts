import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { canaryCredential } from "./fixtures/canary-credential";

let root: string;
afterEach(() => rm(root, { recursive: true, force: true }));

async function fixture() {
  root = await realpath(await mkdtemp(join(tmpdir(), "canary-credential-")));
  const home = join(root, "home");
  const files = {
    codex: join(home, ".codex", "auth.json"),
    app: join(home, "Library", "Application Support", "agentos-v2", "a.json"),
    account: join(root, "data", "runtime-accounts", "codex", "x", "auth.json"),
    canary: join(root, "canary", "auth.json"),
  };
  for (const file of Object.values(files)) {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, "{}");
  }
  return { home, ...files };
}

it("accepts a dedicated canary sign-in", async () => {
  const f = await fixture();
  await expect(canaryCredential(f.canary, f.home)).resolves.toBe(f.canary);
});

it("refuses live logins, also through links and aliases", async () => {
  const f = await fixture();
  const refused = (path: string) =>
    expect(canaryCredential(path, f.home)).rejects.toThrow(/dedicated canary/);
  await refused(f.codex);
  await refused(f.app);
  await refused(f.account);
  await symlink(f.codex, join(root, "alias.json"));
  await refused(join(root, "alias.json"));
  await link(f.codex, join(root, "hardlink.json"));
  await refused(join(root, "hardlink.json"));
  // The same folder under another resolved spelling on macOS.
  const data = "/System/Volumes/Data" + f.codex;
  if (existsSync(data)) await refused(data);
});
