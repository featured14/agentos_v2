import { useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import type {
  MemoryAgentSummary,
  RecallEntry,
  RecallItem,
} from "../../shared/memory";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import { Button } from "../ui/controls";
import { useMemoryView } from "./api";
import { dateTime, scoreLabel } from "./format";
import { Empty, Picker, Tag } from "./parts";

export function RecallItems({
  items,
  open,
}: {
  items: RecallItem[];
  open?: (id: string) => void;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-col gap-0.5 rounded-lg border bg-background/60 px-3 py-2"
        >
          <div className="flex items-baseline justify-between gap-3">
            {open && item.title ? (
              <Button
                variant="link"
                className="h-auto min-w-0 justify-start p-0 text-left font-semibold whitespace-normal text-foreground"
                onClick={() => open(item.id)}
              >
                {item.title}
              </Button>
            ) : (
              <strong className="min-w-0 text-sm [overflow-wrap:anywhere]">
                {item.title ?? "A memory that no longer exists"}
              </strong>
            )}
            <span
              className="shrink-0 text-xs font-semibold text-primary tabular-nums"
              aria-label={`Score ${scoreLabel(item)}`}
            >
              {scoreLabel(item)}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{item.reason}</p>
        </li>
      ))}
    </ul>
  );
}

export function RecallCard({
  entry,
  agentName,
  open,
  action,
}: {
  entry: RecallEntry;
  agentName?: string;
  open?: (id: string) => void;
  action?: ReactNode;
}) {
  const injected = entry.items.filter((item) => item.injected);
  const considered = entry.items.filter((item) => !item.injected);
  return (
    <article
      aria-label="Recall for one turn"
      className="flex flex-col gap-4 rounded-xl border bg-card p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {agentName && <Tag>{agentName}</Tag>}
          <Tag tone="solid">
            {entry.at ? dateTime(entry.at) : "Time unknown"}
          </Tag>
        </div>
        {action}
      </header>
      <div>
        <h3 className="text-sm">Recall query</h3>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {entry.query || "—"}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Tag tone="solid">{injected.length} injected</Tag>
        <Tag>{entry.tokens} tokens</Tag>
        <Tag>{entry.latency} ms</Tag>
        {entry.profile && <Tag>Profile included</Tag>}
        {entry.timedOut && <Tag tone="warn">Semantic search timed out</Tag>}
        {entry.skipped && <Tag tone="warn">Skipped: over the time budget</Tag>}
      </div>
      <section
        className="flex flex-col gap-2 border-t pt-4"
        aria-label="Injected"
      >
        <h3 className="text-sm">Injected</h3>
        {injected.length ? (
          <RecallItems items={injected} open={open} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Nothing met the evidence threshold for this turn.
          </p>
        )}
      </section>
      {considered.length > 0 && (
        <Collapsible className="flex flex-col gap-2 border-t pt-4">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              className="h-8 w-full justify-start px-0 font-semibold hover:bg-transparent [&>svg]:transition-transform [&[data-state=open]>svg]:rotate-90"
            >
              <ChevronRight /> Considered, not injected{" "}
              <Tag tone="solid">{considered.length}</Tag>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <RecallItems items={considered} open={open} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </article>
  );
}

const excerpt = (text: string) =>
  text.length > 60 ? text.slice(0, 59) + "…" : text;

export function RecallLog({
  agentId,
  agents,
  turn,
  setTurn,
  open,
  viewReply,
}: {
  /** One agent's log, or every agent's when undefined. */
  agentId?: string;
  agents: MemoryAgentSummary[];
  turn?: string;
  setTurn(turnId: string): void;
  open?: (id: string) => void;
  viewReply?: (agentId: string, turnId: string) => void;
}) {
  const view = useMemoryView({ kind: "recalls", ...(agentId && { agentId }) });
  const [who, setWho] = useState("all");
  const entries = (view.data ?? []).filter(
    (entry) => who === "all" || entry.agentId === who,
  );
  const name = (id: string) => agents.find((agent) => agent.id === id)?.name;
  const current = entries.find((entry) => entry.turnId === turn) ?? entries[0];
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg">Per-turn recall</h2>
        <p className="text-sm text-muted-foreground">
          {agentId
            ? `What ${name(agentId) ?? "this agent"} received before replying.`
            : "Compare what each agent received before replying."}
        </p>
      </div>
      {view.status === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          The recall log is unavailable.
        </p>
      ) : view.status === "loading" && !view.data ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading the recall log…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {!agentId && (
              <Picker
                label="Agent"
                value={who}
                onChange={setWho}
                options={[
                  { value: "all", label: "All agents" },
                  ...agents.map((agent) => ({
                    value: agent.id,
                    label: agent.name,
                  })),
                ]}
              />
            )}
            {current && (
              <Picker
                label="Choose a turn"
                className="max-w-[min(100%,520px)]"
                value={current.turnId}
                onChange={setTurn}
                options={entries.map((entry) => ({
                  value: entry.turnId,
                  label: `${entry.at ? dateTime(entry.at) : "—"} · ${agentId ? "" : `${name(entry.agentId) ?? "Agent"} · `}${excerpt(entry.query)}`,
                }))}
              />
            )}
          </div>
          {current ? (
            <RecallCard
              entry={current}
              agentName={agentId ? undefined : name(current.agentId)}
              open={open}
              action={
                viewReply && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => viewReply(current.agentId, current.turnId)}
                  >
                    View reply <ArrowRight />
                  </Button>
                )
              }
            />
          ) : (
            <Empty title="No recalls yet">
              Each chat turn that uses memory is logged here with what was
              injected, what was cut, the time it took and the tokens it used.
            </Empty>
          )}
        </>
      )}
    </div>
  );
}
