import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { statusLabels, type TaskFeed } from "../shared/tasks";
import { transaction } from "../storage/migrations";
import { queryTerms, safeText } from "./protocol";
import type { Embed } from "./store";

/**
 * The agent's task board, indexed for recall in the agent's own private
 * memory store (so no other agent's store ever holds it). The kernel feeds
 * changed tasks from storage; the board itself stays in the Tasks store.
 * Recall reads only the tasks of the chat's project, and none while that
 * project is archived.
 */
export const taskIndexMigration = `
  CREATE TABLE memory_tasks (
    task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, hash TEXT NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data))
  ) STRICT;
  CREATE INDEX memory_tasks_project ON memory_tasks(project_id);
  CREATE VIRTUAL TABLE memory_task_fts USING fts5(task_id UNINDEXED,title,body,tokenize='porter unicode61');
  CREATE TABLE memory_task_vectors (
    task_id TEXT PRIMARY KEY REFERENCES memory_tasks(task_id), hash TEXT NOT NULL,
    embedder TEXT NOT NULL, dims INTEGER NOT NULL, vector BLOB NOT NULL
  ) STRICT;
  CREATE TABLE memory_task_projects (project_id TEXT PRIMARY KEY, archived INTEGER NOT NULL) STRICT;
  CREATE TABLE memory_task_sync (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), since INTEGER NOT NULL, after TEXT NOT NULL
  ) STRICT;
`;

/** What recall shows of one task. */
export type TaskEntry = {
  number: number;
  title: string;
  status: string;
  description: string;
  /** Why it was rejected, newest last. */
  wontDo: string[];
  /** The newest comments (findings, decisions), newest last. */
  comments: string[];
  updated: number;
};

/** Where the kernel's next feed request starts. */
export function taskCursor(db: DatabaseSync) {
  const row = db.prepare("SELECT since,after FROM memory_task_sync").get();
  return row
    ? { since: Number(row.since), after: String(row.after) || undefined }
    : { since: 0 };
}

const words = (text: string, count: number) =>
  text.split(/\s+/).filter(Boolean).slice(0, count).join(" ");
const embedText = (entry: TaskEntry) =>
  "title: " +
  entry.title +
  " | text: " +
  [entry.description, ...entry.wontDo, ...entry.comments].join(" ");

/** Stores one feed page: changed tasks replace their entries, and the
 *  project states replace the old ones. Text is redacted before it is
 *  stored, so no secret reaches the index or a prompt. */
export async function indexTasks(
  db: DatabaseSync,
  feed: TaskFeed,
  embed?: Embed,
) {
  const changed: { id: string; hash: string; entry: TaskEntry }[] = [];
  transaction(db, () => {
    db.prepare("DELETE FROM memory_task_projects").run();
    for (const project of feed.projects)
      db.prepare("INSERT INTO memory_task_projects VALUES(?,?)").run(
        project.id,
        project.archived ? 1 : 0,
      );
    for (const task of feed.tasks) {
      const entry: TaskEntry = {
        number: task.number,
        title: safeText(task.title),
        status: task.status,
        description: safeText(task.description),
        wontDo: task.thread
          .filter((c) => c.kind === "wont_do_reason")
          .map((c) => safeText(c.body)),
        comments: task.thread
          .filter((c) => c.kind === "comment")
          .slice(-20)
          .map((c) => safeText(c.body)),
        updated: task.updatedAt,
      };
      const data = JSON.stringify(entry);
      const hash = createHash("sha256")
        .update(task.projectId + data)
        .digest("hex");
      const old = db
        .prepare("SELECT hash FROM memory_tasks WHERE task_id=?")
        .get(task.id);
      if (old?.hash === hash) continue;
      db.prepare("DELETE FROM memory_task_vectors WHERE task_id=?").run(
        task.id,
      );
      db.prepare("INSERT OR REPLACE INTO memory_tasks VALUES(?,?,?,?)").run(
        task.id,
        task.projectId,
        hash,
        data,
      );
      db.prepare("DELETE FROM memory_task_fts WHERE task_id=?").run(task.id);
      db.prepare("INSERT INTO memory_task_fts VALUES(?,?,?)").run(
        task.id,
        entry.title,
        [
          statusLabels[task.status],
          entry.description,
          ...entry.wontDo,
          ...entry.comments,
        ].join("\n"),
      );
      changed.push({ id: task.id, hash, entry });
    }
    const last = feed.tasks.at(-1);
    if (last)
      db.prepare("INSERT OR REPLACE INTO memory_task_sync VALUES(1,?,?)").run(
        last.updatedAt,
        last.id,
      );
  });
  // Vectors for what changed, a few at a time; recall embeds the rest.
  if (embed && changed.length)
    await storeVectors(db, embed, changed.slice(0, 16));
  return { indexed: changed.length };
}

