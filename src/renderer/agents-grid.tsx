import { Plus } from "lucide-react";
import { runtimes } from "../shared/runtimes";
import type { ChatAgent } from "../shared/shell";
import { useAvatarAsset } from "./avatar-asset";
import { Avatar, AvatarFallback, AvatarImage } from "./components/ui/avatar";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { Button } from "./ui/controls";
import { agentColour } from "./ui/feedback";

function AgentCard({
  agent,
  edit,
  chat,
}: {
  agent: ChatAgent;
  edit(): void;
  chat(): void;
}) {
  const avatar = useAvatarAsset(
    agent.staticAvatar ? agent.id : undefined,
    "static",
  );
  return (
    <Card
      role="region"
      aria-label={agent.name}
      className="min-w-0 items-center gap-3 p-4 text-center"
    >
      <Avatar className="size-20" aria-hidden="true">
        {avatar && <AvatarImage src={avatar} alt="" className="object-cover" />}
        <AvatarFallback
          className="text-2xl font-semibold"
          style={{ color: agentColour(agent.color) }}
        >
          {Array.from(agent.name)[0]?.toLocaleUpperCase()}
        </AvatarFallback>
      </Avatar>
      <h2
        className="w-full truncate text-base font-semibold"
        title={agent.name}
      >
        {agent.name}
      </h2>
      <Badge variant="success">Active</Badge>
      <div className="flex flex-wrap justify-center gap-1">
        <Badge variant="outline">
          {agent.runtime ? runtimes[agent.runtime].label : "No runtime"}
        </Badge>
        <Badge variant="outline">{agent.effort ?? "Default"} effort</Badge>
      </div>
      <div className="mt-auto flex flex-wrap justify-center gap-2 pt-2">
        <Button size="sm" variant="outline" onClick={edit}>
          Edit
        </Button>
        <Button size="sm" onClick={chat}>
          Chat
        </Button>
      </div>
    </Card>
  );
}

export function AgentsGrid({
  agents,
  add,
  edit,
  chat,
}: {
  agents: ChatAgent[];
  add?: () => void;
  edit(agent: ChatAgent): void;
  chat(agent: ChatAgent): void;
}) {
  return (
    <div className="@container p-4 sm:p-8">
      <div className="grid auto-rows-fr grid-cols-1 gap-4 @sm:grid-cols-2 @2xl:grid-cols-3 @3xl:grid-cols-4">
        {agents.map((agent) => (
          <AgentCard
            key={agent.id}
            agent={agent}
            edit={() => edit(agent)}
            chat={() => chat(agent)}
          />
        ))}
        {add && (
          <Card className="min-h-60 p-0">
            <Button
              variant="ghost"
              className="h-full w-full flex-1 flex-col gap-3 rounded-xl text-base"
              onClick={add}
            >
              <span
                className="grid size-20 place-items-center rounded-full border border-dashed text-muted-foreground"
                aria-hidden="true"
              >
                <Plus className="size-7" />
              </span>
              Add agent
            </Button>
          </Card>
        )}
      </div>
    </div>
  );
}
