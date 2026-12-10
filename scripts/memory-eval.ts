import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { z } from "zod";
import { schemas, type Identity } from "../src/memory/protocol";
import { Store } from "../src/memory/store";
import { embedder } from "../src/memory/embedder";

async function main() {
  const lexical = process.argv.includes("--fts");
  const cpu =
    process.argv.includes("--cpu") || process.env.AGENTOS_EMBED_CPU === "1";
  const file =
    process.argv.slice(2).find((arg) => !arg.startsWith("--")) ??
    "eval/memory-gold.json";
  const gold = z
    .strictObject({
      memories: z.record(z.string(), schemas.memory_save),
      queries: z
        .array(
          z.strictObject({
            query: z.string().min(1),
            prior: z.string().optional(),
            category: z.enum(["exact", "paraphrase", "no-match"]).optional(),
            expected: z.array(z.string()),
          }),
        )
        .min(1),
    })
    .parse(JSON.parse(await readFile(file, "utf8")));
  const root = await mkdtemp(join(tmpdir(), "agentos-memory-eval-"));
  const embed = lexical
    ? undefined
    : embedder(resolve("out/memory/inference.js"), undefined, cpu);
  const store = new Store(root, embed);
  const asker: Identity = {
    agentId: randomUUID(),
    turnId: randomUUID(),
    session: randomUUID(),
    origin: "user",
    runtime: "fixture",
    model: "fixture",
    grants: [],
  };
  const ids = new Map<string, string>();
  const timings: number[] = [];
  let matches = 0,
    expectedTotal = 0,
    injected = 0,
    irrelevant = 0,
    tokens = 0,
    timeouts = 0,
    unexpectedTurns = 0;
  try {
    for (const [label, memory] of Object.entries(gold.memories)) {
      const saved = await store.tool(
        { ...asker, turnId: randomUUID() },
        "memory_save",
        { ...memory, allow_duplicate: true },
      );
      if (!saved || !("saved" in saved) || !saved.saved)
        throw new Error("Invalid gold memory " + label);
      ids.set(label, saved.saved.id);
    }
    const labels = new Map([...ids].map(([label, id]) => [id, label]));
    const coldStart = performance.now();
    // Warm up the model and lazily populate the vector index before timed queries.
    if (embed)
      for (let i = 0; i < Math.ceil(ids.size / 16); i++)
        await store.tool(asker, "memory_search", { query: "warm index" });
    if (process.argv.includes("--require-hybrid") && !store.rss)
      throw new Error("Embedding model did not run");
    const initialEmbedderRss = store.rss;
    const warmupMs = performance.now() - coldStart;
    const cases = [];
    for (const row of gold.queries) {
      const recall = await store.recall(
        { ...asker, turnId: randomUUID(), session: randomUUID() },
        row.query,
        row.prior ?? "",
        lexical,
      );
      const expected = new Set(
        row.expected.map((label) => {
          const id = ids.get(label);
          if (!id) throw new Error("Unknown gold label " + label);
          return id;
        }),
      );
      const hits = recall.injected.filter((item) =>
        expected.has(item.id),
      ).length;
      timings.push(recall.latency);
      matches += hits;
      expectedTotal += expected.size;
      injected += recall.injected.length;
      irrelevant += recall.injected.length - hits;
      tokens += recall.tokens;
      timeouts += Number(Boolean(recall.timedOut));
      unexpectedTurns += Number(!expected.size && recall.injected.length > 0);
      cases.push({
        query: row.query,
        category: row.category,
        timedOut: Boolean(recall.timedOut),
        latencyMs: recall.latency,
        bestSemantic: Math.max(
          0,
          ...recall.candidates.map((hit) => hit.semantic ?? 0),
        ),
        expectedSemantic: recall.candidates
          .filter((hit) => expected.has(hit.id))
          .map((hit) => hit.semantic ?? null),
        matched: hits,
        expected: expected.size,
        injected: recall.injected.length,
        irrelevant: recall.injected
          .filter((item) => !expected.has(item.id))
          .map((item) => labels.get(item.id)),
      });
    }
    timings.sort((a, b) => a - b);
    console.log(
      JSON.stringify(
        {
          engine: store.rss ? "FTS5 + EmbeddingGemma" : "FTS5",
          backend: store.rss ? (cpu ? "CPU" : "auto") : null,
          queries: gold.queries.length,
          recallAt5: expectedTotal ? matches / expectedTotal : null,
          falseInjectionRate: injected ? irrelevant / injected : 0,
          unexpectedTurns,
          tokensPerTurn: tokens / gold.queries.length,
          p95Ms: timings[Math.ceil(timings.length * 0.95) - 1],
          timeouts,
          warmupMs,
          initialEmbedderRssBytes: initialEmbedderRss ?? null,
          warmEmbedderRssBytes: store.rss ?? null,
          evalNodeRssBytes: process.memoryUsage.rss(),
          cases,
        },
        null,
        2,
      ),
    );
  } finally {
    store.close();
    embed?.close();
    await rm(root, { force: true, recursive: true });
  }
}
void main();
