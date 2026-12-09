import type { Manifest } from "../core/modules";
import type { Supervisor } from "../core/supervisor";

export const echoManifest = {
  id: "echo",
  version: "0.1.0",
  dependencies: ["core"],
  provides: ["demo.echo"],
  requires: ["agent.supervision"],
  placement: "kernel",
  maxRestarts: 2,
} satisfies Manifest;

export function loadEcho(supervisor: Supervisor, demo: string | undefined) {
  const limits = {
    concurrent: 1,
    queued: 4,
    rssMiB: 140,
    cpuPercent: 60,
    wallMs: 6000,
    heapMiB: 64,
  };
  const alpha = supervisor.add("echo-alpha", limits, echoManifest.maxRestarts);
  const beta = supervisor.add("echo-beta", limits, echoManifest.maxRestarts);
  let timer: NodeJS.Timeout | undefined;
  return {
    start() {
      if (demo !== "cpu" && demo !== "memory" && demo !== "idle") return;
      const deadline = performance.now() + 3000;
      timer = setInterval(() => {
        if (alpha.status.state === "running") {
          clearInterval(timer);
          void alpha
            .request({
              type: "run",
              count: 3,
              work: demo,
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
