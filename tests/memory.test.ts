import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/memory/store";
import { memoryTools } from "../src/memory/tools";
import { ToolCatalogue } from "../src/tools/catalogue";
import { memoryService } from "../src/memory/service";
import { memoryView } from "../src/memory/view";
import { safeText, type Identity } from "../src/memory/protocol";
import {
  commonScope,
  memoryGrants,
  type ShareReview,
} from "../src/shared/memory";
import { agentRegistrySchema } from "../src/agent-registry/migrations";
import { runtimeSchema } from "../src/runtimes/migrations";
import { projectsSchema } from "../src/tasks/migrations";
import { runtimeRepository } from "../src/runtimes/storage";
import { migrate } from "../src/storage/migrations";
import type {
  HistoryHit,
  HistoryReader,
  SavedChatTurn,
} from "../src/shared/chat";

const identity = (): Identity => ({
  agentId: randomUUID(),
  turnId: randomUUID(),
  session: randomUUID(),
  model: "fake",
  runtime: "codex",
  origin: "user",
  grants: [],
});
// The memory family as a turn with memory on serves it.
const memoryFamily = (
  memory: Parameters<typeof memoryTools>[0],
  history: Parameters<typeof memoryTools>[1] = {
    turn: async () => null,
    search: async () => [],
  },
) => new ToolCatalogue().register(memoryTools(memory, history));
/** The agent's history as the storage worker serves it, over the real
 *  chat table and queries. */
function storedHistory(root: string, turns: SavedChatTurn[]): HistoryReader {
  const db = new DatabaseSync(":memory:", {
    enableForeignKeyConstraints: false,
  });
  migrate(
    db,
    [agentRegistrySchema, projectsSchema, runtimeSchema],
    join(root, "backups"),
  );
  const agentId = randomUUID();
  const chatId = randomUUID();
  const serve = runtimeRepository(db);
  for (const turn of turns)
    serve({ type: "runtime.chat.record", agentId, chatId, turn });
  return {
    last: async () => null,
    turn: async (turnId) =>
      serve({
        type: "runtime.chat.turn",
        agentId,
        turnId,
        remembered: true,
      }) as SavedChatTurn | null,
    search: async (query) =>
      serve({ type: "runtime.chat.search", agentId, ...query }) as HistoryHit[],
  };
}
const turn = (who: Identity) => ({ who, families: new Set(["memory"]) });
const entry = {
  title: "Rotating canary",
  content: "Use a second canary for validation.",
  kind: "fact",
};
async function save(store: Store, who: Identity, args: unknown = entry) {
  const result = await store.tool(who, "memory_save", args);
  if (!result || !("saved" in result) || !result.saved)
    throw new Error("Save failed");
  return result.saved;
}
/** The user approves an agent's share request at its current revision. */
function approve(store: Store, who: Identity, id: string) {
  const operator: Identity = { ...who, operator: true, project: undefined };
  const rev = store.list(operator).find((memory) => memory.id === id)?.rev;
  return store.review(operator, id, rev ?? 0, "approve");
}

