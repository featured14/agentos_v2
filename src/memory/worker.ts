import { parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { Store, type Recall } from "./store";
import { embedder } from "./embedder";
import type { Identity } from "./protocol";
import { memoryView, type ViewInput } from "./view";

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
  | { kind: "list"; who: Identity }
  | { kind: "logs"; who: Identity; limit: number; turns?: string[] }
  | { kind: "engine" }
  | ({ kind: "view" } & ViewInput)
  | { kind: "remove"; agentId: string }
  | { kind: "close" };

const port = parentPort;
if (!port || typeof workerData !== "string")
  throw new Error("Missing memory worker configuration");
const embed = embedder(join(__dirname, "inference.js"));
const store = new Store(workerData, embed);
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
    case "close":
      embed?.close();
      return store.close();
  }
}
let tail = Promise.resolve();
port.on("message", ({ id, op }: { id: number; op: Operation }) => {
  tail = tail.then(async () => {
    try {
      port.postMessage({ id, value: await execute(op) });
    } catch {
      port.postMessage({ id, error: true });
    }
  });
});