async function storeVectors(
  db: DatabaseSync,
  embed: Embed,
  rows: { id: string; hash: string; entry: TaskEntry }[],
  query?: string,
) {
  const result = await embed
    .run([...(query ? [query] : []), ...rows.map((r) => embedText(r.entry))])
    .catch(() => undefined);
  if (!result) return;
  const vectors = result.vectors.slice(query ? 1 : 0);
  transaction(db, () => {
    rows.forEach((row, i) => {
      const vector = vectors[i];
      // The entry may have changed while the embedder ran.
      if (
        !vector?.length ||
        db.prepare("SELECT hash FROM memory_tasks WHERE task_id=?").get(row.id)
          ?.hash !== row.hash
      )
        return;
      db.prepare(
        "INSERT OR REPLACE INTO memory_task_vectors VALUES(?,?,?,?,?)",
      ).run(
        row.id,
        row.hash,
        embed.id,
        vector.length,
        Buffer.from(Float32Array.from(vector).buffer),
      );
    });
  });
  return query ? result.vectors[0] : undefined;
}

export type TaskCandidate = {
  id: string;
  hash: string;
  entry: TaskEntry;
  score: number;
  keyword?: number;
  terms?: number;
  semantic?: number;
};

/** Tasks of `project` that match the query, best first. Nothing for a turn
 *  without a project, or while the project is archived or unknown. */
export async function searchTasks(
  db: DatabaseSync,
  project: string | undefined,
  query: string,
  embed: Embed | undefined,
  similarity: (a: number[], b: number[]) => number,
  deadline: number,
): Promise<TaskCandidate[]> {
  if (!project) return [];
  const state = db
    .prepare("SELECT archived FROM memory_task_projects WHERE project_id=?")
    .get(project);
  if (!state || state.archived !== 0) return [];
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const rows = new Map(
    db
      .prepare("SELECT task_id,hash,data FROM memory_tasks WHERE project_id=?")
      .all(project)
      .map((row) => [
        String(row.task_id),
        {
          id: String(row.task_id),
          hash: String(row.hash),
          entry: JSON.parse(String(row.data)) as TaskEntry,
        },
      ]),
  );
  if (!rows.size) return [];
  const keywords = db
    .prepare(
      "SELECT task_id FROM memory_task_fts WHERE memory_task_fts MATCH ? ORDER BY bm25(memory_task_fts,0,4,1)",
    )
    .all(terms.map((term) => '"' + term + '"').join(" OR "))
    .map((row) => String(row.task_id))
    .filter((id) => rows.has(id))
    .slice(0, 40);
  const matches = new Map<string, number>();
  if (keywords.length)
    for (const term of terms)
      for (const row of db
        .prepare(
          "SELECT task_id FROM memory_task_fts WHERE memory_task_fts MATCH ?",
        )
        .all('"' + term + '"')) {
        const id = String(row.task_id);
        if (rows.has(id)) matches.set(id, (matches.get(id) ?? 0) + 1);
      }
  const semantic = new Map<string, number>();
  if (embed && performance.now() < deadline) {
    const cached = new Map(
      db
        .prepare(
          `SELECT v.task_id,v.hash,v.vector FROM memory_task_vectors v
          JOIN memory_tasks t ON t.task_id=v.task_id
          WHERE t.project_id=? AND v.embedder=?`,
        )
        .all(project, embed.id)
        .map((row) => [String(row.task_id), row]),
    );
    const missing = [...rows.values()]
      .filter((row) => cached.get(row.id)?.hash !== row.hash)
      .slice(0, 8);
    const remaining = deadline - performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const queryVector = await Promise.race([
      storeVectors(db, embed, missing, "task: search result | query: " + query),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), remaining);
      }),
    ]).finally(() => clearTimeout(timer));
    if (queryVector?.length && performance.now() < deadline)
      for (const row of db
        .prepare(
          `SELECT v.task_id,v.hash,v.vector FROM memory_task_vectors v
          JOIN memory_tasks t ON t.task_id=v.task_id AND t.hash=v.hash
          WHERE t.project_id=? AND v.embedder=?`,
        )
        .all(project, embed.id)) {
        const blob = row.vector;
        if (!(blob instanceof Uint8Array)) continue;
        const vector = Array.from(
          new Float32Array(Uint8Array.from(blob).buffer),
        );
        semantic.set(String(row.task_id), similarity(queryVector, vector));
      }
  }
  // Cosines below the support floor are noise and get no rank (as in
  // memory search).
  const ranked = [...semantic]
    .filter(([, score]) => score >= 0.5)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 40);
  const candidates: TaskCandidate[] = [];
  for (const row of rows.values()) {
    const lex = keywords.indexOf(row.id);
    const vec = ranked.indexOf(row.id);
    if (lex < 0 && vec < 0) continue;
    candidates.push({
      ...row,
      score: (lex < 0 ? 0 : 1 / (60 + lex)) + (vec < 0 ? 0 : 1 / (60 + vec)),
      keyword: lex < 0 ? undefined : lex + 1,
      terms: matches.get(row.id),
      semantic: semantic.get(row.id),
    });
  }
  return candidates.sort(
    (a, b) => b.score - a.score || b.entry.updated - a.entry.updated,
  );
}

/** A task as recall injects it: short, with a Won't Do reason in full. */
export function taskItem({ entry }: TaskCandidate) {
  return {
    task: entry.number,
    title: entry.title,
    status: entry.status,
    excerpt: words(entry.description, 60),
    ...(entry.status === "wont_do" &&
      entry.wontDo.length && {
        wont_do_reason: words(entry.wontDo.at(-1)!, 120),
      }),
    ...(entry.comments.length && {
      latest_comment: words(entry.comments.at(-1)!, 40),
    }),
  };
}
