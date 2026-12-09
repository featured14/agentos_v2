import type { Manifest, Module } from "../core/modules";
import type { Supervisor } from "../core/supervisor";

export const echoManifest = {
  id: "echo",
  version: "0.1.0",
  dependencies: ["core"],
  provides: ["demo.echo"],
  requires: ["agent.supervision"],
} satisfies Manifest;

export function loadEcho(
  supervisor: Supervisor,
  demo: string | undefined,
  wallMs: number | undefined,
): Module & {
  run(agentId: string, wallMs?: number): Promise<boolean>;
} {
  const settings = { concurrent: 1, queued: 4 };
  const alpha = supervisor.add("echo-alpha", settings);
  const beta = supervisor.add("echo-beta", settings);
  let timer: NodeJS.Timeout | undefined;
  return {
    async run(agentId, wallMs) {
      const agent = [alpha, beta].find(({ status }) => status.id === agentId);
      if (!agent || agent.status.state !== "running") return false;
      const reply = await agent.request({
        type: "run",
        count: 1,
        work: "idle",
        durationMs: 20_000,
        wallMs,
      });
      return reply.type === "accepted" && reply.count === 1;
    },
    start() {
      if (demo !== "cpu" && demo !== "idle") return;
      const deadline = performance.now() + 3000;
      timer = setInterval(() => {
        if (alpha.status.state === "running") {
          clearInterval(timer);
          void alpha
            .request({
              type: "run",
              count: 3,
              work: demo,
              wallMs,
              durationMs: demo === "cpu" ? 5500 : 3500,
            })
            .catch(() => {});
        } else if (performance.now() > deadline) clearInterval(timer);
      }, 100);
    },
    stop() {
      clearInterval(timer);
    },
    health() {
      return alpha.status.state === "running" && beta.status.state === "running"
        ? "healthy"
        : "degraded";
    },
  };
}
