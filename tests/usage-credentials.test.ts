import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  clearPollCredentials,
  savePollRefresh,
} from "../src/usage/credentials";

function auth(day: number) {
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    last_refresh: `2026-01-0${day}T00:00:00Z`,
    tokens: {
      access_token: `fixture-access-${day}`,
      id_token: "fixture-id",
      refresh_token: `fixture-refresh-${day}`,
      account_id: "fixture-account",
    },
  });
}

it.each([
  {
    scenario: "a valid refresh",
    copy: auth(2),
    stored: auth(1),
    expected: auth(2),
  },
  {
    scenario: "an unchanged copy",
    copy: auth(1),
    stored: auth(1),
    expected: auth(1),
  },
  {
    scenario: "an older refresh",
    copy: auth(2),
    stored: auth(3),
    expected: auth(3),
  },
  {
    scenario: "an invalid refresh",
    copy: '{"last_refresh":"2026-01-03T00:00:00Z"}',
    stored: auth(1),
    expected: auth(1),
  },
])(
  "handles $scenario and removes the disposable credentials",
  async ({ copy: copied, stored, expected }) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "usage-auth-")));
    const account = randomUUID();
    const source = join(
      root,
      "runtime-accounts",
      "codex",
      account,
      "auth.json",
    );
    const copy = join(
      root,
      "runtime-turns",
      "usage-poller",
      account,
      randomUUID(),
      "auth.json",
    );
    try {
      await mkdir(dirname(source), { recursive: true });
      await mkdir(dirname(copy), { recursive: true });
      await writeFile(source, stored, { mode: 0o600 });
      const before = await stat(source);
      await writeFile(copy, copied);

      await savePollRefresh({ source, copy, seed: Buffer.from(auth(1)) });
      await clearPollCredentials(root, account);

      const after = await stat(source);
      expect(await readFile(source, "utf8")).toBe(expected);
      expect(after.mode & 0o777).toBe(0o600);
      if (expected === stored) expect(after.ino).toBe(before.ino);
      else expect(after.ino).not.toBe(before.ino);
      await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
