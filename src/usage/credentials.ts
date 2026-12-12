import { constants } from "node:fs";
import { open, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { agentFolders, writeCredentialAtomically } from "../core/seatbelt";
import { pollAccountId } from "./protocol";

export const pollerId = "usage-poller";

const authFile = z.object({
  auth_mode: z.literal("chatgpt").optional(),
  OPENAI_API_KEY: z.null().optional(),
  last_refresh: z.iso.datetime({ offset: true }),
  tokens: z.object({
    access_token: z.string().min(1),
    id_token: z.string().min(1),
    refresh_token: z.string().min(1),
    account_id: z.string().min(1).nullish(),
  }),
});

function parseAuth(contents: Buffer) {
  try {
    const result = authFile.safeParse(JSON.parse(contents.toString("utf8")));
    if (result.success) return result.data;
  } catch {
    // The CLI may have stopped partway through writing JSON.
  }
}

async function readAuth(path: string) {
  // The sandbox can replace the copy with a link, FIFO or oversized file.
  const maxBytes = 64 * 1024;
  try {
    if ((await realpath(dirname(path))) !== dirname(path)) return;
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) return;
      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead <= maxBytes) return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      !["ENOENT", "ELOOP", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
  }
}

export async function savePollRefresh({
  source,
  copy,
  seed,
}: {
  source: string;
  copy: string;
  seed: Buffer;
}) {
  const contents = await readAuth(copy);
  if (!contents || contents.equals(seed)) return;
  const refreshed = parseAuth(contents);
  if (!refreshed) return;
  const seeded = parseAuth(seed);
  const current = await readAuth(source);
  const stored = current && parseAuth(current);
  if (
    !seeded ||
    !stored ||
    refreshed.tokens.account_id !== seeded.tokens.account_id ||
    refreshed.tokens.account_id !== stored.tokens.account_id ||
    Date.parse(refreshed.last_refresh) <=
      Math.max(Date.parse(seeded.last_refresh), Date.parse(stored.last_refresh))
  )
    return;
  await writeCredentialAtomically(source, contents);
}

export async function clearPollCredentials(
  dataPath: string,
  accountId?: string,
) {
  const data = await realpath(dataPath);
  const { state } = agentFolders(data, pollerId);
  const parent = accountId === undefined ? dirname(state) : state;
  try {
    if ((await realpath(parent)) !== parent)
      throw new Error("Usage state directory changed.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await rm(
    accountId === undefined
      ? state
      : join(state, pollAccountId.parse(accountId)),
    { recursive: true, force: true },
  );
}
