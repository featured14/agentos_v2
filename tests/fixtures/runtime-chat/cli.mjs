import fs from "node:fs";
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
const prompt = fs.readFileSync(0, "utf8");
// Runs without ever producing output, e.g. to crash its host meanwhile.
if (prompt === "hang") await new Promise(() => setInterval(() => {}, 1000));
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
  assert.equal(prompt, process.env.AGENTOS_EXPECT_PROMPT);
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const flag = (name, value) => {
  const index = args.indexOf(name);
  assert.notEqual(index, -1, name);
  if (value !== undefined) assert.equal(args[index + 1], value, name);
};
flag("--model", "test-model");
if (claude) {
  flag("--effort", "high");
  flag("--output-format", "stream-json");
  flag("--include-partial-messages");
  flag("--tools", "default");
  flag("--permission-mode", "bypassPermissions");
  flag("--permission-prompts", "none");
  flag("--setting-sources", "");
  flag("--strict-mcp-config");
  flag("--settings", '{"sandbox":{"enabled":false},"autoMemoryEnabled":false}');
  if (prompt === "resume") assert.deepEqual(args.slice(-2), ["--resume", id]);
  send({ type: "system", subtype: "init", session_id: id });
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
    'model_reasoning_effort="high"',
  ])
    assert(config.includes(setting), setting);
  assert.equal(args.at(-1), "-");
  if (prompt === "resume") {
    assert.equal(args[1], "resume");
    assert.equal(args.at(-2), id);
  }
  send({ type: "thread.started", thread_id: id });
}
if (prompt === "memory-contract") {
  let command, script;
  let envVars;
  if (claude) {
    flag("--mcp-config");
    const { agentos_memory: server } = JSON.parse(
      args[args.indexOf("--mcp-config") + 1],
    ).mcpServers;
    assert.equal(server.type, "stdio");
    command = server.command;
    [script] = server.args;
    // Claude's stdio server receives the turn's bridge environment.
    envVars = ["AGENTOS_MEMORY_URL", "AGENTOS_MEMORY_TOKEN"];
  } else {
    const mcp = args.find((arg) =>
      arg.startsWith("mcp_servers.agentos_memory="),
    );
    const match =
      /command=("(?:[^"\\]|\\.)*"),args=\[("(?:[^"\\]|\\.)*")\],env_vars=(\[[^\]]*\])\}$/.exec(
        mcp,
      );
    assert(match);
    command = JSON.parse(match[1]);
    script = JSON.parse(match[2]);
    envVars = JSON.parse(match[3]);
  }
  const input =
    [
      { method: "initialize", params: { protocolVersion: "2024-11-05" } },
      { method: "tools/list" },
      {
        method: "tools/call",
        params: { name: "memory_search", arguments: { query: "canary" } },
      },
    ]
      .map((request, id) => JSON.stringify({ jsonrpc: "2.0", id, ...request }))
      .join("\n") + "\n";
  const child = spawnSync(command, [script], {
    input,
    encoding: "utf8",
    env: Object.fromEntries(envVars.map((key) => [key, process.env[key]])),
    timeout: 3500,
  });
  assert.equal(child.status, 0);
  const responses = child.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).result);
  assert.equal(responses[0].capabilities.tools.constructor, Object);
  assert.deepEqual(
    responses[1].tools.map((tool) => tool.name),
    [
      "memory_search",
      "memory_get",
      "memory_save",
      "memory_update",
      "memory_forget",
      "memory_proposals",
      "history_search",
      "history_get",
    ],
  );
  assert.match(responses[2].content[0].text, /canary/);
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
    send({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Hello world",
      usage: { input_tokens: 8, cache_read_input_tokens: 2, output_tokens: 4 },
    });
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
  else
    send({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
    });
}
