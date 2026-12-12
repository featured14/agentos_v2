import { parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { Store, type Recall } from "./store";
import { embedder } from "./embedder";
import type { Identity } from "./protocol";
import { memoryView, type ViewInput } from "./view";
import type { TaskFeed } from "../shared/tasks";

export type Operation =
  | { kind: "tool"; who: Identity; name: string; args: unknown }
  | {
      kind: "recall";
      who: Identity;
      query: string;
      prior: string;
      deadline: number;
    }
  | { kind: "log"; who: Identity; value?: Recall }
  | { kind: "profile"; who: Identity; value?: string }
  | { kind: "revisions"; who: Identity; id: string }
  | { kind: "shareable"; who: Identity; id: string; value: boolean }
  | {
      kind: "review";
      who: Identity;
      id: string;
      rev: number;
      decision: "approve" | "reject";
    }
  | { kind: "list"; who: Identity }
  | { kind: "logs"; who: Identity; limit: number; turns?: string[] }
  | { kind: "engine" }
  | ({ kind: "view"; engine?: ReturnType<Store["engine"]> } & ViewInput)
  | { kind: "remove"; agentId: string }
  | { kind: "taskCursor"; agentId: string }
  | { kind: "taskIndex"; agentId: string; feed: TaskFeed }
  | { kind: "close" };

const config = workerData as { root?: unknown; lane?: unknown } | undefined;
const port = parentPort;
if (
  !port ||
  typeof config?.root !== "string" ||
  (config.lane !== "write" && config.lane !== "read")
)
  throw new Error("Missing memory worker configuration");
const lane = config.lane;
// One writer serves turns (recall, tools, logs) and every write. A second,
// read-only worker serves the Memory page, so a heavy view never queues in
// front of a turn's recall.
const embed =
  lane === "write" ? embedder(join(__dirname, "inference.js")) : undefined;
const store = new Store(config.root, embed, lane === "read");
async function read(op: Operation) {
  switch (op.kind) {
    case "view":
      return memoryView(
        {
          list: (who) => store.list(who),
          logs: (who, limit, turns) => store.logs(who, limit, turns),
          profile: (who) => store.profile(who),
          revisions: (who, id) => store.revisions(who, id),
          reviews: (who) => store.reviews(who),
          // The writer owns the embedder and reports it with the request.
          engine: () => op.engine ?? store.engine(),
        },
        op,
      );
    case "revisions":
      return store.revisions(op.who, op.id);
    case "list":
      return store.list(op.who);
    case "logs":
      return store.logs(op.who, op.limit, op.turns);
    case "engine":
      return store.engine();
    case "remove":
      return store.release(op.agentId);
    case "close":
      return store.close();
    default:
      throw new Error("Not a read");
  }
}
async function execute(op: Operation) {
  switch (op.kind) {
    case "tool":
      return store.tool(op.who, op.name, op.args);
    case "recall": {
      const remaining = op.deadline - Date.now();
      if (remaining <= 0) return;
      const result = await store.recall(
        op.who,
        op.query,
        op.prior,
        false,
        remaining,
        false,
      );
      return Date.now() < op.deadline ? result : undefined;
    }
    case "log":
      return store.log(op.who, op.value);
    case "profile":
      return store.profile(op.who, op.value);
    case "revisions":
      return store.revisions(op.who, op.id);
    case "shareable":
      return store.shareable(op.who, op.id, op.value);
    case "review":
      return store.review(op.who, op.id, op.rev, op.decision);
    case "list":
      return store.list(op.who);
    case "logs":
      return store.logs(op.who, op.limit, op.turns);
    case "engine":
      return store.engine();
    case "view":
      return memoryView(store, op);
    case "remove":
      return store.remove(op.agentId);
    case "taskCursor":
      return store.taskCursor(op.agentId);
    case "taskIndex":
      return store.indexTasks(op.agentId, op.feed);
    case "close":
      embed?.close();
      return store.close();
  }
}
let tail = Promise.resolve();
port.on("message", ({ id, op }: { id: number; op: Operation }) => {
  tail = tail.then(async () => {
    try {
      port.postMessage({
        id,
        value: await (lane === "read" ? read(op) : execute(op)),
      });
    } catch {
      port.postMessage({ id, error: true });
    }
  });
});
