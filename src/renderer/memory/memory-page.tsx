import { useEffect, useState } from "react";
import { Brain, Plus } from "lucide-react";
import type { MemoryAgentSummary } from "../../shared/memory";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../components/ui/tabs";
import { Button } from "../ui/controls";
import { ActivityStrip } from "./activity-strip";
import { useMemoryView } from "./api";
import { defaultFilter, type LibraryFilter } from "./format";
import { MemoryHealth } from "./memory-health";
import { MemoryLibrary } from "./memory-library";
import { AgentChips, Empty } from "./parts";
import { RecallLog } from "./recall-log";
import { ShareReviewCard } from "./share-review";

export type MemoryTab = "memories" | "inbox" | "recalls" | "health";

/** Memories agents asked to share, waiting for the user's decision. */
function ShareRequests() {
  const reviews = useMemoryView({ kind: "reviews", pendingOnly: true });
  if (reviews.status === "error")
    return (
      <p role="alert" className="text-sm text-destructive">
        Share requests are unavailable right now.
      </p>
    );
  if (!reviews.data?.length) return null;
  return (
    <section
      aria-label="Waiting for your approval"
      className="flex flex-col gap-3"
    >
      <h2 className="text-base font-semibold">Waiting for your approval</h2>
      <p className="text-sm text-muted-foreground">
        Your agents asked to share these memories with every agent. Nobody else
        sees them until you approve.
      </p>
      <ul className="flex max-w-[720px] flex-col gap-3">
        {reviews.data.map((review) => (
          <li key={review.id}>
            <ShareReviewCard review={review} decided={reviews.reload} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Proposals waiting for review across agents. M1 always has none. */
function Inbox({ agents }: { agents: MemoryAgentSummary[] }) {
  const [count, setCount] = useState<number>();
  useEffect(() => {
    let live = true;
    void Promise.all(
      agents.map((agent) =>
        window.shell
          .memory({
            kind: "tool",
            agentId: agent.id,
            name: "memory_proposals",
            args: { action: "list" },
          })
          .then((value) =>
            value &&
            typeof value === "object" &&
            "proposals" in value &&
            Array.isArray(value.proposals)
              ? value.proposals.length
              : 0,
          )
          .catch(() => 0),
      ),
    ).then(
      (counts) =>
        live && setCount(counts.reduce((sum, value) => sum + value, 0)),
    );
    return () => {
      live = false;
    };
  }, [agents]);
  if (count === undefined)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the inbox…
      </p>
    );
  return (
    <Empty title="Inbox clear">
      {count
        ? `${count} proposals are waiting. Reviewing them arrives with distillation.`
        : "Memories your agents infer from conversations will wait here for your review. Distillation arrives in a later milestone."}
    </Empty>
  );
}

export function MemoryPage({
  tab,
  setTab,
  turn,
  setTurn,
  openAgentReply,
}: {
  tab: MemoryTab;
  setTab(tab: MemoryTab): void;
  turn?: string;
  setTurn(turnId: string): void;
  openAgentReply(agentId: string, turnId: string): void;
}) {
  const library = useMemoryView({ kind: "library" });
  const [filter, setFilter] = useState<LibraryFilter>(defaultFilter);
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const agents = library.data?.agents ?? [];
  const pending =
    library.data?.memories.filter((memory) => memory.status === "pending")
      .length ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-5 px-8 py-6 max-[900px]:px-4">
        <ActivityStrip agents={agents} />
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-primary uppercase">
              <Brain aria-hidden="true" className="size-3.5!" /> Across agents
            </p>
            <h1 className="text-3xl">Memory</h1>
            <p className="text-sm text-muted-foreground">
              Find what your agents kept, and see how it all fits together.
            </p>
          </div>
          <Button
            disabled={!agents.length}
            onClick={() => {
              setTab("memories");
              setSelected(undefined);
              setCreating(true);
            }}
          >
            <Plus /> New memory
          </Button>
        </header>
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as MemoryTab)}
          className="gap-5"
        >
          <TabsList aria-label="Memory views">
            <TabsTrigger value="memories">Memories</TabsTrigger>
            <TabsTrigger value="inbox">
              Inbox{pending ? ` (${pending})` : ""}
            </TabsTrigger>
            <TabsTrigger value="recalls">Recall log</TabsTrigger>
            <TabsTrigger value="health">Health</TabsTrigger>
          </TabsList>
          <TabsContent value="memories" className="flex flex-col gap-4">
            {library.status === "error" ? (
              <p role="alert" className="text-sm text-destructive">
                Memory is unavailable. Check the startup checklist, then reopen
                this page.
              </p>
            ) : !library.data ? (
              <p role="status" className="text-sm text-muted-foreground">
                Loading memories…
              </p>
            ) : (
              <>
                <AgentChips
                  agents={agents}
                  value={filter.who}
                  onChange={(who) => setFilter({ ...filter, who })}
                />
                <MemoryLibrary
                  agents={agents}
                  memories={library.data.memories}
                  filter={filter}
                  setFilter={setFilter}
                  selected={selected}
                  setSelected={setSelected}
                  creating={creating}
                  setCreating={setCreating}
                  openSource={openAgentReply}
                  label="Memories across agents"
                />
              </>
            )}
          </TabsContent>
          <TabsContent value="inbox" className="flex flex-col gap-6">
            <ShareRequests />
            <Inbox agents={agents} />
          </TabsContent>
          <TabsContent value="recalls">
            <RecallLog
              agents={agents}
              turn={turn}
              setTurn={setTurn}
              open={(id) => {
                setSelected(id);
                setCreating(false);
                setFilter({ ...defaultFilter, status: "any" });
                setTab("memories");
              }}
              viewReply={openAgentReply}
            />
          </TabsContent>
          <TabsContent value="health">
            <MemoryHealth />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
