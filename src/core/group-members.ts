import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

interface Member {
  pid: number;
  parent: number;
}

export async function groupMembers(group: number): Promise<Member[]> {
  if (!Number.isSafeInteger(group) || group <= 1)
    throw new Error("Invalid process group");

  if (process.platform === "darwin") {
    const { stdout } = await promisify(execFile)(
      join(__dirname, "../../out/core/group-members"),
      [String(group)],
      { env: {}, timeout: 1000 },
    );
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [pid, parent] = line.split(" ").map(Number);
        if (pid === undefined || parent === undefined)
          throw new Error("Invalid process group listing");
        return { pid, parent };
      });
  }

  if (process.platform !== "linux")
    throw new Error("Process group listing is unavailable");

  const members: Member[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) <= 1) continue;
    try {
      const stat = await readFile(`/proc/${entry}/stat`, "utf8");
      // The command name can contain spaces and parentheses.
      const [state, parent, pgid] = stat
        .slice(stat.lastIndexOf(")") + 2)
        .split(" ");
      if (Number(pgid) === group && state !== "Z" && state !== "X")
        members.push({ pid: Number(entry), parent: Number(parent) });
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
    }
  }
  return members;
}
