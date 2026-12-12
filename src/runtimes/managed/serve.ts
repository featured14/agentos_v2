import { getPriority, setPriority } from "node:os";
import { isAbsolute } from "node:path";
import { Bus } from "../../core/bus";
import { childBus } from "../../core/process-module";
import { managedRuntimes } from "./updates";
import { updaterFetch } from "./network";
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
} from "./protocol";

export function serveManagedRuntimes(create = managedRuntimes) {
  // Transport uses Electron; download consumption and all heavy work stay here.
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
  let service: ReturnType<typeof managedRuntimes> | undefined;
  let retained: RetainedVersions = { claude: [], codex: [] };
  bus.onRequest = (request) => {
    switch (request.type) {
      case "start": {
        if (service || !isAbsolute(request.data))
          throw new Error("Invalid runtime start.");
        retained = request.retained;
        const fetch = updaterFetch(async (request) => {
          const reply = await bus.call(request, 35_000);
          if ("retired" in reply)
            throw new Error("Invalid runtime network reply.");
          return reply;
        });
        service = create(request.data, fetch, {
          retained: (id) => retained[id],
          startupKeep: (id) => request.published[id],
          canRetire: async (runtime, version) => {
            const reply = await bus.call({ type: "retire", runtime, version });
            return "retired" in reply && reply.retired;
          },
        });
        const publish = () =>
          bus.emit({
            type: "status",
            status: service!.status(),
            initialized: {
              claude: service!.initialized("claude"),
              codex: service!.initialized("codex"),
            },
          });
        service.onChanged(publish);
        service.start();
        return managedReply.parse({ type: "ready" });
      }
      case "action":
        if (!service) throw new Error("Runtime service not started.");
        service.action(request.action);
        return { type: "ok" };
      case "retained":
        retained = request.retained;
        service?.retentionChanged();
        return { type: "ok" };
    }
  };
}
