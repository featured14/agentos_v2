import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { findExecutable, searchPaths } from "../main/runtime-checks";
import { command } from "../runtimes/process";
import { geminiReadings } from "./readings";

export async function readGeminiUsage() {
  const bin = await findExecutable("agy");
  if (!bin) return;
  const cwd = await mkdtemp(join(tmpdir(), "agentos-gemini-quota-"));
  try {
    const { output, code } = await command(
      bin,
      ["-p", "/usage", "--output-format", "json", "--print-timeout", "8s"],
      {
        cwd,
        timeout: 10_000,
        env: { HOME: homedir(), PATH: searchPaths().join(":") },
      },
    );
    return code === 0
      ? geminiReadings(JSON.parse(output), Date.now())
      : undefined;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
