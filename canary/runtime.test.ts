// Opt-in canary (`npm run canary:runtime`): the installed Codex and Claude
// CLIs under the real Seatbelt profile. Needs an unconfined macOS host and
// the network. See "Runtime canary" in docs/agent-definitions.md.
import { spawn } from "node:child_process";
import { access, cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { toolPath } from "../src/core/tool-path";
import {
  disableClaudeUpdates,
  disableCodexUpdates,
} from "../src/runtimes/managed/manifest";
import { runtimeAdapter } from "../src/core/runtime-adapter";
import type { TurnEvent } from "../src/shared/chat";
import type { RuntimeId } from "../src/shared/runtimes";
import {
  canaryAccount,
  canaryData,
  canaryLogin,
  canarySeatbelt,
  home,
  sweepCanaryRuns,
} from "./fixtures";

const model = {
  codex: process.env.AGENTOS_CANARY_CODEX_MODEL ?? "gpt-5.6-luna",
  claude: process.env.AGENTOS_CANARY_CLAUDE_MODEL ?? "claude-haiku-5-5",
};

const cleanup: string[] = [];
beforeAll(sweepCanaryRuns);
afterEach(async () => {
  for (const dir of cleanup.splice(0))
    await rm(dir, { recursive: true, force: true });
});

async function prepare(
  runtime: RuntimeId,
  credential?: string,
  systemBin?: string,
) {
  const data = await canaryData();
  cleanup.push(data);
  const accountId = "canary";
  const agentId = "canary-agent";
  const env = {
    ...(await canaryAccount(data, runtime, accountId, credential)),
    PATH: toolPath,
    ...(runtime === "claude" && disableClaudeUpdates),
  };
  const entrypoint = runtime === "claude" ? "claude" : "bin/codex";
  let bin = systemBin;
  if (!bin) {
    const source =
      runtime === "claude"
        ? process.env.AGENTOS_CANARY_CLAUDE_BIN
        : process.env.AGENTOS_CANARY_CODEX_BIN;
    if (!source || !isAbsolute(source))
      throw new Error(
        `Set AGENTOS_CANARY_${runtime.toUpperCase()}_BIN to an absolute managed executable path.`,
      );
    const root =
      runtime === "claude" ? dirname(source) : dirname(dirname(source));
    const version = basename(root);
    if (
      source !== join(root, entrypoint) ||
      !/^\d+\.\d+\.\d+-[a-z0-9-]+$/.test(version) ||
      basename(dirname(root)) !== "versions" ||
      basename(dirname(dirname(root))) !== runtime
    ) {
      throw new Error("Runtime canary requires a managed version directory.");
    }
    await access(join(root, "install.json"));
    const destination = join(data, "runtimes", runtime, "versions", version);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await cp(root, destination, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    bin = join(destination, entrypoint);
  }
  const cwd = join(data, "agent-workspaces", agentId);
  const sandbox = await canarySeatbelt(data, [join(data, "runtimes")])({
    agentId,
    accountId,
    cwd,
    bin,
    env,
    folders: [],
    fullAccess: false,
  });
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

describe("runtime CLIs under the Seatbelt profile", () => {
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
    ...disableCodexUpdates,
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
    it.skipIf(!canaryLogin[runtime])(
      `${runtime} completes a real turn`,
      { timeout: 180_000 },
      async () => {
        const p = await prepare(runtime, canaryLogin[runtime]);
        const events: TurnEvent[] = [];
        const result = await runtimeAdapter(runtime, p.launch).run(
          {
            bin: p.bin,
            model: model[runtime],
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
