import { MessageSquare, Plus } from "lucide-react";
import { runtimes } from "../shared/runtimes";
import type { ChatAgent } from "../shared/shell";
import { useAvatarAsset } from "./avatar-asset";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { cn } from "./lib/utils";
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
      className="relative min-w-0 items-center gap-4 p-4 text-center"
    >
      {/* Out of flow, so the avatar sits where it would without the badge. */}
      <Badge variant="success" className="absolute top-3 right-3">
        Active
      </Badge>
      <AgentAvatar name={agent.name} color={agent.color} src={avatar} />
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
      <div className="mt-auto grid w-full grid-cols-2 gap-2">
        <Button size="sm" variant="secondary" onClick={edit}>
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

// Four columns only from 55rem, so cards stay at least 13rem wide and the
// Active badge clears the avatar.
const columns = [
  "grid-cols-[minmax(0,16rem)]",
  "@md:grid-cols-[repeat(2,minmax(0,16rem))]",
  "@2xl:grid-cols-[repeat(3,minmax(0,16rem))]",
  "@min-[55rem]:grid-cols-[repeat(4,minmax(0,16rem))]",
];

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
  const items = agents.length + (add ? 1 : 0);
  return (
    <div className="@container p-6">
      {/* Columns never grow past 16rem and never outnumber the cards, so
          justify-center centres the occupied columns, not empty tracks. */}
      <div
        className={cn(
          "grid auto-rows-fr justify-center gap-4",
          columns.slice(0, Math.max(items, 1)),
        )}
      >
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
              className="h-full w-full flex-1 flex-col justify-start gap-4 rounded-xl p-4 text-muted-foreground hover:text-foreground"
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
