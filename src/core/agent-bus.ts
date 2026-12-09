import { agentEvent, agentReply, agentRequest } from "../shared/agent-protocol";
import { Bus } from "./bus";

export function agentBus(send: ConstructorParameters<typeof Bus>[0]) {
  return new Bus(send, agentRequest, agentReply, agentEvent);
}
