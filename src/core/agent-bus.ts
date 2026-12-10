import { z } from "zod";
import { hostRequest, type HostRequest } from "../agent/protocol";
import {
  agentEvent,
  agentReply,
  agentRequest,
  type AgentEvent,
  type AgentRequest,
} from "../shared/agent-protocol";
import { Bus } from "./bus";

type AgentReply = z.infer<typeof agentReply>;

/** The kernel's end of an agent host connection. */
export function agentBus(send: ConstructorParameters<typeof Bus>[0]) {
  return new Bus<AgentRequest, AgentReply, AgentEvent, HostRequest, unknown>(
    send,
    agentRequest,
    agentReply,
    agentEvent,
    hostRequest,
  );
}

/** The agent host's end: it serves kernel requests and calls kernel services. */
export function hostBus(send: ConstructorParameters<typeof Bus>[0]) {
  return new Bus<HostRequest, unknown, AgentEvent, AgentRequest, AgentReply>(
    send,
    hostRequest,
    z.unknown(),
    agentEvent,
    agentRequest,
  );
}
