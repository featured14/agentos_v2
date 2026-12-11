import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronRight, Lock, X } from "lucide-react";
import type {
  MemoryAgentSummary,
  MemoryRecord,
  MemoryRevision,
  ShareReview,
} from "../../shared/memory";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../components/ui/collapsible";
import { Label } from "../components/ui/label";
import { Button, IconButton, Input, Textarea } from "../ui/controls";
import {
  moveMemory,
  retireMemory,
  updateMemory,
  useMemoryView,
  type WriteOutcome,
} from "./api";
import {
  outcome,
  ShareDecisionButtons,
  useShareDecision,
} from "./share-review";
import {
  dateTime,
  kindLabel,
  moveTargets,
  ownerLabel,
  provenanceLabel,
  scopeLabel,
  shortDate,
} from "./format";
import { Dot, Picker, Tag } from "./parts";

const section = "flex flex-col gap-2 border-t pt-4";
const collapsibleTrigger =
  "h-8 w-full justify-start px-0 font-semibold hover:bg-transparent [&>svg]:transition-transform [&[data-state=open]>svg]:rotate-90";

function Revisions({ memory }: { memory: MemoryRecord }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<MemoryRevision[] | "error">();
  useEffect(() => {
    if (!open) return;
    let live = true;
    window.shell
      .memoryView({ kind: "revisions", agentId: memory.via, id: memory.id })
      .then(
        (value) => live && setRows(value),
        () => live && setRows("error"),
      );
    return () => {
      live = false;
    };
  }, [open, memory.via, memory.id, memory.rev]);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={section}>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" className={collapsibleTrigger}>
          <ChevronRight /> Revisions <Tag tone="solid">v{memory.rev}</Tag>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {rows === "error" ? (
          <p className="text-sm text-destructive">Revisions are unavailable.</p>
        ) : !rows ? (
          <p className="text-sm text-muted-foreground">Loading revisions…</p>
        ) : (
          <ol className="flex flex-col gap-1.5" aria-label="Revisions">
            {rows.map((row) => (
              <li key={row.rev} className="text-sm">
                <span className="font-medium">v{row.rev}</span>{" "}
                <span className="text-muted-foreground">
                  · {row.at ? dateTime(row.at) : "—"} ·{" "}
                  {row.author === "user" ? "You" : row.author} · {row.note}
                </span>
              </li>
            ))}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function EditForm({
  memory,
  done,
}: {
  memory: MemoryRecord;
  done(outcome?: WriteOutcome): void;
}) {
  // The revision being edited: changes are diffed against it and written
  // with its number, so a newer revision that arrives meanwhile is refused
  // as stale instead of being overwritten.
  const [base] = useState(memory);
  const [title, setTitle] = useState(base.title);
  const [content, setContent] = useState(base.content);
  const [why, setWhy] = useState(base.why ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const changed =
    title.trim() !== base.title ||
    content.trim() !== base.content ||
    why.trim() !== (base.why ?? "");
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="Edit memory"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!changed || busy) return;
        setBusy(true);
        setError(undefined);
        const outcome = await updateMemory(
          base,
          {
            ...(title.trim() !== base.title && { title: title.trim() }),
            ...(content.trim() !== base.content && {
              content: content.trim(),
            }),
            ...(why.trim() !== (base.why ?? "") &&
              why.trim() && { why: why.trim() }),
          },
          note.trim() || "Edited in Memory",
        );
        setBusy(false);
        if (outcome.ok) done(outcome);
        else setError(outcome.message);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-title">Title</Label>
        <Input
          ref={first}
          id="memory-title"
          maxLength={240}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-content">Content</Label>
        <Textarea
          id="memory-content"
          rows={5}
          maxLength={8000}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-why">Why it matters</Label>
        <Textarea
          id="memory-why"
          rows={2}
          maxLength={8000}
          value={why}
          onChange={(event) => setWhy(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="memory-note">Change note</Label>
        <Input
          id="memory-note"
          maxLength={240}
          placeholder="Edited in Memory"
          value={note}
          onChange={(event) => setNote(event.target.value)}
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
          disabled={!changed || busy || !title.trim() || !content.trim()}
        >
          {busy ? "Saving…" : "Save changes"}
        </Button>
        <Button variant="outline" onClick={() => done()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function MoveForm({
  memory,
  agents,
  moved,
  cancel,
}: {
  memory: MemoryRecord;
  agents: MemoryAgentSummary[];
  moved(id: string | undefined): void;
  cancel(): void;
}) {
  const options = moveTargets(memory, agents);
  const [target, setTarget] = useState(options[0]?.value ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const chosen = options.find((option) => option.value === target);
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border p-3"
      aria-label="Move memory"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!chosen || !reason.trim() || busy) return;
        setBusy(true);
        setError(undefined);
        const outcome = await moveMemory(
          chosen.agentId,
          memory,
          chosen.to,
          reason.trim(),
        );
        setBusy(false);
        if (outcome.ok) moved(outcome.id);
        else setError(outcome.message);
      }}
    >
      <Label>Move to</Label>
      <Picker
        label="Move to"
        value={target}
        onChange={setTarget}
        options={options}
      />
      <p className="text-sm text-muted-foreground">
        {chosen?.to === "private"
          ? memory.owner.type === "agent"
            ? "It will hold in every project, not only the one it was saved in."
            : "This agent gets a private copy. The shared entry is marked obsolete and leaves recall, but agents with access to this scope can still open it in history."
          : `Every agent with access to “${scopeLabel(chosen?.to ?? "")}” will see it. The original stays in history as obsolete, with a pointer to the moved entry.`}
      </p>
      <Label htmlFor="move-reason">Why move it?</Label>
      <Input
        id="move-reason"
        autoFocus
        maxLength={240}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!chosen || !reason.trim() || busy}
        >
          {busy ? "Moving…" : "Move memory"}
        </Button>
        <Button variant="outline" size="sm" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A share request in the detail view: the user decides here, as in the
 *  Inbox. */
function PendingShare({ memory }: { memory: MemoryRecord }) {
  const reviews = useMemoryView({ kind: "reviews", pendingOnly: true });
  const review = reviews.data?.find((entry) => entry.id === memory.id);
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
      <p>
        {memory.provenance.author} asked to share this. Other agents see it only
        after you approve it.
      </p>
      {review ? (
        <PendingDecision key={review.rev} review={review} />
      ) : (
        reviews.status === "error" && (
          <p role="alert" className="text-destructive">
            The share request is unavailable right now.
          </p>
        )
      )}
    </div>
  );
}

function PendingDecision({ review }: { review: ShareReview }) {
  const { state, busy, error, decide } = useShareDecision(review);
  return (
    <>
      {state === "pending" ? (
        <ShareDecisionButtons busy={busy} decide={decide} />
      ) : (
        <p role="status">{outcome(review, state)}</p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

export function MemoryDetail({
  memory,
  memories,
  agents,
  close,
  open,
  openSource,
}: {
  memory: MemoryRecord;
  memories: MemoryRecord[];
  agents: MemoryAgentSummary[];
  close(): void;
  open(id: string): void;
  openSource?: (agentId: string, turnId: string) => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "retire" | "move">("view");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const byId = new Map(memories.map((entry) => [entry.id, entry]));
  const inbound = memories.filter(
    (entry) =>
      entry.links.some((link) => link.id === memory.id) &&
      !memory.links.some((link) => link.id === entry.id),
  );
  const owner =
    memory.owner.type === "agent"
      ? agents.find(
          (agent) => agent.id === (memory.owner as { agentId: string }).agentId,
        )
      : undefined;
  const editable = memory.writable && memory.status === "active";
  const movable = editable && moveTargets(memory, agents).length > 0;
  const finish = (message: string) => (outcome?: WriteOutcome) => {
    setMode("view");
    if (outcome?.ok) setNotice(message);
    heading.current?.focus();
  };
  async function act(run: () => Promise<WriteOutcome>, message: string) {
    setBusy(true);
    setError(undefined);
    const outcome = await run();
    setBusy(false);
    if (outcome.ok) finish(message)(outcome);
    else setError(outcome.message);
  }
  return (
    <article
      aria-label="Memory detail"
      className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-5"
    >
      <header className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Tag>{kindLabel(memory.kind)}</Tag>
            <Tag>{scopeLabel(memory.scope)}</Tag>
            {memory.project && <Tag>One project</Tag>}
            {memory.status === "obsolete" && <Tag tone="warn">Obsolete</Tag>}
            {memory.status === "pending" && (
              <Tag tone="warn">Waiting for approval</Tag>
            )}
            {memory.pinned && <Tag tone="solid">Pinned</Tag>}
            {!memory.writable && <Tag tone="solid">Read-only</Tag>}
          </div>
          <IconButton
            aria-label="Close memory detail"
            icon={<X />}
            onClick={close}
          />
        </div>
        <h2 ref={heading} tabIndex={-1} className="text-xl outline-none">
          {memory.title}
        </h2>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Dot
            color={
              owner?.color ??
              (memory.owner.type === "shared" ? "#9ad6a9" : undefined)
            }
          />
          {ownerLabel(memory, agents)} · {memory.id} · Updated{" "}
          {shortDate(memory.updated)}
        </p>
      </header>
      {notice && (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      )}
      {!memory.writable && (
        <p className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <Lock aria-hidden="true" className="size-4!" /> This store is
          read-only here. An agent with write access to “
          {scopeLabel(memory.scope)}” can change it.
        </p>
      )}
      {memory.status === "pending" && <PendingShare memory={memory} />}
      {memory.status === "obsolete" && (
        <div className="flex flex-col gap-1 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <strong>
            Valid until {memory.validTo ? shortDate(memory.validTo) : "retired"}
          </strong>
          <p className="text-muted-foreground">
            Kept for history and excluded from recall.
          </p>
          {memory.supersededBy && byId.get(memory.supersededBy) && (
            <Button
              variant="outline"
              size="sm"
              className="mt-1 w-fit"
              onClick={() => open(memory.supersededBy!)}
            >
              Replacement: {byId.get(memory.supersededBy)!.title} <ArrowRight />
            </Button>
          )}
        </div>
      )}
      {mode === "edit" ? (
        <EditForm memory={memory} done={finish("Saved a new revision.")} />
      ) : (
        <>
          <p className="font-read text-sm leading-6 whitespace-pre-wrap">
            {memory.content}
          </p>
          {memory.why && (
            <div className="rounded-lg border px-3 py-2">
              <h3 className="text-sm">Why it matters</h3>
              <p className="font-read text-sm text-muted-foreground">
                {memory.why}
              </p>
            </div>
          )}
          {editable && mode === "view" && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setMode("edit")}
              >
                Edit
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void act(
                    () =>
                      updateMemory(
                        memory,
                        { pinned: !memory.pinned },
                        memory.pinned ? "Unpinned" : "Pinned",
                      ),
                    memory.pinned ? "Unpinned." : "Pinned.",
                  )
                }
              >
                {memory.pinned ? "Unpin" : "Pin"}
              </Button>
              {movable && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setMode("move")}
                >
                  Move
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setMode("retire")}
              >
                Mark obsolete
              </Button>
            </div>
          )}
          {mode === "move" && (
            <MoveForm
              memory={memory}
              agents={agents}
              cancel={() => setMode("view")}
              moved={(id) => {
                if (id && id !== memory.id) open(id);
                else finish("Moved.")({ ok: true });
              }}
            />
          )}
          {mode === "retire" && (
            <form
              className="flex flex-col gap-2 rounded-lg border p-3"
              aria-label="Mark memory obsolete"
              onSubmit={(event) => {
                event.preventDefault();
                if (!reason.trim()) return;
                void act(
                  () => retireMemory(memory, reason.trim()),
                  "Marked obsolete. It stays in history and leaves recall.",
                );
              }}
            >
              <Label htmlFor="retire-reason">Why is it no longer true?</Label>
              <Input
                id="retire-reason"
                autoFocus
                maxLength={240}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={!reason.trim() || busy}
                >
                  Mark obsolete
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setMode("view")}
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </>
      )}
      <section className={section} aria-label="Provenance">
        <h3 className="text-sm">Provenance</h3>
        <p className="text-sm text-muted-foreground">
          {provenanceLabel(memory.provenance)} ·{" "}
          {shortDate(memory.provenance.created)}
        </p>
        {openSource &&
          memory.owner.type === "agent" &&
          memory.provenance.origin === "agent_saved" &&
          memory.provenance.turnId && (
            <Button
              variant="link"
              size="sm"
              className="h-auto w-fit px-0"
              onClick={() =>
                openSource(
                  (memory.owner as { agentId: string }).agentId,
                  memory.provenance.turnId!,
                )
              }
            >
              Open source message <ArrowRight />
            </Button>
          )}
      </section>
      <section className={section} aria-label="Connections">
        <h3 className="text-sm">Connections</h3>
        {memory.links.length || inbound.length ? (
          <div className="flex flex-col gap-1.5">
            {memory.links.map((link) => {
              const target = byId.get(link.id);
              return target ? (
                <Button
                  key={link.id}
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 justify-between py-1.5 text-left whitespace-normal"
                  onClick={() => open(link.id)}
                >
                  {target.title} <ArrowRight />
                </Button>
              ) : null;
            })}
            {inbound.map((entry) => (
              <Button
                key={entry.id}
                variant="outline"
                size="sm"
                className="h-auto min-h-8 justify-between py-1.5 text-left whitespace-normal"
                onClick={() => open(entry.id)}
              >
                Linked from {entry.title} <ArrowRight />
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No linked memories.</p>
        )}
      </section>
      <Revisions memory={memory} />
      <section className={section} aria-label="Recall usage">
        <h3 className="text-sm">Recall usage</h3>
        <p className="text-sm text-muted-foreground">
          {memory.status === "obsolete"
            ? "No longer recalled."
            : memory.recalled.count
              ? `Recalled ${memory.recalled.count} ${memory.recalled.count === 1 ? "time" : "times"}${
                  memory.recalled.last
                    ? ` · last ${dateTime(memory.recalled.last)}`
                    : ""
                } · Confirmed ${shortDate(memory.confirmed)}`
              : `Not recalled yet · Confirmed ${shortDate(memory.confirmed)}`}
        </p>
      </section>
    </article>
  );
}
