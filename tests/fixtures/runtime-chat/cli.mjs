import fs from "node:fs";
import assert from "node:assert/strict";
const args = process.argv.slice(2);
const claude = args.includes("--print");
const id = "39d97b84-2c22-4df5-b6d1-1b4e655fbf51";
const prompt = fs.readFileSync(0, "utf8");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const flags = (...values) =>
  values.forEach((value) => assert(args.includes(value)));
flags(
  "--model",
  "test-model",
  claude ? "high" : 'model_reasoning_effort="high"',
);
if (claude) {
  flags(
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    '{"sandbox":{"enabled":false}}',
  );
  if (prompt === "resume") assert.deepEqual(args.slice(-2), ["--resume", id]);
  send({ type: "system", subtype: "init", session_id: id });
} else {
  flags("exec", "--json", 'sandbox_mode="danger-full-access"');
  assert.equal(args.at(-1), "-");
  if (prompt === "resume") {
    assert.equal(args[1], "resume");
    assert.equal(args.at(-2), id);
  }
  send({ type: "thread.started", thread_id: id });
}
if (prompt === "fail") process.exit(2);

if (claude) {
  for (const event of [
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "tool", name: "Lookup" },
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
    if (prompt === "interrupt") return setInterval(() => {}, 1000);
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
  send({ type: "item.started", item: { type: "mcp_tool_call", id: "tool" } });
  send({ type: "item.completed", item: { type: "mcp_tool_call", id: "tool" } });
  send({
    type: "item.completed",
    item: { type: "agent_message", id: "message", text: "Hello world" },
  });
  if (prompt === "interrupt") setInterval(() => {}, 1000);
  else
    send({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
    });
}