describe("memory", () => {
  let path: string, store: Store;
  beforeEach(() => {
    path = mkdtempSync(join(tmpdir(), "agentos-memory-"));
    store = new Store(path);
  });
  afterEach(() => {
    store.close();
    rmSync(path, { recursive: true, force: true });
  });

  it("isolates owner files and grants, including explicitly shareable reads", async () => {
    const owner = identity(),
      other = identity();
    const memory = await save(store, owner);
    expect(statSync(join(path, owner.agentId + ".sqlite")).mode & 0o777).toBe(
      0o600,
    );
    expect(await store.tool(other, "memory_get", { ids: [memory.id] })).toEqual(
      { memories: [] },
    );
    expect(
      await store.tool({ ...owner, delegated: true }, "memory_get", {
        ids: [memory.id],
      }),
    ).toEqual({ memories: [] });
    const editor: Identity = {
      ...owner,
      operator: true,
      grants: [{ scope: "team", write: true }],
    };
    const shared = await save(store, editor, { ...entry, scope: "team" });
    const reader: Identity = {
      ...other,
      grants: [{ scope: "team", write: false }],
    };
    const untrusted: Identity = { ...reader, origin: "untrusted" };
    expect(
      await store.tool(reader, "memory_get", { ids: [shared.id] }),
    ).toMatchObject({ memories: [{ id: shared.id }] });
    expect(
      await store.tool(reader, "memory_forget", {
        id: shared.id,
        reason: "test",
      }),
    ).toEqual({ refused: "scope_denied" });
    expect(
      await store.tool(untrusted, "memory_get", { ids: [shared.id] }),
    ).toEqual({ memories: [] });
    store.shareable(editor, shared.id, true);
    expect(
      memoryFamily({ call: vi.fn() })
        .list(turn(untrusted))
        .map((tool) => tool.name),
    ).toEqual(["memory_search", "memory_get"]);
    expect(
      await store.tool(untrusted, "memory_get", {
        ids: [memory.id, shared.id],
      }),
    ).toMatchObject({ memories: [{ id: shared.id }] });
    expect(
      await store.tool(editor, "memory_update", {
        id: shared.id,
        expected_rev: 2,
        patch: { content: "New content requires a fresh review." },
        change_note: "Edited content",
      }),
    ).toMatchObject({ updated: { shareable: false } });
    expect(
      await store.tool(untrusted, "memory_get", { ids: [shared.id] }),
    ).toEqual({
      memories: [],
    });
    await expect(store.tool(untrusted, "memory_save", entry)).rejects.toThrow(
      "unavailable",
    );
  });

  it("checks duplicate saves and optimistic locks, and records immutable supersession", async () => {
    const who = identity();
    const memory = await save(store, who);
    expect(await store.tool(who, "memory_save", entry)).toMatchObject({
      saved: null,
      similar: [{ id: memory.id }],
    });
    expect(
      await store.tool(who, "memory_update", {
        id: memory.id,
        expected_rev: 2,
        patch: { title: "Different" },
        change_note: "test",
      }),
    ).toMatchObject({ refused: "stale_revision", current: { rev: 1 } });
    const next = await save(store, who, {
      ...entry,
      title: "New canary",
      supersedes: memory.id,
    });
    expect(
      await store.tool(who, "memory_search", { query: "canary" }),
    ).toMatchObject({ hits: [{ id: next.id }] });
    expect(
      await store.tool(who, "memory_get", { ids: [memory.id] }),
    ).toMatchObject({
      memories: [
        {
          status: "obsolete",
          superseded_by: next.id,
          rev: 2,
          provenance: { author: who.agentId, turn: who.turnId },
        },
      ],
    });
    const db = new DatabaseSync(join(path, who.agentId + ".sqlite"));
    try {
      expect(() => db.exec("DELETE FROM memory_revisions")).toThrow(
        "Immutable",
      );
    } finally {
      db.close();
    }
    expect(store.revisions({ ...who, operator: true }, memory.id)).toHaveLength(
      2,
    );
  });

  it("redacts private spans and disallows secrets or host provenance injection", async () => {
    expect(
      safeText(
        "keep <private>outer<private>inner</private>end</private> retain",
      ),
    ).toBe("keep [private] retain");
    for (const key of [
      "DB_PASSWORD",
      "GITHUB_TOKEN",
      "AWS_SECRET_ACCESS_KEY",
      "STRIPE_SECRET_KEY",
      "client_secret",
      "api-key",
    ])
      expect(safeText(`set ${key}=fixture-only-value now`)).toBe(
        "set [redacted] now",
      );
    expect(
      safeText(
        "DB_HOST=localhost\nDB_PASSWORD=fixture-only-value\nDB_USER=app",
      ),
    ).toBe("DB_HOST=localhost\n[redacted]\nDB_USER=app");
    expect(safeText("Debug [password]: fixture-only-value")).toBe(
      "Debug [[redacted]",
    );
    // Words that only contain a secret word are not keys.
    expect(safeText("max_tokens: 4096")).toBe("max_tokens: 4096");
    const who = identity();
    expect(
      await store.tool(who, "memory_save", {
        ...entry,
        content: "<private>fixture value</private>",
      }),
    ).toEqual({ saved: null, refused: "private_span" });
    expect(
      await store.tool(who, "memory_save", {
        ...entry,
        content: "password=fixture-only-value",
      }),
    ).toEqual({ saved: null, refused: "secret" });
    await expect(
      store.tool(who, "memory_save", { ...entry, agentId: randomUUID() }),
    ).rejects.toThrow();
  });

  it("keeps project memories inside their project and global ones everywhere", async () => {
    const owner = identity();
    const home = { ...owner, project: randomUUID() };
    const work = { ...owner, project: randomUUID(), turnId: randomUUID() };
    const local = await save(store, home, {
      ...entry,
      title: "Planning canary",
      content: "Planning uses a weekly canary checklist.",
    });
    const shared = await save(store, home, {
      ...entry,
      title: "Canary preference",
      content: "Bogdan prefers a canary checklist everywhere.",
      global: true,
    });
    expect(local.project).toBe(home.project);
    expect(shared.project).toBeUndefined();
    // A shared store's memory stays readable by the other agents it serves.
    const team = await save(
      store,
      { ...home, grants: [{ scope: "team", write: true }] },
      { ...entry, title: "Team canary", scope: "team", global: true },
    );
    expect(team.project).toBeUndefined();
    const ids = async (who: Identity) =>
      (
        (await store.tool(who, "memory_search", {
          query: "canary checklist",
        })) as { hits: { id: string }[] }
      ).hits.map((hit) => hit.id);
    expect(await ids(home)).toEqual(
      expect.arrayContaining([local.id, shared.id]),
    );
    // Another project sees the global memory only, by search, get or recall.
    expect(await ids(work)).toEqual([shared.id]);
    expect(await store.tool(work, "memory_get", { ids: [local.id] })).toEqual({
      memories: [],
    });
    const recall = await store.recall(work, "canary checklist", "");
    expect(recall.injected.map(({ id }) => id)).not.toContain(local.id);
    expect(
      await store.tool(work, "memory_forget", { id: local.id, reason: "x" }),
    ).toMatchObject({ refused: expect.any(String) });
    // Replacing a global memory from a project chat keeps it global.
    const replaced = await save(store, home, {
      ...entry,
      title: "Canary preference v2",
      content: "Bogdan prefers two canary checklists everywhere.",
      supersedes: shared.id,
    });
    expect(replaced.project).toBeUndefined();
    // A global memory can't be retired in favour of a project-only one.
    expect(
      await store.tool(home, "memory_forget", {
        id: replaced.id,
        reason: "Replaced",
        superseded_by: local.id,
      }),
    ).toEqual({ refused: "invalid_replacement" });
  });

  it("moves an agent's own memory to the common scope and keeps its history", async () => {
    const mira: Identity = {
      ...identity(),
      grants: memoryGrants(),
      project: randomUUID(),
    };
    const nico: Identity = { ...identity(), grants: memoryGrants() };
    expect(commonScope).toBe("everyone");
    const own = await save(store, mira, {
      ...entry,
      title: "Task numbers",
      content:
        "Task numbers count per agent, so a new project can start at #2.",
    });
    expect(own.project).toBe(mira.project);
    // A project memory can't go to every agent in one step: shared memories
    // hold in every project, so the agent makes it global first.
    expect(
      await store.tool(mira, "memory_move", {
        id: own.id,
        to: "everyone",
        reason: "share",
      }),
    ).toEqual({ moved: null, refused: "project_limited" });
    expect(
      await store.tool(mira, "memory_move", {
        id: own.id,
        to: "private",
        global: true,
        reason: "It holds in every project",
      }),
    ).toMatchObject({ moved: { id: own.id, rev: 2 } });
    const result = await store.tool(mira, "memory_move", {
      id: own.id,
      to: "everyone",
      reason: "Bogdan asked that every agent knows it",
    });
    // The shared copy waits for the user's approval; the original stays.
    expect(result).toMatchObject({
      moved: {
        scope: "everyone",
        rev: 1,
        status: "pending",
        shareable: false,
        links: [],
        review: { request: "move", source: { id: own.id, rev: 2 } },
      },
      pending: true,
    });
    expect(result).not.toHaveProperty("retired");
    const moved = (result as { moved: { id: string; project?: string } }).moved;
    expect(moved.id).not.toBe(own.id);
    expect(moved.project).toBeUndefined();
    // Until then no other agent finds it, by search, get or recall.
    expect(
      await store.tool(nico, "memory_search", {
        query: "task numbers project",
        status: "any",
      }),
    ).toMatchObject({ hits: [] });
    expect(await store.tool(nico, "memory_get", { ids: [moved.id] })).toEqual({
      memories: [],
    });
    expect(
      (await store.recall(nico, "task numbers count per agent", "")).injected,
    ).toEqual([]);
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({ memories: [{ status: "active", rev: 2 }] });
    // Asking again returns the same request.
    expect(
      await store.tool(mira, "memory_move", {
        id: own.id,
        to: "everyone",
        reason: "Bogdan asked that every agent knows it",
      }),
    ).toMatchObject({
      moved: { id: moved.id },
      pending: true,
      unchanged: true,
    });
    expect(approve(store, mira, moved.id)).toEqual({
      state: "approved",
      retired: own.id,
    });
    // Approving again changes nothing.
    expect(approve(store, mira, moved.id)).toEqual({ state: "approved" });
    // Another agent sees the moved entry, in any project, but not the original.
    expect(
      await store.tool({ ...nico, project: randomUUID() }, "memory_search", {
        query: "task numbers project",
      }),
    ).toMatchObject({ hits: [{ id: moved.id, scope: "everyone" }] });
    expect(await store.tool(nico, "memory_get", { ids: [own.id] })).toEqual({
      memories: [],
    });
    // The original is retired with a pointer, never deleted.
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({
      memories: [{ status: "obsolete", superseded_by: moved.id, rev: 3 }],
    });
    const operator = { ...mira, operator: true };
    expect(
      store
        .revisions(operator, own.id)
        .map((row: Record<string, unknown>) => row.change_note),
    ).toEqual([
      "Moved to everyone: approved by the user",
      "Made global: It holds in every project",
      "Created",
    ]);
    expect(store.revisions(operator, own.id)[0]).toMatchObject({
      change_note: "Moved to everyone: approved by the user",
      provenance: { author: "user" },
    });
    expect(store.revisions(operator, moved.id)).toMatchObject([
      { change_note: "Approved by the user", provenance: { author: "user" } },
      {
        change_note:
          "Moved from a private store: Bogdan asked that every agent knows it",
      },
    ]);
    expect(
      await store.tool(nico, "memory_get", { ids: [moved.id] }),
    ).toMatchObject({
      memories: [
        {
          provenance: {
            author: mira.agentId,
            sources: [
              { type: "turn", ref: mira.turnId },
              { type: "memory", ref: own.id, rev: 2 },
            ],
          },
        },
      ],
    });
    // A retired original can't move again; a copy keeps the original active.
    expect(
      await store.tool(mira, "memory_move", {
        id: own.id,
        to: "everyone",
        reason: "again",
      }),
    ).toEqual({ moved: null, refused: "not_active" });
    const other = await save(store, mira, {
      ...entry,
      title: "Board columns",
      content: "The board has todo, in progress and done columns.",
      global: true,
    });
    const copied = (await store.tool(mira, "memory_move", {
      id: other.id,
      to: "everyone",
      copy: true,
      reason: "share it",
    })) as { moved: { id: string } };
    expect(copied).toMatchObject({
      moved: { scope: "everyone", review: { request: "copy" } },
      pending: true,
    });
    // Copying it again returns the earlier copy instead of a second one.
    expect(
      await store.tool(mira, "memory_move", {
        id: other.id,
        to: "everyone",
        copy: true,
        reason: "share it twice",
      }),
    ).toMatchObject({ moved: { id: copied.moved.id }, unchanged: true });
    // An approved copy keeps the original active.
    expect(approve(store, mira, copied.moved.id)).toEqual({
      state: "approved",
    });
    expect(
      await store.tool(mira, "memory_get", { ids: [other.id] }),
    ).toMatchObject({ memories: [{ status: "active", rev: 1 }] });
    // Another memory with the same content is refused as a duplicate.
    const again = await save(store, mira, {
      ...entry,
      title: "Board columns again",
      content: "The board has todo, in progress and done columns.",
      allow_duplicate: true,
      global: true,
    });
    expect(
      await store.tool(mira, "memory_move", {
        id: again.id,
        to: "everyone",
        reason: "share it",
      }),
    ).toMatchObject({
      moved: null,
      refused: "duplicate",
      similar: [{ id: copied.moved.id }],
    });
  });

  it("lets an agent change only the shared entries it wrote, and only while they wait for approval", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const nico: Identity = { ...identity(), grants: memoryGrants() };
    const operator: Identity = { ...mira, operator: true };
    const share = (who: Identity, title: string) =>
      save(store, who, {
        ...entry,
        title,
        content: `${title} holds for every agent.`,
        scope: "everyone",
      });
    const fromNico = await share(nico, "Nico shares");
    const fromUser = await share(operator, "User shares");
    // The user's own shares need no approval; an agent's wait for it.
    expect(fromUser).toMatchObject({ status: "active" });
    expect(fromUser).not.toHaveProperty("review");
    expect(fromNico).toMatchObject({
      status: "pending",
      review: { request: "save" },
    });
    for (const target of [fromNico, fromUser]) {
      expect(
        await store.tool(mira, "memory_update", {
          id: target.id,
          expected_rev: 1,
          patch: { content: "Rewritten by another agent." },
          change_note: "rewrite",
        }),
      ).toEqual({ refused: "scope_denied" });
      expect(
        await store.tool(mira, "memory_forget", {
          id: target.id,
          reason: "drop",
          mode: "delete",
        }),
      ).toEqual({ refused: "scope_denied" });
    }
    // Another agent's pending share is out of reach, even to replace.
    expect(
      await store.tool(mira, "memory_save", {
        ...entry,
        title: "Replacement",
        content: "A replacement from another agent.",
        scope: "everyone",
        supersedes: fromNico.id,
      }),
    ).toEqual({ saved: null, refused: "scope_denied" });
    // A correction to what the user shared is a proposal the user approves.
    const proposal = (await store.tool(mira, "memory_save", {
      ...entry,
      title: "User shares, corrected",
      content: "The corrected text holds for every agent.",
      scope: "everyone",
      supersedes: fromUser.id,
    })) as { saved: { id: string } };
    expect(proposal).toMatchObject({
      saved: {
        status: "pending",
        review: { request: "save", supersedes: fromUser.id },
      },
      pending: true,
    });
    expect(
      await store.tool(nico, "memory_get", { ids: [fromUser.id] }),
    ).toMatchObject({ memories: [{ status: "active" }] });
    expect(approve(store, mira, proposal.saved.id)).toEqual({
      state: "approved",
    });
    expect(
      await store.tool(nico, "memory_get", { ids: [fromUser.id] }),
    ).toMatchObject({
      memories: [{ status: "obsolete", superseded_by: proposal.saved.id }],
    });
    // Nico edits his own pending share; the user's approval must cover the
    // new text, so the revision seen earlier no longer approves it.
    expect(
      await store.tool(nico, "memory_update", {
        id: fromNico.id,
        expected_rev: 1,
        patch: { why: "Nico refines his own entry." },
        change_note: "refine",
      }),
    ).toMatchObject({ updated: { rev: 2, status: "pending" }, pending: true });
    // Ranking weight is the user's to set: the card doesn't show it.
    for (const patch of [{ pinned: true }, { importance: 1 }])
      expect(
        await store.tool(nico, "memory_update", {
          id: fromNico.id,
          expected_rev: 2,
          patch,
          change_note: "boost",
        }),
      ).toEqual({ refused: "user_only" });
    const nicoOperator = { ...nico, operator: true };
    expect(store.review(nicoOperator, fromNico.id, 1, "approve")).toEqual({
      refused: "stale_revision",
    });
    // Only as the asking agent's operator.
    expect(store.review(operator, fromNico.id, 2, "approve")).toEqual({
      refused: "not_found",
    });
    await expect(
      Promise.resolve().then(() =>
        store.review(nico, fromNico.id, 2, "approve"),
      ),
    ).rejects.toThrow("Not an operator");
    expect(store.review(nicoOperator, fromNico.id, 2, "approve")).toEqual({
      state: "approved",
    });
    expect(store.review(nicoOperator, fromNico.id, 3, "reject")).toEqual({
      refused: "decided",
      state: "approved",
    });
    // Once others read it, the agent proposes a replacement instead.
    expect(
      await store.tool(nico, "memory_update", {
        id: fromNico.id,
        expected_rev: 3,
        patch: { content: "Changed after approval." },
        change_note: "change",
      }),
    ).toMatchObject({ refused: "approval_required" });
    expect(
      await store.tool(operator, "memory_forget", {
        id: fromNico.id,
        reason: "operator retires it",
      }),
    ).toEqual({ status: "obsolete" });
    // Recall says who wrote a shared entry.
    const recall = await store.recall(mira, "User shares every agent", "");
    expect(recall.prompt).toContain('"by":"you"');
  });

  it("discards a rejected share, keeps the private original and tells the agent once", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const nico: Identity = { ...identity(), grants: memoryGrants() };
    const own = await save(store, mira, {
      ...entry,
      title: "Board numbering",
      content: "Each agent's board numbers its tasks from one.",
    });
    const asked = (await store.tool(mira, "memory_move", {
      id: own.id,
      to: "everyone",
      reason: "every agent should know it",
    })) as { moved: { id: string; rev: number } };
    const shout = (await store.tool(mira, "memory_save", {
      ...entry,
      title: "Board columns",
      content: "Boards have todo, in progress and done columns.",
      scope: "everyone",
    })) as { saved: { id: string; rev: number } };
    const operator: Identity = { ...mira, operator: true };
    expect(
      store
        .reviews(operator)
        .map((m) => m.id)
        .sort(),
    ).toEqual([asked.moved.id, shout.saved.id].sort());
    expect(store.review(operator, asked.moved.id, 1, "reject")).toEqual({
      state: "rejected",
    });
    expect(store.review(operator, shout.saved.id, 1, "approve")).toEqual({
      state: "approved",
    });
    // The rejected copy is gone for agents; the original stays as it was.
    expect(
      await store.tool(mira, "memory_get", { ids: [asked.moved.id, own.id] }),
    ).toMatchObject({ memories: [{ id: own.id, status: "active", rev: 1 }] });
    expect(store.reviews(operator)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: asked.moved.id,
          status: "forgotten",
          review: expect.objectContaining({ decision: "rejected" }),
        }),
      ]),
    );
    // Nico reads the approved one, not the rejected one.
    expect(
      await store.tool(nico, "memory_search", {
        query: "board columns numbers tasks",
      }),
    ).toMatchObject({ hits: [{ id: shout.saved.id }] });
    // The next turn tells Mira both decisions, once.
    const first = await store.recall(mira, "hello there friend", "");
    expect(first.reviews?.sort()).toEqual(
      [`${asked.moved.id}:rejected`, `${shout.saved.id}:approved`].sort(),
    );
    expect(first.prompt).toContain("share_decisions");
    expect(first.prompt).toContain('"decision":"rejected"');
    store.log(mira, first);
    const next = await store.recall(
      { ...mira, turnId: randomUUID() },
      "hello there friend",
      "",
    );
    expect(next.reviews).toBeUndefined();
    expect(next.prompt).not.toContain("share_decisions");
    // Nico is never told about Mira's requests.
    expect(
      (await store.recall(nico, "hello there friend", "")).reviews,
    ).toBeUndefined();
    // Rejecting again changes nothing; the agent may ask again.
    expect(store.review(operator, asked.moved.id, 2, "approve")).toEqual({
      refused: "decided",
      state: "rejected",
    });
    expect(
      await store.tool({ ...mira, turnId: randomUUID() }, "memory_move", {
        id: own.id,
        to: "everyone",
        reason: "ask again",
      }),
    ).toMatchObject({ pending: true });
  });

  it("keeps an original edited after the move request", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const own = await save(store, mira);
    const asked = (await store.tool(mira, "memory_move", {
      id: own.id,
      to: "everyone",
      reason: "share",
    })) as { moved: { id: string } };
    await store.tool(mira, "memory_update", {
      id: own.id,
      expected_rev: 1,
      patch: { content: "Use a third canary for validation." },
      change_note: "Corrected",
    });
    expect(approve(store, mira, asked.moved.id)).toEqual({
      state: "approved",
      kept: own.id,
    });
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({ memories: [{ status: "active", rev: 2 }] });
    // The card says so, after a restart too.
    const cards = memoryView(store, {
      request: { kind: "reviews", agentId: mira.agentId },
      agents: [{ id: mira.agentId, name: "Mira", grants: memoryGrants() }],
      times: [],
    }) as ShareReview[];
    expect(cards).toMatchObject([{ state: "approved", original: "kept" }]);
  });

  it("lets the agent withdraw its pending share, still unseen by others", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const nico: Identity = { ...identity(), grants: memoryGrants() };
    const asked = await save(store, mira, { ...entry, scope: "everyone" });
    expect(
      await store.tool(mira, "memory_forget", {
        id: asked.id,
        reason: "not general after all",
      }),
    ).toEqual({ status: "obsolete" });
    const operator = { ...mira, operator: true };
    expect(store.review(operator, asked.id, 2, "approve")).toEqual({
      refused: "decided",
      state: "withdrawn",
    });
    // Never approved, so never shown to another agent, in any status.
    expect(await store.tool(nico, "memory_get", { ids: [asked.id] })).toEqual({
      memories: [],
    });
    expect(
      await store.tool(nico, "memory_search", {
        query: entry.content,
        status: "any",
      }),
    ).toMatchObject({ hits: [] });
    expect(
      await store.tool(nico, "memory_save", {
        ...entry,
        scope: "everyone",
      }),
    ).not.toHaveProperty("similar");
  });

  it("refuses to approve a replacement whose target changed since the request", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const nico: Identity = { ...identity(), grants: memoryGrants() };
    const operator: Identity = { ...mira, operator: true };
    const rule = await save(store, operator, { ...entry, scope: "everyone" });
    const propose = async (who: Identity, content: string) =>
      (
        (await store.tool(who, "memory_save", {
          ...entry,
          content,
          scope: "everyone",
          supersedes: rule.id,
        })) as { saved: { id: string } }
      ).saved.id;
    const first = await propose(mira, "Use a third canary for validation.");
    const second = await propose(nico, "Use a fourth canary for validation.");
    expect(approve(store, mira, first)).toEqual({ state: "approved" });
    expect(approve(store, nico, second)).toEqual({
      refused: "stale_replacement",
    });
    expect(
      store.review({ ...nico, operator: true }, second, 1, "reject"),
    ).toEqual({ state: "rejected" });
  });

  it("never shares stored text that today's secret check refuses", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    // Entries an older, narrower check let in: written behind the store.
    const plant = (key: string, id: string) => {
      const db = new DatabaseSync(join(path, key + ".sqlite"));
      try {
        db.prepare(
          "UPDATE memories SET data=json_set(data,'$.content',?) WHERE id=?",
        ).run("Staging uses DB_PASSWORD=fixture-value-1.", id);
      } finally {
        db.close();
      }
    };
    const old = await save(store, mira);
    plant(mira.agentId, old.id);
    for (const who of [mira, { ...mira, operator: true }])
      expect(
        await store.tool(who, "memory_move", {
          id: old.id,
          to: "everyone",
          reason: "share",
        }),
      ).toEqual({ moved: null, refused: "secret" });
    // Its project can still change: it stays private.
    const project = randomUUID();
    expect(
      await store.tool({ ...mira, project }, "memory_move", {
        id: old.id,
        to: "private",
        global: false,
        reason: "only here",
      }),
    ).toMatchObject({
      moved: { id: old.id, rev: 2, scope: "private", project },
    });

    const clean = await save(store, mira, {
      ...entry,
      content: "Use a fifth canary for validation.",
    });
    const asked = (await store.tool(mira, "memory_move", {
      id: clean.id,
      to: "everyone",
      reason: "share",
    })) as { moved: { id: string } };
    plant("shared-everyone", asked.moved.id);
    expect(approve(store, mira, asked.moved.id)).toEqual({
      refused: "secret",
    });
    expect(
      await store.tool(
        { ...identity(), grants: memoryGrants() },
        "memory_get",
        {
          ids: [asked.moved.id],
        },
      ),
    ).not.toMatchObject({ memories: [{ status: "active" }] });
  });

  it("finishes a move cut short after publishing, on the agent's next recall", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const own = await save(store, mira);
    const asked = (await store.tool(mira, "memory_move", {
      id: own.id,
      to: "everyone",
      reason: "share",
    })) as { moved: { id: string } };
    const cut = vi
      .spyOn(
        Store.prototype as unknown as { finishMove(): unknown },
        "finishMove",
      )
      .mockImplementationOnce(() => {
        throw new Error("crash after publishing");
      });
    expect(() => approve(store, mira, asked.moved.id)).toThrow("crash");
    cut.mockRestore();
    store.close();
    store = new Store(path);
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({ memories: [{ status: "active" }] });
    // Weeks later, on a turn that would match the original's text.
    vi.useFakeTimers({ now: Date.now() + 30 * 86_400_000, toFake: ["Date"] });
    const recovery = await store.recall(
      { ...mira, turnId: randomUUID() },
      "second canary validation",
      "",
    );
    vi.useRealTimers();
    expect(recovery.injected.map(({ id }) => id)).not.toContain(own.id);
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({
      memories: [{ status: "obsolete", superseded_by: asked.moved.id }],
    });
    expect(
      store.revisions({ ...mira, operator: true }, own.id)[0],
    ).toMatchObject({ provenance: { author: mira.agentId } });
  });

  it("never carries a private pin or weight into a shared request", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    for (const copy of [true, false]) {
      const own = await save(store, mira, {
        ...entry,
        content: `Use canary ${copy ? "seven" : "eight"} for validation.`,
      });
      await store.tool(mira, "memory_update", {
        id: own.id,
        expected_rev: 1,
        patch: { pinned: true, importance: 1 },
        change_note: "boost",
      });
      expect(
        await store.tool(mira, "memory_move", {
          id: own.id,
          to: "everyone",
          copy,
          reason: "share",
        }),
      ).toMatchObject({ moved: { pinned: false, importance: 0.5 } });
    }
  });

  it("moves after an approved copy without asking again", async () => {
    const mira: Identity = { ...identity(), grants: memoryGrants() };
    const own = await save(store, mira);
    const copy = (await store.tool(mira, "memory_move", {
      id: own.id,
      to: "everyone",
      copy: true,
      reason: "share",
    })) as { moved: { id: string } };
    approve(store, mira, copy.moved.id);
    expect(
      await store.tool(mira, "memory_move", {
        id: own.id,
        to: "everyone",
        reason: "move it now",
      }),
    ).toMatchObject({
      moved: { id: copy.moved.id },
      unchanged: true,
      retired: own.id,
    });
    expect(
      await store.tool(mira, "memory_get", { ids: [own.id] }),
    ).toMatchObject({
      memories: [{ status: "obsolete", superseded_by: copy.moved.id }],
    });
  });

  it("asks a project chat to mark a shared save global, and clears approval on any text change", async () => {
    const who: Identity = {
      ...identity(),
      grants: memoryGrants(),
      project: randomUUID(),
    };
    const shared = { ...entry, scope: "everyone" };
    expect(await store.tool(who, "memory_save", shared)).toEqual({
      saved: null,
      refused: "project_limited",
    });
    const saved = await save(store, who, { ...shared, global: true });
    expect(saved).toMatchObject({ scope: "everyone" });
    expect(saved.project).toBeUndefined();
    const operator: Identity = { ...who, operator: true, project: undefined };
    store.shareable(operator, saved.id, true);
    expect(
      await store.tool(operator, "memory_update", {
        id: saved.id,
        expected_rev: 2,
        patch: { title: "A retitled canary" },
        change_note: "retitle",
      }),
    ).toMatchObject({ updated: { shareable: false } });
  });

  it("reuses an earlier copy only for the same revision and visibility", async () => {
    const who: Identity = { ...identity(), grants: memoryGrants() };
    const original = await save(store, who);
    const share = (args: object) =>
      store.tool(who, "memory_move", {
        id: original.id,
        to: "everyone",
        reason: "share",
        ...args,
      }) as Promise<{ moved: { id: string; content: string } | null }>;
    const copy = (await share({ copy: true })).moved!;
    // The original is corrected after the copy: the move carries the
    // correction instead of retiring it in favour of the stale copy.
    await store.tool(who, "memory_update", {
      id: original.id,
      expected_rev: 1,
      patch: { content: "Use a third canary for validation." },
      change_note: "Corrected",
    });
    const moved = (await share({})).moved!;
    expect(moved.id).not.toBe(copy.id);
    expect(moved.content).toBe("Use a third canary for validation.");
    // A copy edited in its new store is not reused either: the move keeps
    // the original's text.
    const later: Identity = { ...who, turnId: randomUUID() };
    const second = await save(store, later, {
      ...entry,
      title: "Blue canary",
      content: "Use the blue canary.",
    });
    const blue = (await store.tool(later, "memory_move", {
      id: second.id,
      to: "everyone",
      copy: true,
      reason: "share",
    })) as { moved: { id: string } };
    await store.tool(later, "memory_update", {
      id: blue.moved.id,
      expected_rev: 1,
      patch: { content: "Use the green canary." },
      change_note: "Edited the copy",
    });
    expect(
      await store.tool(later, "memory_move", {
        id: second.id,
        to: "everyone",
        reason: "move it",
      }),
    ).toMatchObject({
      moved: { content: "Use the blue canary." },
      pending: true,
    });
    // A global copy is not reused for a move limited to one project.
    expect(approve(store, who, moved.id)).toMatchObject({ state: "approved" });
    const operator: Identity = { ...who, operator: true };
    const global = (await store.tool(operator, "memory_move", {
      id: moved.id,
      to: "private",
      global: true,
      copy: true,
      reason: "keep a private copy",
    })) as { moved: { id: string } };
    const limited = await store.tool(
      { ...operator, project: randomUUID() },
      "memory_move",
      { id: moved.id, to: "private", global: false, reason: "one project" },
    );
    expect(limited).toMatchObject({ moved: null, refused: "duplicate" });
    expect(
      await store.tool(operator, "memory_get", { ids: [moved.id] }),
    ).toMatchObject({ memories: [{ status: "active" }] });
    expect(global.moved.id).toBeDefined();
  });

  it("counts moves to a shared store against the save quota, once each", async () => {
    const who: Identity = { ...identity(), grants: memoryGrants() };
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push(
        (
          await save(store, who, {
            ...entry,
            title: `Quota entry ${i}`,
            content: `Quota entry number ${i} for this turn.`,
          })
        ).id,
      );
    const move = (id: string, copy = false) =>
      store.tool(who, "memory_move", {
        id,
        to: "everyone",
        copy,
        reason: "share",
      });
    // The fifth write of the turn; repeating the copy does not count again.
    expect(await move(ids[0]!, true)).toMatchObject({
      moved: { scope: "everyone" },
    });
    expect(await move(ids[0]!, true)).toMatchObject({ unchanged: true });
    // A move of the same text while the copy waits is a duplicate.
    expect(await move(ids[0]!)).toMatchObject({ refused: "duplicate" });
    expect(await move(ids[1]!)).toEqual({
      moved: null,
      refused: "rate_limited",
    });
  });

  it("lets only the owner move a private memory, and only from a user turn", async () => {
    const owner: Identity = { ...identity(), grants: memoryGrants() };
    const other: Identity = { ...identity(), grants: memoryGrants() };
    const mine = await save(store, owner);
    const move = (who: Identity, args: object) =>
      store.tool(who, "memory_move", { reason: "test", ...args });
    // Another agent can't reach it, even with the same grants.
    expect(await move(other, { id: mine.id, to: "everyone" })).toEqual({
      moved: null,
      refused: "scope_denied",
    });
    // A delegated identity never reaches the private store.
    expect(
      await move(
        { ...owner, delegated: true },
        { id: mine.id, to: "everyone" },
      ),
    ).toEqual({ moved: null, refused: "scope_denied" });
    // A read-only grant or an ungranted scope is no target.
    expect(
      await move(
        { ...owner, grants: [{ scope: "everyone", write: false }] },
        { id: mine.id, to: "everyone" },
      ),
    ).toEqual({ moved: null, refused: "scope_denied" });
    expect(await move(owner, { id: mine.id, to: "team" })).toEqual({
      moved: null,
      refused: "scope_denied",
    });
    // Scheduled and untrusted turns don't get the tool; a scheduled turn
    // can't save to a shared scope either.
    for (const origin of ["system", "untrusted"] as const)
      await expect(
        move({ ...owner, origin }, { id: mine.id, to: "everyone" }),
      ).rejects.toThrow("unavailable");
    expect(
      await store.tool({ ...owner, origin: "system" }, "memory_save", {
        ...entry,
        title: "Scheduled share",
        content: "A scheduled turn tries to share this.",
        scope: "everyone",
      }),
    ).toEqual({ saved: null, refused: "scope_denied" });
    // An agent can't move a shared memory, even with a write grant.
    const shared = (
      (await move(owner, { id: mine.id, to: "everyone" })) as {
        moved: { id: string };
      }
    ).moved;
    expect(await move(other, { id: shared.id, to: "private" })).toEqual({
      moved: null,
      refused: "scope_denied",
    });
    // Nor can the operator before the user approved the request.
    expect(
      await move(
        { ...other, operator: true },
        { id: shared.id, to: "private", global: true },
      ),
    ).toEqual({ moved: null, refused: "not_active" });
    approve(store, owner, shared.id);
    expect(await move(other, { id: shared.id, to: "private" })).toEqual({
      moved: null,
      refused: "scope_denied",
    });
    // The operator can move it into one agent's private store.
    const back = await move(
      { ...other, operator: true },
      { id: shared.id, to: "private", global: true },
    );
    expect(back).toMatchObject({ moved: { scope: "private" } });
    const id = (back as { moved: { id: string } }).moved.id;
    expect(await store.tool(other, "memory_get", { ids: [id] })).toMatchObject({
      memories: [{ id }],
    });
    expect(await store.tool(owner, "memory_get", { ids: [id] })).toEqual({
      memories: [],
    });
    // The shared original is retired, not revoked: agents with access to the
    // scope can still read it as obsolete, though recall and search skip it.
    expect(
      await store.tool(owner, "memory_get", { ids: [shared.id] }),
    ).toMatchObject({
      memories: [{ id: shared.id, status: "obsolete", superseded_by: id }],
    });
    expect(
      await store.tool(owner, "memory_search", { query: entry.content }),
    ).toMatchObject({ hits: [] });
  });

  it("checks duplicates against the visibility the move asks for", async () => {
    const owner: Identity = {
      ...identity(),
      grants: memoryGrants(),
      project: randomUUID(),
    };
    const operator: Identity = { ...owner, operator: true, project: undefined };
    const shared = await save(store, owner, {
      ...entry,
      scope: "everyone",
      global: true,
    });
    approve(store, owner, shared.id);
    // An identical private memory limited to one project.
    await save(store, owner, { ...entry, allow_duplicate: true });
    // It does not cover every project, so a global move goes ahead.
    expect(
      await store.tool(operator, "memory_move", {
        id: shared.id,
        to: "private",
        global: true,
        reason: "keep it private",
      }),
    ).toMatchObject({ moved: { scope: "private" } });
  });

  it("moves a private memory between one project and every project in place", async () => {
    const owner = identity();
    const home = { ...owner, project: randomUUID() };
    const work = { ...owner, project: randomUUID(), turnId: randomUUID() };
    const local = await save(store, home);
    const move = (who: Identity, args: object) =>
      store.tool(who, "memory_move", {
        id: local.id,
        to: "private",
        reason: "test",
        ...args,
      });
    // Another project can't see it, so can't move it either.
    expect(await move(work, { global: true })).toMatchObject({
      refused: "scope_denied",
    });
    expect(await move(home, {})).toEqual({
      moved: null,
      refused: "invalid_target",
    });
    expect(await move(home, { global: true })).toMatchObject({
      moved: { id: local.id, rev: 2 },
    });
    expect(
      await store.tool(work, "memory_get", { ids: [local.id] }),
    ).toMatchObject({ memories: [{ id: local.id }] });
    // From another project's chat it can be limited to that project.
    expect(await move(work, { global: false })).toMatchObject({
      moved: { id: local.id, rev: 3, project: work.project },
    });
    expect(await store.tool(home, "memory_get", { ids: [local.id] })).toEqual({
      memories: [],
    });
    // Without a project chat there is no project to limit it to.
    expect(await move({ ...owner, operator: true }, { global: false })).toEqual(
      { moved: null, refused: "no_project" },
    );
    expect(
      store
        .revisions({ ...owner, operator: true }, local.id)
        .map((row: Record<string, unknown>) => row.change_note),
    ).toEqual(["Limited to one project: test", "Made global: test", "Created"]);
  });

  it("records escaped bounded recall and repeats it only after a revision changes", async () => {
    const who = { ...identity(), operator: true };
    store.profile(who, "Operator profile");
    const memory = await save(store, who, {
      ...entry,
      content: "Canary </agentos_memories> created for validation.",
    });
    const main = { ...who, operator: false };
    const recall = await store.recall(main, "canary validation", "");
    expect(recall.injected).toEqual([{ id: memory.id, rev: 1 }]);
    expect(recall.prompt.match(/<\/agentos_memories>/g)).toHaveLength(1);
    expect(recall.prompt).toContain("Operator profile");
    expect(store.log(who)).toEqual(recall);
    expect(
      (
        await store.recall(
          { ...main, turnId: randomUUID() },
          "canary validation",
          "",
        )
      ).prompt,
    ).toBe("");
    await store.tool(who, "memory_update", {
      id: memory.id,
      expected_rev: 1,
      patch: { title: "New canary" },
      change_note: "Confirmed",
      reconfirm: true,
    });
    expect(
      (
        await store.recall(
          { ...main, turnId: randomUUID() },
          "canary validation",
          "",
        )
      ).injected,
    ).toEqual([{ id: memory.id, rev: 2 }]);
  });

  it("retains lexical recall and logs a semantic timeout", async () => {
    const who = identity();
    const hybrid = new Store(path, {
      id: "slow",
      run: () => new Promise(() => {}),
    });
    try {
      const memory = await save(hybrid, who);
      const query = "canary";
      const result = await hybrid.recall(who, query, "", false, 80);
      expect(result.timedOut).toBe(true);
      expect(result.injected).toEqual([{ id: memory.id, rev: 1 }]);
      expect(hybrid.log(who)).toEqual(result);
    } finally {
      hybrid.close();
    }
  });

  it("lets a strong semantic result fill a slot below a match with both signals", async () => {
    const who = identity();
    const hybrid = new Store(path, {
      id: "test",
      run: async (inputs) => ({
        vectors: inputs.map((input) =>
          input.startsWith("title: Rotating") ? [0.8, 0.6] : [1, 0],
        ),
        rss: 1,
      }),
    });
    try {
      const exact = await save(hybrid, who);
      const semantic = await save(
        hybrid,
        { ...who, turnId: randomUUID() },
        {
          title: "Circuit breaker",
          content: "Monitor retry spikes.",
          kind: "fact",
        },
      );
      await hybrid.tool(who, "memory_update", {
        id: semantic.id,
        expected_rev: 1,
        patch: { importance: 1 },
        change_note: "test",
      });
      const result = await hybrid.recall(who, "canary", "");
      expect(result.injected.map(({ id }) => id)).toEqual([
        exact.id,
        semantic.id,
      ]);
    } finally {
      hybrid.close();
    }
  });

  it("needs two shared terms or semantic support before injecting", async () => {
    const who = identity();
    const memory = await save(store, who);
    // One shared topic word out of several is too weak without vectors.
    expect(
      (await store.recall(who, "canary birds sing loudly", "", true)).injected,
    ).toEqual([]);
    // Function words never count as lexical evidence.
    expect((await store.recall(who, "about these", "", true)).injected).toEqual(
      [],
    );
    expect(
      (
        await store.recall(
          { ...who, turnId: randomUUID() },
          "canary validation steps",
          "",
          true,
        )
      ).injected,
    ).toEqual([{ id: memory.id, rev: 1 }]);
    const vectors = (cosine: number) =>
      new Store(path, {
        id: "cosine-" + cosine,
        run: async (inputs) => ({
          vectors: inputs.map((input) =>
            input.startsWith("task:")
              ? [1, 0]
              : [cosine, Math.sqrt(1 - cosine ** 2)],
          ),
          rss: 1,
        }),
      });
    for (const [cosine, query, injected] of [
      [0.4, "canary birds sing loudly", false],
      [0.55, "canary birds sing loudly", true],
      [0.55, "unrelated vocabulary", false],
      [0.65, "unrelated vocabulary", true],
    ] as const) {
      const hybrid = vectors(cosine);
      try {
        const result = await hybrid.recall(
          { ...who, turnId: randomUUID(), session: randomUUID() },
          query,
          "",
        );
        expect(result.injected.length > 0).toBe(injected);
      } finally {
        hybrid.close();
      }
    }
  });

  it("updates vectors by revision and finds a semantic-only result", async () => {
    const who = identity();
    const model = {
      id: "test-embedder",
      run: vi.fn(async (inputs: string[]) => ({
        vectors: inputs.map(() => [1, 0]),
        rss: 1,
      })),
    };
    const hybrid = new Store(path, model);
    try {
      const memory = await save(hybrid, who);
      const result = await hybrid.recall(who, "unrelated vocabulary", "");
      expect(result.candidates).toMatchObject([{ id: memory.id, semantic: 1 }]);
      expect(result.injected).toEqual([{ id: memory.id, rev: 1 }]);
      await hybrid.tool(who, "memory_update", {
        id: memory.id,
        expected_rev: 1,
        patch: { title: "Changed" },
        change_note: "test",
      });
      await hybrid.tool(who, "memory_search", {
        query: "unrelated vocabulary",
      });
      expect(model.run.mock.lastCall?.[0]).toContain(
        "title: Changed | text: " + entry.content,
      );
    } finally {
      hybrid.close();
    }
  });

  it("does not expose history on untrusted turns or include opted-out or private text", async () => {
    const who = identity();
    const history = storedHistory(path, [
      {
        turnId: who.turnId,
        prompt: "canary <private>hidden-note</private>",
        text: "done",
        sentAt: 100,
        repliedAt: 101,
        activities: [],
      },
      {
        turnId: randomUUID(),
        prompt: "canary opt-out",
        text: "done",
        sentAt: 102,
        repliedAt: 103,
        activities: [],
        noMemory: true as const,
      },
    ]);
    const tools = memoryFamily({ call: vi.fn() }, history);
    expect(
      await tools.call(turn(who), "history_search", {
        query: "canary",
        kinds: ["message"],
      }),
    ).toMatchObject({ hits: [{ snippet: "canary [private]" }] });
    // Private text matches nothing, though the stored row holds it.
    expect(
      await tools.call(turn(who), "history_search", {
        query: "hidden note",
        kinds: ["message"],
      }),
    ).toEqual({ hits: [] });
    expect(
      await tools.call(turn(who), "history_get", {
        source: "message:" + who.turnId + ":user",
      }),
    ).toMatchObject({ entry: { content: "canary [private]" } });
    // A malformed message ID finds nothing; it is never sent on.
    expect(
      await tools.call(turn(who), "history_get", {
        source: "message:" + "a".repeat(36) + ":user",
      }),
    ).toEqual({ entry: null });
    await expect(
      tools.call(turn({ ...who, origin: "untrusted" }), "history_get", {
        source: "message:" + who.turnId + ":user",
      }),
    ).rejects.toThrow();
  });

  it("does not dedupe recall that expired behind another worker operation", async () => {
    const output = join(path, "out");
    mkdirSync(join(output, "memory"), { recursive: true });
    copyFileSync(
      resolve("out/memory/worker.js"),
      join(output, "memory/worker.js"),
    );
    const helper = join(output, "memory/inference.js");
    writeFileSync(
      helper,
      `
      process.on("message", (input) => setTimeout(() => {
        process.send({ vectors: input.map(() => [1, 0]), rss: 1 });
      }, 550));
    `,
    );
    vi.stubEnv("AGENTOS_EMBED_MODEL", helper);
    const worker = memoryService(output, path);
    const who = identity();
    try {
      const memory = await save(store, who);
      const slow = worker.call({
        kind: "tool",
        who,
        name: "memory_search",
        args: { query: "canary" },
      });
      const recall = await worker.recall(who, "canary", "");
      expect(recall).toMatchObject({
        skipped: "deadline",
        injected: [],
        prompt: "",
      });
      await slow;
      expect(await worker.call({ kind: "log", who })).toBeNull();
      await worker.call({ kind: "log", who, value: recall });
      expect(store.log(who)).toEqual(recall);
      const next = await worker.recall(
        { ...who, turnId: randomUUID() },
        "canary",
        "",
      );
      expect(next.injected).toEqual([{ id: memory.id, rev: 1 }]);
      expect(store.log(who)).toEqual(recall);
    } finally {
      await worker.stop();
      vi.unstubAllEnvs();
    }
  });

  it("persists and removes owner data through the bundled worker", async () => {
    const who = identity();
    const worker = memoryService(resolve("out"), path);
    try {
      const result = await worker.call<{ saved: { id: string } }>({
        kind: "tool",
        who,
        name: "memory_save",
        args: entry,
      });
      expect((await worker.recall(who, "canary", ""))?.injected).toMatchObject([
        { id: result.saved.id },
      ]);
      await worker.call({ kind: "remove", agentId: who.agentId });
      expect(
        await worker.call({
          kind: "tool",
          who,
          name: "memory_get",
          args: { ids: [result.saved.id] },
        }),
      ).toEqual({ memories: [] });
    } finally {
      await worker.stop();
    }
  });
});
