import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setPriority } from "node:os";
import type { Limits, Usage } from "../shared/status";

interface Member {
  pid: number;
  group: number;
  rssKiB: number;
  cpuSeconds: number;
}

export interface ResourceBackend {
  snapshot(): Promise<Member[]>;
  deprioritize(members: Member[]): void;
  signal(group: number, signal: NodeJS.Signals): void;
}

export function parseProcessTable(output: string): Member[] {
  return output.split("\n").flatMap((line) => {
    const [pid, group, rss, time, stat] = line.trim().split(/\s+/);
    if (!pid || !group || !rss || !time || !stat || stat.startsWith("Z"))
      return [];
    const fields = time.replace("-", ":").split(":").reverse().map(Number);
    const units = [1, 60, 3600, 86400];
    if (fields.length > units.length) return [];
    const cpuSeconds = fields.reduce(
      (sum, part, index) => sum + part * (units[index] ?? 0),
      0,
    );
    const member = {
      pid: Number(pid),
      group: Number(group),
      rssKiB: Number(rss),
      cpuSeconds,
    };
    return Object.values(member).every(Number.isFinite) ? [member] : [];
  });
}

const exec = promisify(execFile);
export const posixResources: ResourceBackend = {
  async snapshot() {
    const { stdout } = await exec(
      "/bin/ps",
      ["-axo", "pid=,pgid=,rss=,time=,stat="],
      {
        env: { LC_ALL: "C" },
        timeout: 1000,
        maxBuffer: 2 * 1024 * 1024,
      },
    );
    return parseProcessTable(stdout);
  },
  deprioritize(members) {
    for (const { pid } of members) {
      try {
        setPriority(pid, 15);
      } catch {
        /* process exited or permission denied */
      }
    }
  },
  signal(group, signal) {
    try {
      process.kill(-group, signal);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ESRCH"
      ))
        throw error;
    }
  },
};

export class Governor {
  private previous: { at: number; ticks: Map<number, number> } | undefined;
  private strikes = 0;
  private cpuPercent: number | null = null;

  // Linux ps reports integral CPU seconds, so subsecond samples alias.
  constructor(private cpuWindowMs = process.platform === "linux" ? 1000 : 0) {}

  sample(
    members: Member[],
    now: number,
    limits: Limits,
  ): { usage: Usage; reason?: string; throttle?: true } {
    const ticks = new Map(
      members.map(({ pid, cpuSeconds }) => [pid, cpuSeconds]),
    );
    const elapsed = this.previous ? (now - this.previous.at) / 1000 : 0;
    const rssMiB =
      members.reduce((sum, member) => sum + member.rssKiB, 0) / 1024;
    if (rssMiB > limits.rssMiB)
      return {
        usage: { rssMiB, cpuPercent: this.cpuPercent },
        reason: "Memory limit",
      };
    if (!this.previous) this.previous = { at: now, ticks };
    else if (elapsed > 0 && elapsed * 1000 >= this.cpuWindowMs) {
      let seconds = 0;
      for (const [pid, total] of ticks) {
        seconds += Math.max(0, total - (this.previous.ticks.get(pid) ?? 0));
      }
      this.previous = { at: now, ticks };
      this.cpuPercent = (100 * seconds) / elapsed;
      this.strikes =
        this.cpuPercent > limits.cpuPercent
          ? this.strikes + 1
          : Math.max(0, this.strikes - 1);
    }
    const usage = { rssMiB, cpuPercent: this.cpuPercent };
    if (this.strikes >= 3) return { usage, reason: "CPU limit" };
    return this.strikes ? { usage, throttle: true } : { usage };
  }
}
