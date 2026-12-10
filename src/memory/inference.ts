import { pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

// Retained native memory grows by about 1.1 MB per token of the longest input
// seen, so the context caps that. Memories are atomic and short; longer ones
// are truncated for the vector and stay fully searchable through FTS5.
const contextSize = 256;
// Each evaluation leaves native buffers behind JS wrappers that V8 does not
// count as heap pressure. Without a collection after each input, warm RSS
// climbs by several hundred MB before V8 collects them.
setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as (options: { type: "minor" }) => void;
type Context = {
  model: { tokenize(input: string): number[] };
  getEmbeddingFor(input: number[]): Promise<{ vector: readonly number[] }>;
};
let context: Promise<Context> | undefined;
async function load(): Promise<Context> {
  const installed = process.env.AGENTOS_LLAMA_MODULE;
  const specifier = installed
    ? pathToFileURL(installed).href
    : "node-llama-cpp";
  const { getLlama } = (await import(specifier)) as {
    getLlama(options: { gpu: "auto" | false; build: "never" }): Promise<{
      loadModel(options: {
        modelPath: string;
        useMmap: boolean;
        useMlock: boolean;
        gpuLayers?: number;
      }): Promise<{
        createEmbeddingContext(options: {
          threads: number;
          batchSize: number;
          contextSize: number;
        }): Promise<Context>;
      }>;
    }>;
  };
  const cpu = process.env.AGENTOS_EMBED_CPU === "1";
  const llama = await getLlama({ gpu: cpu ? false : "auto", build: "never" });
  const modelPath = process.argv[2];
  if (!modelPath) throw new Error("Missing embedding model");
  const model = await llama.loadModel({
    modelPath,
    useMmap: true,
    useMlock: false,
    ...(cpu && { gpuLayers: 0 }),
  });
  return model.createEmbeddingContext({
    threads: 4,
    contextSize,
    batchSize: contextSize,
  });
}
process.on("message", async (input: unknown) => {
  try {
    if (
      !Array.isArray(input) ||
      input.length > 17 ||
      !input.every((x) => typeof x === "string")
    )
      throw new Error();
    const embedding = await (context ??= load());
    const vectors = [];
    for (const text of input) {
      vectors.push(
        Array.from(
          (
            await embedding.getEmbeddingFor(
              embedding.model
                .tokenize(text.slice(0, 2000))
                .slice(0, contextSize - 2),
            )
          ).vector,
        ),
      );
      collect({ type: "minor" });
    }
    process.send?.({ vectors, rss: process.memoryUsage.rss() });
  } catch {
    process.send?.(null);
  }
});
process.on("disconnect", () => process.exit(0));
