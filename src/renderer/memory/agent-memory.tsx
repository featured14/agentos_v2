import { useEffect, useState } from "react";
import { Brain, Plus } from "lucide-react";
import type { ChatAgent } from "../../shared/shell";
import { Label } from "../components/ui/label";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../components/ui/tabs";
import { Button, Textarea } from "../ui/controls";
import { ActivityStrip } from "./activity-strip";
import { saveProfile, useMemoryView } from "./api";
import { defaultFilter, scopeLabel, type LibraryFilter } from "./format";
import { MemoryLibrary } from "./memory-library";
import { Tag } from "./parts";
import { RecallLog } from "./recall-log";

export type AgentMemoryTab = "memories" | "profile" | "recalls";

function Profile({
  agentId,
  name,
  value,
  reload,
}: {
  agentId: string;
  name: string;
  value: string;
  reload(): void;
}) {
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  return (
    <article
      aria-label={`${name}’s profile`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-5"
    >
      <div>
        <h2 className="text-lg">{name}’s profile block</h2>
        <p className="text-sm text-muted-foreground">
          Context included at the start of a session, or after it changes. Keep
          it under about 500 tokens.
        </p>
      </div>
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            const result = await saveProfile(agentId, draft.trim());
            setBusy(false);
            setMessage({
              ok: result.ok,
              text: result.ok ? "Profile saved." : result.message,
            });
            if (result.ok) {
              setEditing(false);
              reload();
            }
          }}
        >
          <Label htmlFor="memory-profile">Profile</Label>
          <Textarea
            id="memory-profile"
            rows={8}
            maxLength={2000}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save profile"}
            </Button>
            <Button variant="outline" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p className="font-read text-sm whitespace-pre-wrap">
            {value || (
              <span className="text-muted-foreground">No profile yet.</span>
            )}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => setEditing(true)}
          >
            Edit profile
          </Button>
        </>
      )}
      {message && (
        <p
          role={message.ok ? "status" : "alert"}
          className={
            message.ok ? "text-sm text-success" : "text-sm text-destructive"
          }
        >
          {message.text}
        </p>
      )}
    </article>
  );
}

/** The agent's own memory: its private store, the shared scopes it was
 *  granted (read-only unless it may write), its profile and its recall log. */
export function AgentMemory({
  agent,
  tab,
  setTab,
  turn,
  setTurn,
  viewReply,
}: {
  agent: ChatAgent;
  tab: AgentMemoryTab;
  setTab(tab: AgentMemoryTab): void;
  turn?: string;
  setTurn(turnId: string): void;
  viewReply(turnId: string): void;
}) {
  const library = useMemoryView({ kind: "library", agentId: agent.id });
  const [filter, setFilter] = useState<LibraryFilter>(defaultFilter);
  const [selected, setSelected] = useState<string>();
  const [creating, setCreating] = useState(false);
  const data = library.data;
  const grants = data?.agents[0]?.grants ?? [];
  return (
    <div className="flex flex-col gap-5 px-6 py-5 max-[900px]:px-4">
      <ActivityStrip
        agents={data?.agents ?? [{ id: agent.id, name: agent.name }]}
        agentId={agent.id}
      />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-primary uppercase">
            <Brain aria-hidden="true" className="size-3.5!" /> Agent library
          </p>
          <h2 className="text-2xl">{agent.name}’s memory</h2>
          <p className="text-sm text-muted-foreground">
            What {agent.name} keeps and brings into a conversation.
          </p>
        </div>
        <Button
          disabled={!data}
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
        onValueChange={(value) => setTab(value as AgentMemoryTab)}
        className="gap-5"
      >
        <TabsList aria-label={`${agent.name}’s memory views`}>
          <TabsTrigger value="memories">Memories</TabsTrigger>
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="recalls">Recall log</TabsTrigger>
        </TabsList>
        <TabsContent value="memories" className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-1.5">
            <Tag tone="solid">{agent.name} · private store</Tag>
            {grants.map((grant) => (
              <Tag key={grant.scope}>
                {scopeLabel(grant.scope)} ·{" "}
                {grant.write ? "read and write" : "read"}
              </Tag>
            ))}
          </div>
          {library.status === "error" ? (
            <p role="alert" className="text-sm text-destructive">
              {agent.name}’s memory is unavailable.
            </p>
          ) : !data ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading memories…
            </p>
          ) : (
            <MemoryLibrary
              agents={data.agents}
              memories={data.memories}
              filter={filter}
              setFilter={setFilter}
              selected={selected}
              setSelected={setSelected}
              creating={creating}
              setCreating={setCreating}
              openSource={(_agentId, turnId) => viewReply(turnId)}
              label={`${agent.name}’s memories`}
            />
          )}
        </TabsContent>
        <TabsContent value="profile">
          {data && (
            <Profile
              agentId={agent.id}
              name={agent.name}
              value={data.profile ?? ""}
              reload={library.reload}
            />
          )}
        </TabsContent>
        <TabsContent value="recalls">
          <RecallLog
            agentId={agent.id}
            agents={
              data?.agents ?? [{ id: agent.id, name: agent.name, grants: [] }]
            }
            turn={turn}
            setTurn={setTurn}
            open={(id) => {
              setSelected(id);
              setCreating(false);
              setFilter({ ...defaultFilter, status: "any" });
              setTab("memories");
            }}
            viewReply={(_agentId, turnId) => viewReply(turnId)}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
