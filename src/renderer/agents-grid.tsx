import { MessageSquare, Pencil, Plus } from "lucide-react";
import { runtimes } from "../shared/runtimes";
import type { ChatAgent } from "../shared/shell";
import { useAvatarAsset } from "./avatar-asset";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { Button } from "./ui/controls";
import { AgentAvatar } from "./ui/feedback";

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
      className="relative min-w-0 items-center gap-4 px-4 pt-10 pb-4 text-center"
    >
      <Badge variant="success" className="absolute top-3 right-3">
        Active
      </Badge>
      <AgentAvatar name={agent.name} color={agent.color} src={avatar} />
      <div className="flex w-full min-w-0 flex-col items-center gap-2">
        <h2
          className="w-full truncate text-base leading-tight font-semibold"
          title={agent.name}
        >
          {agent.name}
        </h2>
        <div className="flex flex-wrap justify-center gap-1.5">
          <Badge variant="secondary">
            {agent.runtime ? runtimes[agent.runtime].label : "No runtime"}
          </Badge>
          <Badge variant="outline">
            {agent.effort
              ? agent.effort[0]?.toUpperCase() + agent.effort.slice(1)
              : "Default"}{" "}
            effort
          </Badge>
        </div>
      </div>
      <div className="mt-auto grid w-full grid-cols-2 gap-2 pt-2">
        <Button size="sm" variant="secondary" onClick={edit}>
          <Pencil />
          Edit
        </Button>
        <Button size="sm" onClick={chat}>
          <MessageSquare />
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
    <div className="@container p-6">
      {/* Columns never grow past 16rem, so a sparse grid stays left-aligned. */}
      <div className="grid auto-rows-fr grid-cols-[minmax(0,16rem)] gap-4 @md:grid-cols-[repeat(2,minmax(0,16rem))] @2xl:grid-cols-[repeat(3,minmax(0,16rem))] @3xl:grid-cols-[repeat(4,minmax(0,16rem))]">
        {agents.map((agent) => (
          <AgentCard
            key={agent.id}
            agent={agent}
            edit={() => edit(agent)}
            chat={() => chat(agent)}
          />
        ))}
        {add && (
          <Card className="border-dashed bg-transparent p-0 shadow-none">
            <Button
              variant="ghost"
              className="h-full w-full flex-1 flex-col gap-4 rounded-xl py-8 text-muted-foreground hover:text-foreground"
              onClick={add}
            >
              <span
                className="grid size-20 place-items-center rounded-full border border-dashed bg-muted/40"
                aria-hidden="true"
              >
                <Plus className="size-6" />
              </span>
              <span className="text-sm font-medium">Add agent</span>
            </Button>
          </Card>
        )}
      </div>
    </div>
  );
}
