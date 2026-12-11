import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ContextUsage } from "../shared/chat";

const count = z.number().int().nonnegative();
const tokenCount = z.object({
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("token_count"),
    info: z.object({
      last_token_usage: z.object({
        input_tokens: count,
        output_tokens: count,
        total_tokens: count.optional(),
      }),
      model_context_window: z.number().int().positive(),
    }),
  }),
});
/** How much of a session log is read: its newest part only. */
const tailBytes = 2 * 1024 * 1024;
/** Day folders searched, newest first, for a resumed session's log. */
const maxDays = 400;
/** Entries read from one folder of the log tree. */
const maxEntries = 2000;

/** Up to `maxEntries` entries of `dir` (the folder is the runtime's). */
async function entries(dir: string) {
  const found: { name: string; directory: boolean; file: boolean }[] = [];
  try {
    for await (const entry of await opendir(dir)) {
      found.push({
        name: entry.name,
        directory: entry.isDirectory(),
        file: entry.isFile(),
      });
      if (found.length >= maxEntries) break;
    }
  } catch {
    // Missing or unreadable: nothing here.
  }
  return found;
}

const newestFirst = async (dir: string, pattern: RegExp) =>
  (await entries(dir))
    .filter((entry) => entry.directory && pattern.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();

/** The session log of Codex thread `threadId` under `home`
 *  (sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl). */
async function sessionLog(home: string, threadId: string) {
  const root = join(home, "sessions");
  // A real folder, never a link out of the runtime's state (the folders
  // below are listed without following links).
  if (!(await lstat(root)).isDirectory()) return;
  let days = 0;
  for (const year of await newestFirst(root, /^\d{4}$/))
    for (const month of await newestFirst(join(root, year), /^\d{2}$/))
      for (const day of await newestFirst(join(root, year, month), /^\d{2}$/)) {
        if (++days > maxDays) return;
        const dir = join(root, year, month, day);
        const found = (await entries(dir)).find(
          (entry) =>
            entry.file &&
            entry.name.startsWith("rollout-") &&
            entry.name.endsWith(`-${threadId}.jsonl`),
        );
        if (found) return join(dir, found.name);
      }
}

/**
 * The context of a Codex thread after its newest model call, from the
 * token counts Codex writes to its own session log (`codex exec --json`
 * reports only usage summed over calls). Undefined when the log or its
 * counts are missing.
 */
export async function codexContext(
  home: string,
  threadId: string,
): Promise<ContextUsage | undefined> {
  try {
    const path = await sessionLog(home, threadId);
    if (!path) return;
    // Never through a link the runtime may have put there.
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let text: string;
    try {
      const stats = await file.stat();
      if (!stats.isFile()) return;
      const { size } = stats;
      const start = Math.max(0, size - tailBytes);
      const buffer = Buffer.alloc(size - start);
      await file.read(buffer, 0, buffer.length, start);
      text = buffer.toString("utf8");
    } finally {
      await file.close();
    }
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]!.includes('"token_count"')) continue;
      let value: unknown;
      try {
        value = JSON.parse(lines[i]!);
      } catch {
        continue;
      }
      const parsed = tokenCount.safeParse(value);
      if (!parsed.success) continue;
      const { last_token_usage: last, model_context_window: window } =
        parsed.data.payload.info;
      return {
        tokens: last.total_tokens ?? last.input_tokens + last.output_tokens,
        window,
      };
    }
  } catch {
    // The indicator and automatic compaction wait for the next turn.
  }
}
