// Opt-in canary: the installed Codex and Claude CLIs under the real Seatbelt
// profile. Needs an unconfined macOS host, the network and
// AGENTOS_RUNTIME_CANARY=1. See "Runtime canary" in docs/agent-definitions.md.
import { spawn } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { runtimeAdapter } from "../src/core/runtime-adapter";
import { inside, seatbeltLauncher } from "../src/core/seatbelt";
import type { TurnEvent } from "../src/shared/chat";
import type { RuntimeId } from "../src/shared/runtimes";

const enabled = process.env.AGENTOS_RUNTIME_CANARY === "1";
// The login's home, not $HOME, which test runners may point elsewhere.
const home = userInfo().homedir;
const searchPath = [
  join(home, ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];
const config = {
  codex: {
    bin: process.env.AGENTOS_CANARY_CODEX_BIN ?? join(home, ".local/bin/codex"),
    model: process.env.AGENTOS_CANARY_CODEX_MODEL ?? "gpt-5.6-luna",
    // auth.json of a dedicated canary sign-in (never ~/.codex/auth.json).
    credential: process.env.AGENTOS_CANARY_CODEX_AUTH,
  },
  claude: {
    bin:
      process.env.AGENTOS_CANARY_CLAUDE_BIN ?? join(home, ".local/bin/claude"),
    model: process.env.AGENTOS_CANARY_CLAUDE_MODEL ?? "claude-haiku-5-5",
    // A setup token (`claude setup-token`), passed only in the environment.
    credential: process.env.AGENTOS_CANARY_CLAUDE_TOKEN,
  },
};

// The canary uses only a dedicated sign-in. Refuse the user's own Codex
// login and any AgentOS account file, also through symlinks.
async function canaryCredential(path: string) {
  const source = await realpath(path);
  const live = await Promise.all(
    [".codex", "Library/Application Support"].map((dir) =>
      realpath(join(home, dir)).catch(() => join(home, dir)),
    ),
  );
  if (
    live.some((dir) => inside(source, dir)) ||
    source.split("/").includes("runtime-accounts")
  )
    throw new Error(
      "AGENTOS_CANARY_CODEX_AUTH must be a dedicated canary sign-in, not a live login.",
    );
  return source;
}

const prefix = ".agentos-runtime-canary-";
const cleanup: string[] = [];
// A killed run skips afterEach; its folder may hold a credential copy.
beforeAll(async () => {
  if (!enabled) return;
  for (const name of await readdir(home))
    if (name.startsWith(prefix))
      await rm(join(home, name), { recursive: true, force: true });
});
afterEach(async () => {
  for (const dir of cleanup.splice(0))
    await rm(dir, { recursive: true, force: true });
});

// A throwaway data folder shaped like the app's. It must sit outside the
// host temp parent, which the profile write-protects.
async function prepare(
  runtime: RuntimeId,
  credential?: string,
  bin = config[runtime].bin,
) {
  const data = await realpath(await mkdtemp(join(home, prefix)));
  cleanup.push(data);
  const accountId = "canary";
  const agentId = "canary-agent";
  const account = join(data, "runtime-accounts", runtime, accountId);
  await mkdir(account, { recursive: true, mode: 0o700 });
  const cwd = join(data, "agent-workspaces", agentId);
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  // Same shape as the provider's chat environment.
  let env: NodeJS.ProcessEnv = {
    PATH: searchPath.join(":"),
    LANG: "en_US.UTF-8",
    HOME: account,
    TMPDIR: account,
  };
  if (runtime === "codex") {
    const auth = join(account, "auth.json");
    if (credential) await copyFile(await canaryCredential(credential), auth);
    else
      await writeFile(auth, '{"OPENAI_API_KEY":"sk-agentos-canary-invalid"}', {
        mode: 0o600,
      });
    env = { ...env, CODEX_HOME: account };
  } else {
    env = {
      ...env,
      CLAUDE_CONFIG_DIR: account,
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      ...(credential
        ? { CLAUDE_CODE_OAUTH_TOKEN: credential }
        : { ANTHROPIC_API_KEY: "sk-ant-agentos-canary-invalid" }),
    };
  }
  const sandbox = await seatbeltLauncher(data, home, process.cwd(), {
    executableDirs: searchPath,
    tempDir: tmpdir(),
  })({ agentId, accountId, cwd, bin, env, folders: [], fullAccess: false });
  return { ...sandbox, bin, cwd, context: { agentId, revisionId: "r", cwd } };
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

// Messages a CLI prints when its provider rejects the key: the request went
// out, resolved, connected and passed TLS verification.
const rejected = {
  codex: /401 Unauthorized|invalid_api_key/,
  claude: /Invalid API key/,
};
const blocked =
  /UnknownIssuer|invalid peer certificate|error sending request|EEXIST/;

describe.skipIf(!enabled)("runtime CLIs under the Seatbelt profile", () => {
  // Codex signed in with ChatGPT talks to chatgpt.com, with an API key to
  // api.openai.com. A custom provider reaches the ChatGPT backend with a
  // dummy key, so both routes are covered without credentials.
  const codexArgs = (...extra: string[]) => [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-c",
    'cli_auth_credentials_store="file"',
    "-c",
    'sandbox_mode="danger-full-access"',
    ...extra,
    "Reply with OK.",
  ];
  it.each([
    { route: "codex: api.openai.com", runtime: "codex", args: codexArgs() },
    {
      route: "codex: chatgpt.com",
      runtime: "codex",
      args: codexArgs(
        "-c",
        'model_provider="canary"',
        "-c",
        'model_providers.canary={name="canary",base_url="https://chatgpt.com/backend-api/codex",wire_api="responses",env_key="AGENTOS_CANARY_KEY"}',
      ),
    },
    {
      route: "claude: api.anthropic.com",
      runtime: "claude",
      args: ["--print", "--setting-sources", "", "Reply with OK."],
    },
  ] as const)(
    "$route is reachable (no credentials)",
    { timeout: 120_000 },
    async ({ runtime, args }) => {
      const p = await prepare(runtime);
      const command = p.launch({ bin: p.bin, args: [...args] }, p.context);
      const { output } = await run(
        command.bin,
        command.args,
        { ...p.env, AGENTOS_CANARY_KEY: "agentos-canary-invalid" },
        p.cwd,
      );
      expect(output).toMatch(rejected[runtime]);
      expect(output).not.toMatch(blocked);
    },
  );

  // Skipped unless the runtime's canary credential is set.
  for (const runtime of ["codex", "claude"] as const)
    it.skipIf(!config[runtime].credential)(
      `${runtime} completes a real turn`,
      { timeout: 180_000 },
      async () => {
        const { credential, model } = config[runtime];
        const p = await prepare(runtime, credential);
        const events: TurnEvent[] = [];
        const result = await runtimeAdapter(runtime, p.launch).run(
          {
            bin: p.bin,
            model,
            effort: null,
            prompt: "Reply with exactly the word canary-ok and nothing else.",
            context: p.context,
            env: p.env,
            signal: AbortSignal.timeout(170_000),
          },
          (event) => events.push(event),
        );
        expect(
          events.filter((event) => event.type === "error"),
          JSON.stringify(events),
        ).toEqual([]);
        expect(result?.text.toLowerCase()).toContain("canary-ok");
      },
    );

  // securityd is reachable for TLS trust, so check that it does not hand
  // out keychain items. The same script runs outside the sandbox first, so
  // empty or missing keychains cannot make the check pass. A disposable
  // keychain would need an edit of the user's keychain search list.
  it("keeps the keychains closed to the runtime", async () => {
    const p = await prepare("claude", undefined, "/bin/sh");
    // Only item counts and exit codes leave the script, never contents.
    const script = `
      /usr/bin/security list-keychains >/dev/null 2>&1; echo "$?"
      for k in "$1" /Library/Keychains/System.keychain; do
        /usr/bin/security dump-keychain "$k" 2>/dev/null | grep -c '^keychain:'
      done
      cat "$1" >/dev/null 2>&1 && echo readable || echo denied`;
    const args = [
      "-c",
      script,
      "sh",
      join(home, "Library/Keychains/login.keychain-db"),
    ];
    const outside = await run(
      "/bin/sh",
      args,
      { PATH: "/usr/bin:/bin" },
      p.cwd,
    );
    const [status, login, system, file] = outside.output.trim().split(/\s+/);
    expect(status).toBe("0");
    expect(Number(login)).toBeGreaterThan(0);
    expect(Number(system)).toBeGreaterThan(0);
    expect(file).toBe("readable");
    const command = p.launch({ bin: "/bin/sh", args }, p.context);
    const { output } = await run(command.bin, command.args, p.env, p.cwd);
    expect(output.trim().split(/\s+/)).toEqual(["0", "0", "0", "denied"]);
  });
});
