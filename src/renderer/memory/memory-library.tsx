import { useEffect, useMemo, useRef, useState } from "react";
import { List, Network } from "lucide-react";
import {
  memoryKinds,
  type MemoryAgentSummary,
  type MemoryKind,
  type MemoryRecord,
} from "../../shared/memory";
import { Label } from "../components/ui/label";
import { Button, Input, Switch, Textarea } from "../ui/controls";
import { cn } from "../lib/utils";
import { saveMemory } from "./api";
import {
  filterMemories,
  kindLabel,
  matchedFields,
  ownerLabel,
  scopeLabel,
  shortDate,
  type LibraryFilter,
} from "./format";
import { MemoryDetail } from "./memory-detail";
import { MemoryGraph } from "./memory-graph";
import { Dot, Empty, FilterBar, Picker, Tag } from "./parts";

const pageSize = 100;

function Row({
  memory,
  agents,
  selected,
  query,
  why,
  select,
}: {
  memory: MemoryRecord;
  agents: MemoryAgentSummary[];
  selected: boolean;
  query: string;
  why: boolean;
  select(): void;
}) {
  const owner =
    memory.owner.type === "agent"
      ? agents.find(
          (agent) => agent.id === (memory.owner as { agentId: string }).agentId,
        )
      : undefined;
  const fields = why ? matchedFields(memory, query) : [];
  return (
    <li>
      <Button
        variant="ghost"
        aria-current={selected || undefined}
        data-memory-id={memory.id}
        onClick={select}
        className={cn(
          "h-auto w-full flex-col items-stretch gap-1.5 rounded-none border-b px-4 py-3 text-left font-normal whitespace-normal",
          selected && "bg-accent shadow-[inset_3px_0_0_var(--primary)]",
        )}
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">
            {memory.title}
          </span>
          <time
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
            dateTime={memory.updated}
          >
            {shortDate(memory.updated)}
          </time>
        </span>
        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Tag>{kindLabel(memory.kind)}</Tag>
          <span className="flex items-center gap-1.5">
            <Dot
              color={
                owner?.color ??
                (memory.owner.type === "shared" ? "#9ad6a9" : undefined)
              }
            />
            {ownerLabel(memory, agents)}
          </span>
          {memory.status === "obsolete" && <Tag tone="warn">Obsolete</Tag>}
          {memory.status === "pending" && (
            <Tag tone="warn">Waiting for approval</Tag>
          )}
          {memory.pinned && <Tag tone="solid">Pinned</Tag>}
        </span>
        <span className="text-xs text-muted-foreground">
          {memory.status === "obsolete"
            ? "No longer recalled"
            : memory.status === "pending"
              ? "Not recalled until you approve it in the Inbox"
              : `Recalled ${memory.recalled.count} · ${memory.links.length} ${
                  memory.links.length === 1 ? "link" : "links"
                } · Confirmed ${shortDate(memory.confirmed)}`}
        </span>
        {why && (
          <span className="text-xs text-accent-strong">
            {fields.length
              ? `Matched in ${fields.join(", ")}`
              : "No text match"}
          </span>
        )}
      </Button>
    </li>
  );
}

/** The stores a new memory can go to: private stores and writable scopes. */
function targets(agents: MemoryAgentSummary[]) {
  const seen = new Set<string>();
  return agents.flatMap((agent) => [
    {
      value: `${agent.id}:private`,
      label: `${agent.name} · Private`,
      agentId: agent.id,
      scope: "private",
    },
    ...agent.grants.flatMap((grant) => {
      if (!grant.write || seen.has(grant.scope)) return [];
      seen.add(grant.scope);
      return [
        {
          value: `${agent.id}:${grant.scope}`,
          label: `Shared · ${scopeLabel(grant.scope)}`,
          agentId: agent.id,
          scope: grant.scope,
        },
      ];
    }),
  ]);
}

