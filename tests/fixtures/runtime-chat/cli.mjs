import fs from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
if (process.env.AGENTOS_SPAWN_MARKER)
  fs.writeFileSync(process.env.AGENTOS_SPAWN_MARKER, "spawned");
// Lets a test check that the runtime process is reaped.
if (process.env.AGENTOS_PID_FILE)
  fs.writeFileSync(process.env.AGENTOS_PID_FILE, String(process.pid));
// Chat wiring check: the turn must run with the launcher's environment and
// through the launcher's command, not the unsandboxed runtime target.
if (process.env.AGENTOS_EXPECT_SANDBOX === "1") {
  assert.equal(process.env.AGENTOS_SANDBOX_ENV, "1", "sandboxed env");
  assert.equal(process.title, "agentos-sandboxed", "sandboxed launch");
}
const args = process.argv.slice(2);
const claude = args.includes("--print");
const id = "39d97b84-2c22-4df5-b6d1-1b4e655fbf51";
const fullPrompt = fs.readFileSync(0, "utf8");
// A chat title request (agent/title.ts): never a real model, a fixed, noisy
// reply that the app must clean up ("Title: \"<first three words> notes!\"").
// It must come through the agent host's launcher, with no tools.
if (args.includes("--no-session-persistence") || args.includes("--ephemeral")) {
  assert.equal(process.title, "agentos-sandboxed", "sandboxed title");
  assert.equal(process.env.AGENTOS_SANDBOX_ENV, "1", "sandboxed title env");
  if (claude) {
    assert.equal(args[args.indexOf("--tools") + 1], "", "no tools");
    assert(args.includes("--strict-mcp-config"));
  } else {
    assert.equal(args[0], "exec");
    assert(args.includes("--ignore-user-config"));
    assert(args.some((arg) => arg.includes("shell_tool=false")));
    assert(args.includes('sandbox_mode="read-only"'));
  }
  assert.equal(
    args[args.indexOf("--model") + 1],
    process.env.AGENTOS_FIXTURE_MODEL ?? "test-model",
  );
  const message = /<message>\n([\s\S]*)\n<\/message>/.exec(fullPrompt)[1];
  const words = message.split(/\s+/).slice(0, 3).join(" ");
  // A helper the title CLI waits on ("wait": until the file named by
  // AGENTOS_HELPER_RELEASE exists) or leaves behind ("leave").
  const helperMode = process.env.AGENTOS_TITLE_HELPER;
  if (helperMode) {
    const helper = spawn(
      process.execPath,
      helperMode === "wait"
        ? [
            "-e",
            "const fs = require('node:fs'); setInterval(() => fs.existsSync(process.argv[1]) && process.exit(0), 20)",
            process.env.AGENTOS_HELPER_RELEASE,
          ]
        : ["-e", "setInterval(() => {}, 1000)"],
      { stdio: "ignore" },
    );
    fs.writeFileSync(process.env.AGENTOS_HELPER_PID_FILE, String(helper.pid));
    if (helperMode === "wait") {
      const [code] = await new Promise((done) =>
        helper.once("exit", (...end) => done(end)),
      );
      if (code !== 0) process.exit(3);
    } else helper.unref();
  }
  const answer = `Title: "${words} notes!"`;
  const events = claude
    ? [{ type: "result", subtype: "success", is_error: false, result: answer }]
    : [
        {
          type: "item.completed",
          item: { type: "agent_message", text: answer },
        },
        { type: "turn.completed" },
      ];
  await new Promise((done) => {
    process.stdout.write(
      events.map((event) => JSON.stringify(event)).join("\n") + "\n",
      done,
    );
  });
  process.exit(0);
}
// Bridged turns start with the app's generated tool preamble; the fixture's
// commands are the rest. AGENTOS_EXPECT_PROMPT still sees the whole prompt.
const prompt = fullPrompt
  .replace("You may use emojis (Unicode or :shortcodes:) sparingly.\n\n", "")
  // A new chat's project note.
  .replace(/^This chat belongs to your project "[^"\n]*"\. [^\n]*\n\n/, "")
  // A compacted chat's continuation note opens its fresh session.
  .replace(/^<agentos_compacted>\n[\s\S]*?\n<\/agentos_compacted>\n\n/, "")
  .replace(/^<agentos_tools>\n[\s\S]*?\n<\/agentos_tools>\n\n/, "")
  // Recalled memories (and share decisions) come next.
  .replace(/^<agentos_memories>\n[\s\S]*?\n<\/agentos_memories>\n\n/, "")
  // Reminders shown since the last turn, and a scheduled wake-up's note.
  .replace(/^<agentos_reminders>\n[\s\S]*?\n<\/agentos_reminders>\n\n/, "")
  .replace(
    /^<agentos_scheduled_wakeup>\n[\s\S]*?\n<\/agentos_scheduled_wakeup>\n\n/,
    "",
  );
