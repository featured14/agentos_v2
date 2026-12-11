import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { claudeTitle } from "../runtimes/titles";
import type { SandboxPrepare } from "./chat-turn";

/**
 * Makes a chat title in the agent host: the kernel chose the Claude account
 * and handed over its launch target; the CLI runs here through the Seatbelt
 * launcher, in the agent's default workspace and in the host's process group
 * (so the host's group cleanup covers it), and its output is parsed here.
 * Undefined when no title could be made.
 */
export async function hostTitle({
  agentId,
  workspaceRoot,
  sandbox,
  target,
  message,
  signal,
}: {
  agentId: string;
  workspaceRoot: string;
  sandbox: SandboxPrepare;
  target: { accountId: string; bin: string; env: NodeJS.ProcessEnv };
  message: string;
  signal: AbortSignal;
}) {
  const home = join(workspaceRoot, agentId);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const cwd = await realpath(home);
  const prepared = await sandbox({
    agentId,
    accountId: target.accountId,
    cwd,
    bin: target.bin,
    env: target.env,
    folders: [],
    fullAccess: false,
  });
  signal.throwIfAborted();
  return claudeTitle(
    target.bin,
    { cwd, env: prepared.env, signal, group: "inherit" },
    message,
    (command) => prepared.launch(command, { agentId, revisionId: "", cwd }),
  );
}
