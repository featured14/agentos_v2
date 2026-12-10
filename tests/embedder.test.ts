import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { embedder } from "../src/memory/embedder";

const entry = resolve("tests/fixtures/memory-embedder.cjs");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("unloads an idle helper and starts a fresh one on demand", async () => {
  vi.stubEnv("AGENTOS_EMBED_MODEL", entry);
  const model = embedder(entry, 20)!;
  try {
    const pid = (await model.run(["ok"]))!.vectors[0]![0]!;
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
    expect((await model.run(["ok"]))!.vectors[0]![0]!).not.toBe(pid);
  } finally {
    model.close();
  }
});

it.each([
  ["rss", "RSS guard"],
  ["hang", "timeout"],
  ["crash", "child failure"],
])(
  "falls back after %s and recovers after the logged cooldown",
  async (input, reason) => {
    vi.stubEnv("AGENTOS_EMBED_MODEL", entry);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const model = embedder(entry, 120_000, true, {
      timeoutMs: 500,
      retryMs: 100,
    })!;
    try {
      expect(await model.run([input])).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(await model.run(["ok"])).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 110));
      expect(await model.run(["ok"])).toMatchObject({ rss: 1 });
    } finally {
      model.close();
    }
  },
);