function NewMemory({
  agents,
  close,
  created,
}: {
  agents: MemoryAgentSummary[];
  close(): void;
  created(id: string): void;
}) {
  const options = targets(agents);
  const [target, setTarget] = useState(options[0]?.value ?? "");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const chosen = options.find((option) => option.value === target);
  const needsWhy = kind === "decision" && !why.trim();
  return (
    <form
      aria-label="New memory"
      className="flex flex-col gap-3 rounded-xl border bg-card p-5"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!chosen || busy || needsWhy) return;
        setBusy(true);
        setError(undefined);
        const outcome = await saveMemory(chosen.agentId, {
          title: title.trim(),
          content: content.trim(),
          why: why.trim() || undefined,
          kind,
          scope: chosen.scope,
        });
        setBusy(false);
        if (outcome.ok && outcome.id) created(outcome.id);
        else if (!outcome.ok) setError(outcome.message);
      }}
    >
      <h2 className="text-lg">New memory</h2>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label>Store</Label>
          <Picker
            label="Store"
            value={target}
            onChange={setTarget}
            options={options}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label>Kind</Label>
          <Picker
            label="Kind of memory"
            value={kind}
            onChange={(value) => setKind(value as MemoryKind)}
            options={memoryKinds.map((value) => ({
              value,
              label: kindLabel(value),
            }))}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="new-memory-title">Title</Label>
        <Input
          ref={first}
          id="new-memory-title"
          maxLength={240}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="new-memory-content">Content</Label>
        <Textarea
          id="new-memory-content"
          rows={4}
          maxLength={8000}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="new-memory-why">
          Why it matters{kind === "decision" ? " (required for decisions)" : ""}
        </Label>
        <Textarea
          id="new-memory-why"
          rows={2}
          maxLength={8000}
          value={why}
          onChange={(event) => setWhy(event.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={
            busy || !title.trim() || !content.trim() || needsWhy || !chosen
          }
        >
          {busy ? "Saving…" : "Save memory"}
        </Button>
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function MemoryLibrary({
  agents,
  memories,
  filter,
  setFilter,
  selected,
  setSelected,
  creating,
  setCreating,
  openSource,
  label,
}: {
  agents: MemoryAgentSummary[];
  memories: MemoryRecord[];
  filter: LibraryFilter;
  setFilter(next: LibraryFilter): void;
  selected?: string;
  setSelected(id: string | undefined): void;
  creating: boolean;
  setCreating(value: boolean): void;
  openSource?: (agentId: string, turnId: string) => void;
  /** The accessible name of the list, e.g. "Mira's memories". */
  label: string;
}) {
  const [view, setView] = useState<"list" | "graph">("list");
  const [why, setWhy] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const scopes = useMemo(
    () => [...new Set(memories.map((memory) => memory.scope))].sort(),
    [memories],
  );
  // The graph keeps every node of the filtered set and highlights search
  // matches; the list shows only the matches.
  const base = useMemo(
    () => filterMemories(memories, { ...filter, query: "" }),
    [memories, filter],
  );
  const shown = useMemo(() => filterMemories(base, filter), [base, filter]);
  useEffect(() => setLimit(pageSize), [filter]);
  const current = memories.find((memory) => memory.id === selected);
  const detail = creating ? (
    <NewMemory
      agents={agents}
      close={() => setCreating(false)}
      created={(id) => {
        setCreating(false);
        setFilter({ ...filter, status: "active" });
        setSelected(id);
      }}
    />
  ) : current ? (
    <MemoryDetail
      key={current.id}
      memory={current}
      memories={memories}
      agents={agents}
      close={() => setSelected(undefined)}
      open={setSelected}
      openSource={openSource}
    />
  ) : null;
  return (
    <div className="flex flex-col gap-4">
      <FilterBar filter={filter} setFilter={setFilter} scopes={scopes} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4 text-sm text-muted-foreground">
          <span role="status">
            {shown.length} {shown.length === 1 ? "memory" : "memories"}
          </span>
          {view === "list" && (
            <Label className="font-normal">
              <Switch checked={why} onCheckedChange={setWhy} />
              Why it matched
            </Label>
          )}
        </div>
        <div role="group" aria-label="Memory view" className="flex gap-1">
          <Button
            size="sm"
            variant={view === "list" ? "secondary" : "ghost"}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            <List /> List
          </Button>
          <Button
            size="sm"
            variant={view === "graph" ? "secondary" : "ghost"}
            aria-pressed={view === "graph"}
            onClick={() => setView("graph")}
          >
            <Network /> Graph
          </Button>
        </div>
      </div>
      {view === "graph" ? (
        <div className="flex flex-col gap-4">
          <MemoryGraph
            memories={base}
            matches={filter.query.trim() ? shown : undefined}
            agents={agents}
            selected={selected}
            select={(id) => {
              setCreating(false);
              setSelected(id);
            }}
            fallback={() => setView("list")}
          />
          {detail}
        </div>
      ) : (
        <div
          className={cn(
            "grid items-start gap-4",
            detail &&
              "min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)]",
          )}
        >
          {shown.length ? (
            <div className="overflow-hidden rounded-xl border bg-card">
              <ul aria-label={label}>
                {shown.slice(0, limit).map((memory) => (
                  <Row
                    key={memory.id}
                    memory={memory}
                    agents={agents}
                    selected={memory.id === selected}
                    query={filter.query}
                    why={why}
                    select={() => {
                      setCreating(false);
                      setSelected(memory.id);
                    }}
                  />
                ))}
              </ul>
              {shown.length > limit && (
                <div className="p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setLimit(limit + pageSize)}
                  >
                    Show {Math.min(pageSize, shown.length - limit)} more
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <Empty
              title={
                memories.length ? "No matching memories" : "No memories yet"
              }
            >
              {memories.length
                ? "Change the search or filters to see more."
                : "Memories your agents save, and the ones you add here, appear in this list."}
            </Empty>
          )}
          {detail && (
            <div className="min-[1100px]:sticky min-[1100px]:top-4">
              {detail}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
