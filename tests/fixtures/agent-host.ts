// The agent host with a node launcher instead of Seatbelt, for tests that run
// real agent processes. Built with esbuild by the test that uses it.
import { serveAgent } from "../../src/agent/serve";

serveAgent(() => async (turn) => ({
  env: { ...turn.env, AGENTOS_SANDBOX_ENV: "1" },
  launch: ({ bin, args }) => ({
    bin: process.execPath,
    args: ["--title=agentos-sandboxed", bin, ...args],
  }),
}));
