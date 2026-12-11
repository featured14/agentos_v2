import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  memoryReviewResult,
  memoryWriteResult,
  type MemoryActivity,
  type MemoryKind,
  type MemoryRecord,
  type MemoryViewRequest,
  type ShareReview,
  type MemoryViewResponse,
} from "../../shared/memory";

/* Engine activity, shared by the strip and the views. One IPC subscription
   for the whole renderer, opened on first use. */
type ActivityState = {
  running: MemoryActivity[];
  /** The last finished operation, shown briefly after it ends. */
  finished?: MemoryActivity;
  /** Bumps whenever an operation finishes, so views refetch. */
  version: number;
};
let activity: ActivityState = { running: [], version: 0 };
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
let settleTimer: ReturnType<typeof setTimeout> | undefined;
/** How long a finished operation stays in the strip. */
export const settleMs = 2500;

function publish(next: ActivityState) {
  activity = next;
  for (const listener of listeners) listener();
}

export function receiveActivity(event: MemoryActivity) {
  if (event.phase === "started") {
    publish({ ...activity, running: [...activity.running, event] });
    return;
  }
  clearTimeout(settleTimer);
  publish({
    running: activity.running.filter((item) => item.id !== event.id),
    finished: event,
    version: activity.version + 1,
  });
  settleTimer = setTimeout(
    () => publish({ ...activity, finished: undefined }),
    settleMs,
  );
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  unsubscribe ??= window.shell.onMemoryActivity(receiveActivity);
  return () => {
    listeners.delete(listener);
  };
}

export function useMemoryActivity() {
  return useSyncExternalStore(subscribe, () => activity);
}

/** Loads a memory view and reloads it after each engine operation. */
export function useMemoryView<R extends MemoryViewRequest>(request?: R) {
  type Result = MemoryViewResponse[R["kind"]];
  const { version } = useMemoryActivity();
  const [manual, setManual] = useState(0);
  const key = request ? JSON.stringify(request) : "";
  const [state, setState] = useState<{
    key: string;
    data?: Result;
    status: "loading" | "ready" | "error";
  }>({ key, status: "loading" });
  useEffect(() => {
    if (!key) return;
    let live = true;
    window.shell.memoryView(JSON.parse(key) as R).then(
      (data) => {
        if (live) setState({ key, data, status: "ready" });
      },
      () => {
        if (live) setState((current) => ({ ...current, key, status: "error" }));
      },
    );
    return () => {
      live = false;
    };
  }, [key, version, manual]);
  const reload = useCallback(() => setManual((value) => value + 1), []);
  // Keep showing the previous data while a new request for the same key loads.
  const current =
    state.key === key ? state : { key, status: "loading" as const };
  return { ...current, reload };
}

export type WriteOutcome =
  { ok: true; id?: string } | { ok: false; message: string };

const refusals: Record<string, string> = {
  stale_revision:
    "This memory changed in the meantime. Reload it and try again.",
  scope_denied: "This store is read-only here.",
  secret: "That text looks like a secret. Memory never stores secrets.",
  private_span: "Private spans can't be saved to memory.",
  too_long: "Keep the content and why under 300 words.",
  task_state: "Task status belongs on the task board, not in memory.",
  rate_limited: "Too many saves for now. Try again later.",
  invalid_replacement: "Pick an active replacement from the same store.",
  not_active: "Only active memories can move.",
  duplicate: "The target already has a memory with the same content.",
  approval_required: "Agents change shared memories only with your approval.",
  user_only: "Only you can pin or weight a shared memory.",
};

/** Records the user's decision on a share request. */
export async function reviewShare(
  review: Pick<ShareReview, "agentId" | "id" | "rev">,
  decision: "approve" | "reject",
): Promise<
  { ok: true; state: ShareReview["state"] } | { ok: false; message: string }
> {
  try {
    const result = memoryReviewResult.parse(
      await window.shell.memory({
        kind: "review",
        agentId: review.agentId,
        id: review.id,
        rev: review.rev,
        decision,
      }),
    );
    if (result.refused === "decided" && result.state)
      return { ok: true, state: result.state };
    if (result.refused || !result.state)
      return {
        ok: false,
        message:
          result.refused === "stale_revision"
            ? "The agent changed this memory since you looked. Review the new text."
            : result.refused === "stale_replacement"
              ? "The memory this would replace changed since the agent asked. Reject it; the agent can ask again."
              : result.refused === "secret" || result.refused === "private_span"
                ? "This memory now looks like it holds a secret or private text. Reject it."
                : "This share request is no longer open.",
      };
    return { ok: true, state: result.state };
  } catch {
    return {
      ok: false,
      message: "The memory engine could not record the decision.",
    };
  }
}

async function write(
  agentId: string,
  name: "memory_save" | "memory_update" | "memory_forget" | "memory_move",
  args: unknown,
): Promise<WriteOutcome> {
  try {
    const result = memoryWriteResult.parse(
      await window.shell.memory({ kind: "tool", agentId, name, args }),
    );
    if (result.refused)
      return {
        ok: false,
        message: refusals[result.refused] ?? "Memory refused the change.",
      };
    if (name === "memory_move" && !result.moved)
      return { ok: false, message: "Memory refused the change." };
    if (name === "memory_save" && !result.saved)
      return {
        ok: false,
        message: result.similar?.length
          ? `A similar memory exists: “${result.similar[0]!.title}”.`
          : "Memory refused the change.",
      };
    const written = result.saved ?? result.moved;
    return { ok: true, ...(written && { id: written.id }) };
  } catch {
    return {
      ok: false,
      message: "The memory engine could not complete the change.",
    };
  }
}

export function updateMemory(
  memory: MemoryRecord,
  patch: Partial<Pick<MemoryRecord, "title" | "content" | "why" | "pinned">>,
  note: string,
) {
  return write(memory.via, "memory_update", {
    id: memory.id,
    expected_rev: memory.rev,
    patch,
    change_note: note,
  });
}

export function retireMemory(memory: MemoryRecord, reason: string) {
  return write(memory.via, "memory_forget", {
    id: memory.id,
    reason,
    mode: "obsolete",
  });
}

/** Moves a memory to another scope as the operator, acting through `agentId`
 *  (an agent that may write both the memory's store and the target). */
export function moveMemory(
  agentId: string,
  memory: MemoryRecord,
  to: string,
  reason: string,
) {
  return write(agentId, "memory_move", {
    id: memory.id,
    to,
    // The operator has no project: a private target holds everywhere.
    ...(to === "private" && { global: true }),
    reason,
  });
}

export function saveMemory(
  agentId: string,
  fields: {
    title: string;
    content: string;
    why?: string;
    kind: MemoryKind;
    scope: string;
  },
) {
  const { why, ...rest } = fields;
  return write(agentId, "memory_save", why ? { ...rest, why } : rest);
}

export async function saveProfile(agentId: string, value: string) {
  try {
    await window.shell.memory({ kind: "profile", agentId, value });
    return { ok: true } as const;
  } catch {
    return {
      ok: false,
      message:
        "The profile could not be saved. Keep it under about 500 tokens and free of secrets.",
    } as const;
  }
}
