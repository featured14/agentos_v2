import { z } from "zod";
import { Bus } from "../core/bus";
import { childBus } from "../core/process-module";
import { SchedulerEngine } from "./engine";
import {
  deliverStatus,
  kernelRequest,
  schedulerEvent,
  schedulerRequest,
  type KernelRequest,
  type SchedulerEvent,
  type SchedulerRequest,
} from "./protocol";
import { scheduleReplies, type ScheduleStorageRequest } from "./storage";

/**
 * The scheduler process: a small Node-mode child supervised by the kernel
 * (src/scheduler/module.ts). It owns the clock and the timing rules; SQL
 * runs in the storage worker, reached through the kernel, and delivery
 * (reminder cards, wake-up turns) is the kernel's.
 */
const bus = childBus(
  (send) =>
    new Bus<KernelRequest, unknown, SchedulerEvent, SchedulerRequest, unknown>(
      send,
      kernelRequest,
      z.unknown(),
      schedulerEvent,
      schedulerRequest,
    ),
);

const engine = new SchedulerEngine({
  async storage<T extends ScheduleStorageRequest>(request: T) {
    const reply = await bus.call({ type: "storage", request }, 30_000);
    return scheduleReplies[request.type].parse(reply) as never;
  },
  async deliver(run) {
    return deliverStatus.parse(
      await bus.call({ type: "deliver", run }, 45_000),
    );
  },
  async live() {
    return z
      .strictObject({ runs: z.array(z.string().max(200)).max(100) })
      .parse(await bus.call({ type: "live" })).runs;
  },
  changed: ({ agentIds, chatIds, events }) =>
    bus.emit({
      type: "changed",
      agentIds: agentIds.slice(0, 100),
      chatIds: chatIds.slice(0, 100),
      events: events.slice(0, 500),
    }),
  now: () => Date.now(),
});

bus.onRequest = async (request) => {
  switch (request.type) {
    case "start":
      engine.start();
      return { type: "ready" };
    case "poke":
      void engine.poke(request.agentId);
      return { type: "ok" };
    case "tool":
      return engine.tool(request.caller, request.op);
    case "ui":
      return engine.ui(request.request);
  }
};
