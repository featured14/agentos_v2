// A minimal process-module child for tests/process-module.test.ts: it
// answers the hello, reports its pid, starts a grandchild in its group and
// calls back into its parent.
import { spawn } from "node:child_process";

const reply = (id, data) =>
  process.send({ version: 1, kind: "reply", id, data });
process.on("message", (frame) => {
  if (frame?.kind === "ping") {
    process.send({ version: 1, kind: "pong", id: frame.id });
    return;
  }
  if (!frame || frame.kind !== "request") return;
  const { type } = frame.data;
  if (type === "start") reply(frame.id, { type: "ready" });
  else if (type === "disconnect") process.disconnect();
  else if (type === "pid") reply(frame.id, { pid: process.pid });
  else if (type === "grandchild") {
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { stdio: "ignore" },
    );
    reply(frame.id, { pid: child.pid });
  } else if (type === "ask") {
    process.send({
      version: 1,
      kind: "request",
      id: "4f2b1d39-5c43-4c3e-9b38-c6e4e6a1a0a1",
      data: { type: "question" },
    });
    reply(frame.id, { asked: true });
  }
});
process.on("disconnect", () => process.exit(0));
