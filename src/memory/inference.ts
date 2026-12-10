import { pathToFileURL } from "node:url";

type Context = {
  getEmbeddingFor(input: string): Promise<{ vector: readonly number[] }>;
};
let context: Promise<Context> | undefined;
async function load(): Promise<Context> {
  const installed = process.env.AGENTOS_LLAMA_MODULE;
  const specifier = installed
    ? pathToFileURL(installed).href
    : "node-llama-cpp";
  const { getLlama } = (await import(specifier)) as {
    getLlama(options: { gpu: "auto"; build: "never" }): Promise<{
      loadModel(options: { modelPath: string }): Promise<{
        createEmbeddingContext(options: {
          threads: number;
          contextSize: number;
        }): Promise<Context>;
      }>;
    }>;
  };
  const llama = await getLlama({ gpu: "auto", build: "never" });
  const modelPath = process.argv[2];
  if (!modelPath) throw new Error("Missing embedding model");
  const model = await llama.loadModel({ modelPath });
  return model.createEmbeddingContext({ threads: 4, contextSize: 1024 });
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
    for (const text of input)
      vectors.push(
        Array.from(
          (await embedding.getEmbeddingFor(text.slice(0, 2000))).vector,
        ),
      );
    process.send?.({ vectors, rss: process.memoryUsage.rss() });
  } catch {
    process.send?.(null);
  }
});
process.on("disconnect", () => process.exit(0));
