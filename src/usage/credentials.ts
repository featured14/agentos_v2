import { realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { agentFolders } from "../core/seatbelt";
import { pollAccountId } from "./protocol";

export const pollerId = "usage-poller";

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
