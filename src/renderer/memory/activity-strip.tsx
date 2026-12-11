import { motion } from "motion/react";
import type { MemoryActivity, MemoryAgentSummary } from "../../shared/memory";
import { useReduceMotion } from "../lib/motion";
import { cn } from "../lib/utils";
import { useMemoryActivity } from "./api";

const running: Record<MemoryActivity["operation"], [string, string]> = {
  recall: [
    "Recalling",
    "Searching keywords and meaning, then ranking what fits",
  ],
  save: [
    "Saving a memory",
    "Checking for duplicates and secrets, then writing a revision",
  ],
  update: ["Updating a memory", "Writing a new revision"],
  forget: ["Retiring a memory", "Marking it obsolete and keeping its history"],
  move: [
    "Moving a memory",
    "Writing it to its new scope and keeping its history",
  ],
  review: [
    "Recording your decision",
    "Publishing or discarding a shared memory",
  ],
};

function outcome(activity: MemoryActivity) {
  if (activity.phase === "failed") return "Memory operation failed";
  if (activity.operation === "recall")
    return activity.refused
      ? "Recall skipped: over the time budget"
      : `Recalled ${activity.injected ?? 0} ${activity.injected === 1 ? "memory" : "memories"}`;
  if (activity.refused) return "Memory refused the change";
  return {
    save: "Saved",
    update: "Updated",
    forget: "Retired",
    move: "Moved",
    review: "Decision recorded",
  }[activity.operation];
}

/** What the memory engine is doing right now. It animates only while an
 *  operation runs (from real engine events), shows the outcome for a moment,
 *  then settles back to a quiet line. */
export function ActivityStrip({
  agents,
  agentId,
}: {
  agents: Pick<MemoryAgentSummary, "id" | "name">[];
  /** Only this agent's operations, for the agent Memory tab. */
  agentId?: string;
}) {
  const state = useMemoryActivity();
  const reduce = useReduceMotion();
  const mine = (activity?: MemoryActivity) =>
    activity && (!agentId || activity.agentId === agentId)
      ? activity
      : undefined;
  const active = state.running.filter(
    (activity) => !agentId || activity.agentId === agentId,
  );
  const current = active.at(-1);
  const finished = mine(state.finished);
  const name = (id: string) =>
    agents.find((agent) => agent.id === id)?.name ?? "an agent";
  const phase = current ? "running" : finished ? "finished" : "quiet";
  return (
    <div role="status" aria-label="Memory activity" data-activity={phase}>
      {current ? (
        <div className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-[color-mix(in_srgb,var(--primary)_8%,var(--card))] px-4 py-3">
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <strong className="text-accent-strong">
              {running[current.operation][0]} for {name(current.agentId)}
            </strong>
            <span className="text-muted-foreground">
              {running[current.operation][1]}
              {active.length > 1
                ? ` · ${active.length} operations running`
                : ""}
            </span>
          </p>
          <div
            aria-hidden="true"
            className="relative h-1 overflow-hidden rounded-full bg-border"
          >
            {reduce ? (
              <span className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-primary" />
            ) : (
              <motion.span
                className="absolute inset-y-0 left-0 w-1/3 rounded-full bg-primary"
                initial={{ x: "-100%" }}
                animate={{ x: "300%" }}
                transition={{
                  duration: 1.1,
                  ease: "easeInOut",
                  repeat: Infinity,
                }}
              />
            )}
          </div>
        </div>
      ) : (
        <p
          className={cn(
            "flex items-center gap-2 text-xs text-muted-foreground",
            finished?.phase === "failed" && "text-destructive",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full bg-muted-foreground",
              finished && "bg-primary",
            )}
          />
          {finished
            ? `${outcome(finished)} for ${name(finished.agentId)}${
                finished.latency !== undefined
                  ? ` · ${finished.latency} ms`
                  : ""
              }`
            : "Memory is quiet"}
        </p>
      )}
    </div>
  );
}