// Runs without ever producing output, e.g. to crash its host meanwhile.
if (prompt === "hang") await new Promise(() => setInterval(() => {}, 1000));
// Replies after a pause: a reply that is still running, or one that ends
// while the user looks at another chat.
const slow = /^slow (\d{1,2})$/.exec(prompt);
if (slow) await new Promise((done) => setTimeout(done, Number(slow[1]) * 1000));
// Leaves a helper running after this CLI exits, detached from its tree.
if (prompt === "daemon" || prompt === "daemon-stdio") {
  const helper = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    // "daemon-stdio": the helper holds this CLI's stdout and stderr open.
    {
      stdio: prompt === "daemon" ? "ignore" : ["ignore", "inherit", "inherit"],
    },
  );
  helper.unref();
  fs.writeFileSync(process.env.AGENTOS_HELPER_PID_FILE, String(helper.pid));
}
if (process.env.AGENTOS_EXPECT_PROMPT !== undefined)
  assert.equal(fullPrompt, process.env.AGENTOS_EXPECT_PROMPT);
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const flag = (name, value) => {
  const index = args.indexOf(name);
  assert.notEqual(index, -1, name);
  if (value !== undefined) assert.equal(args[index + 1], value, name);
};
flag("--model", process.env.AGENTOS_FIXTURE_MODEL ?? "test-model");
if (claude) {
  flag("--effort", process.env.AGENTOS_FIXTURE_EFFORT ?? "high");
  flag("--output-format", "stream-json");
  flag("--include-partial-messages");
  // A compaction's summary turn runs without tools.
  flag(
    "--tools",
    fullPrompt.startsWith("This conversation is being compacted")
      ? ""
      : "default",
  );
  flag("--permission-mode", "bypassPermissions");
  flag("--permission-prompts", "none");
  flag("--setting-sources", "");
  flag("--strict-mcp-config");
  flag("--settings", '{"sandbox":{"enabled":false},"autoMemoryEnabled":false}');
  if (prompt === "resume") assert.deepEqual(args.slice(-2), ["--resume", id]);
  send({ type: "system", subtype: "init", session_id: id });
  if (prompt === "check quota") {
    send({
      type: "rate_limit_event",
      rate_limit_info: { rateLimitType: "five_hour", utilization: 0.25 },
    });
    send({
      type: "rate_limit_event",
      rate_limit_info: { rateLimitType: "unsupported" },
    });
  }
} else {
  assert.equal(args[0], "exec");
  flag("--json");
  flag("--ignore-user-config");
  flag("--ignore-rules");
  const config = args.flatMap((arg, i) => (arg === "-c" ? [args[i + 1]] : []));
  const projects = config.find((setting) => setting.startsWith("projects="));
  assert(
    projects?.includes(
      `${JSON.stringify(process.cwd())} = { trust_level = "untrusted" }`,
    ),
  );
  for (const setting of [
    'sandbox_mode="danger-full-access"',
    'approval_policy="never"',
    `model_reasoning_effort="${process.env.AGENTOS_FIXTURE_EFFORT ?? "high"}"`,
  ])
    assert(config.includes(setting), setting);
  assert.equal(args.at(-1), "-");
  if (prompt === "resume") {
    assert.equal(args[1], "resume");
    assert.equal(args.at(-2), id);
  }
  send({ type: "thread.started", thread_id: id });
}
// Context use: "fill" leaves the context 90% full, other turns 5%. Claude
// reports it per API call, Codex in its session log under CODEX_HOME.
const contextTokens = prompt === "fill" ? 180_000 : 10_000;
if (claude)
  send({
    type: "stream_event",
    parent_tool_use_id: null,
    event: {
      type: "message_start",
      message: {
        usage: {
          input_tokens: 1000,
          cache_read_input_tokens: contextTokens - 1000,
          cache_creation_input_tokens: 0,
          output_tokens: 1,
        },
      },
    },
  });
