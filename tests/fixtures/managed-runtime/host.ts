import { getPriority, setPriority } from "node:os";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Bus } from "../../../src/core/bus";
import { childBus } from "../../../src/core/process-module";
import {
  managedEvent,
  managedReply,
  managedRequest,
  type ManagedEvent,
  type ManagedReply,
  type ManagedRequest,
  type RetainedVersions,
  kernelRequest,
  kernelReply,
  type KernelRequest,
  type KernelReply,
} from "../../../src/runtimes/managed/protocol";
import { fixtureReleases } from "./releases";

if (getPriority() < 10) setPriority(10);
const bus = childBus(
  (send) =>
    new Bus<
      KernelRequest,
      KernelReply,
      ManagedEvent,
      ManagedRequest,
      ManagedReply
    >(send, kernelRequest, kernelReply, managedEvent, managedRequest),
);
let service: ReturnType<typeof fixtureReleases>;
let retained: RetainedVersions;
bus.onRequest = (request) => {
  if (request.type === "start") {
    retained = request.retained;
    service = fixtureReleases(
      request.data,
      () => readFile(join(request.data, "latest"), "utf8"),
      undefined,
      undefined,
      {
        retained: (id) => retained[id],
        startupKeep: (id) => request.published[id],
        canRetire: async (runtime, version) => {
          const reply = await bus.call({ type: "retire", runtime, version });
          return "retired" in reply && reply.retired;
        },
      },
    );
    service.onChanged(() => {
      const status = service.status();
      // This contract test exercises Claude; the production Codex package has bin/codex.
      status.codex.current = undefined;
      bus.emit({
        type: "status",
        status,
        initialized: { claude: service.initialized("claude"), codex: true },
      });
    });
    service.start();
    return managedReply.parse({ type: "ready" });
  }
  if (request.type === "retained") {
    retained = request.retained;
    service.retentionChanged();
  } else service.action(request.action);
  return { type: "ok" };
};