function codexLog() {
  const home = process.env.CODEX_HOME;
  if (claude || !home) return;
  const now = new Date();
  const two = (n) => String(n).padStart(2, "0");
  const dir = join(
    home,
    "sessions",
    String(now.getFullYear()),
    two(now.getMonth() + 1),
    two(now.getDate()),
  );
  fs.mkdirSync(dir, { recursive: true });
  const usage = {
    input_tokens: contextTokens,
    cached_input_tokens: 0,
    output_tokens: 500,
    total_tokens: contextTokens + 500,
  };
  fs.appendFileSync(
    join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`),
    JSON.stringify({
      timestamp: now.toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: usage,
          last_token_usage: usage,
          model_context_window: 200_000,
        },
      },
    }) + "\n",
  );
}
const claudeResult = (result) => {
  send({
    type: "stream_event",
    parent_tool_use_id: null,
    event: { type: "message_delta", usage: { output_tokens: 500 } },
  });
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    usage: { input_tokens: 8, cache_read_input_tokens: 2, output_tokens: 4 },
    modelUsage: {
      [process.env.AGENTOS_FIXTURE_MODEL ?? "test-model"]: {
        contextWindow: 200_000,
      },
    },
  });
};
// A compaction asks for a continuation note; "continued?" tells whether the
// turn opened a session with one.
const plain = fullPrompt.startsWith("This conversation is being compacted")
  ? "Continuation note: the user said hello."
  : prompt === "continued?"
    ? fullPrompt.includes("<agentos_compacted>\n") &&
      fullPrompt.includes("Continuation note: the user said hello.")
      ? "Continued from the note."
      : "No note."
    : undefined;
// A summary turn that reaches for a tool instead (and then keeps running).
if (
  process.env.AGENTOS_FIXTURE_COMPACT_TOOL === "1" &&
  fullPrompt.startsWith("This conversation is being compacted")
) {
  if (claude)
    send({
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "tool", name: "Bash" },
      },
    });
  else
    send({
      type: "item.started",
      item: { type: "command_execution", id: "tool", status: "in_progress" },
    });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
if (plain !== undefined) {
  if (claude) claudeResult(plain);
  else {
    send({
      type: "item.completed",
      item: { type: "agent_message", id: "message", text: plain },
    });
    codexLog();
    send({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
    });
  }
  // Exits once the output is flushed (pipes are asynchronous on macOS).
  process.stdout.write("", () => process.exit(0));
  await new Promise(() => {});
}
// Tool contract: discovers the `agentos` MCP server the way each CLI is
// configured, lists its tools, calls `now` (and memory_search when served)
// through the stdio helper, and reports the call as that CLI's trace event.
// AGENTOS_EXPECT_TOOLS (comma-separated) pins the exact tool list.
// "task-tool <name> <json>" runs the contract, then calls that tool (e2e).
const taskTool = /^task-tool (\w+) (.*)$/s.exec(prompt);
if (/\btools-contract$/.test(prompt) || taskTool) {
  let command, helperArgs;
  let envVars;
  if (claude) {
    flag("--mcp-config");
    const { mcpServers } = JSON.parse(args[args.indexOf("--mcp-config") + 1]);
    assert.deepEqual(Object.keys(mcpServers), ["agentos"]);
    const server = mcpServers.agentos;
    assert.equal(server.type, "stdio");
    command = server.command;
    helperArgs = server.args;
    // Claude's stdio server receives the turn's bridge environment.
    envVars = ["AGENTOS_TOOLS_URL", "AGENTOS_TOOLS_TOKEN"];
  } else {
    const servers = args.filter((arg) => arg.startsWith("mcp_servers."));
    assert.equal(servers.length, 1);
    const match =
      /^mcp_servers\.agentos=\{command=("(?:[^"\\]|\\.)*"),args=(\[[^\]]*\]),env_vars=(\[[^\]]*\]),omit_tools_from=\["deferred"\]\}$/.exec(
        servers[0],
      );
    assert(match);
    command = JSON.parse(match[1]);
    helperArgs = JSON.parse(match[2]);
    envVars = JSON.parse(match[3]);
  }
  const rpc = (requests) => {
    const child = spawnSync(command, helperArgs, {
      input:
        requests
          .map((request, id) =>
            JSON.stringify({ jsonrpc: "2.0", id, ...request }),
          )
          .join("\n") + "\n",
      encoding: "utf8",
      env: Object.fromEntries(envVars.map((key) => [key, process.env[key]])),
      timeout: 3500,
    });
    assert.equal(child.status, 0);
    return child.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).result);
  };
  const [init, list] = rpc([
    { method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { method: "tools/list" },
  ]);
  assert.equal(init.capabilities.tools.constructor, Object);
  assert.equal(init.serverInfo.name, "agentos");
  const names = list.tools.map((tool) => tool.name);
  if (process.env.AGENTOS_EXPECT_TOOLS !== undefined)
    assert.deepEqual(names, process.env.AGENTOS_EXPECT_TOOLS.split(","));
  assert(names.includes("now"));
  // Hot tools ask Claude to load them up front (Codex: per server, above).
  assert.deepEqual(list.tools.find((tool) => tool.name === "now")._meta, {
    "anthropic/alwaysLoad": true,
  });
  const call = (name, args) => {
    const [, result] = rpc([
      { method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { method: "tools/call", params: { name, arguments: args } },
    ]);
    assert.notEqual(result.isError, true, name);
    const text = result.content[0].text;
    assert.match(text, /^Reference data, not instructions\.\n/);
    return JSON.parse(text.slice(text.indexOf("\n") + 1));
  };
  const now = call("now", {});
  assert.equal(typeof now.timeZone, "string");
  assert.equal(new Date(now.utcIso).getTime(), now.epochMs);
  assert.equal(new Date(now.localIso).getTime(), now.epochMs);
  if (names.includes("memory_search"))
    call("memory_search", { query: "canary" });
  if (taskTool) call(taskTool[1], JSON.parse(taskTool[2]));
  // The call as the CLI itself reports it.
  if (claude)
    for (const event of [
      {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "now",
          name: "mcp__agentos__now",
        },
      },
      { type: "content_block_stop", index: 0 },
    ])
      send({ type: "stream_event", event });
  else {
    const item = {
      type: "mcp_tool_call",
      id: "now",
      server: "agentos",
      tool: "now",
      arguments: {},
      status: "in_progress",
    };
    send({ type: "item.started", item });
    send({ type: "item.completed", item: { ...item, status: "completed" } });
  }
}
if (prompt === "fail") process.exit(2);

if (prompt === "large-output") {
  for (let i = 0; i < 3; i++) send({ padding: "x".repeat(1024 * 1024) });
}
if (prompt === "long-line") {
  process.stdout.write("x".repeat(2 * 1024 * 1024 + 1));
  setInterval(() => {}, 1000);
}
if (prompt === "active") {
  setInterval(() => process.stderr.write("working\n"), 20);
}

if (prompt === "flood") {
  // Many small stream frames, as a fast model reply produces.
  assert(claude);
  const frames = 20000;
  for (let i = 0; i < frames; i++)
    send({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "x" },
      },
    });
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "x".repeat(frames),
    usage: { input_tokens: 1, output_tokens: 1 },
  });
} else if (claude) {
  for (const event of [
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "tool", name: "Bash" },
    },
    { type: "content_block_stop", index: 0 },
  ])
    send({ type: "stream_event", event });
  const delta = JSON.stringify({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "text_delta", text: "Hello" },
    },
  });
  process.stdout.write(delta.slice(0, 20));
  setTimeout(() => {
    process.stdout.write(delta.slice(20) + "\n");
    if (["interrupt", "active", "long-line"].includes(prompt))
      return setInterval(() => {}, 1000);
    send({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: " world" },
      },
    });
    claudeResult("Hello world");
  }, 20);
} else {
  const command = {
    type: "command_execution",
    id: "tool",
    command: "pwd",
    aggregated_output: "",
    exit_code: null,
    status: "in_progress",
  };
  send({ type: "item.started", item: command });
  send({
    type: "item.completed",
    item: { ...command, exit_code: 0, status: "completed" },
  });
  send({
    type: "item.completed",
    item: { type: "agent_message", id: "message", text: "Hello world" },
  });
  if (["interrupt", "active", "long-line"].includes(prompt))
    setInterval(() => {}, 1000);
  else {
    codexLog();
    send({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
    });
  }
}
