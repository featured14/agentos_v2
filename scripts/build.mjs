import { build } from "esbuild";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

await build({
  entryPoints: [
    "src/main/index.ts",
    "src/storage/worker.ts",
    "src/memory/worker.ts",
    "src/memory/inference.ts",
    "src/preload/index.ts",
    "src/agent/host.ts",
    "src/agent/workload.ts",
    "src/agent/burn.ts",
  ],
  outbase: "src",
  outdir: "out",
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  target: "node22",
});
await build({
  entryPoints: ["scripts/memory-eval.ts"],
  outfile: "out/memory/eval.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
});
if (process.argv.includes("--e2e")) {
  await build({
    entryPoints: ["e2e/main.ts"],
    outfile: ".test-build/e2e.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    target: "node22",
  });
  // The agent host with a node launcher instead of Seatbelt, for e2e turns
  // through the fixture CLI (AGENTOS_E2E_FAKE_CHAT).
  await build({
    entryPoints: ["tests/fixtures/agent-host.ts"],
    outfile: ".test-build/agent/host.js",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
  });
}
await build({
  entryPoints: ["src/renderer/index.tsx"],
  outfile: "out/renderer/index.js",
  bundle: true,
  jsx: "automatic",
  loader: { ".png": "file" },
  define: { "process.env.NODE_ENV": '"production"' },
  // Radix's scroll lock injects <style> elements, which the CSP blocks.
  alias: { "react-remove-scroll": "./src/renderer/lib/remove-scroll.tsx" },
});
// The memory graph (PixiJS) is its own bundle, loaded only when the Graph
// view opens.
await build({
  entryPoints: ["src/renderer/memory/graph-scene.ts"],
  outfile: "out/renderer/graph.js",
  bundle: true,
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
});
await copyFile("src/renderer/index.html", "out/renderer/index.html");
// Tailwind v4 compiles the shadcn theme and every utility class used in src/renderer.
const tailwindCli = join(
  dirname(
    createRequire(import.meta.url).resolve("@tailwindcss/cli/package.json"),
  ),
  "dist/index.mjs",
);
await promisify(execFile)(process.execPath, [
  tailwindCli,
  "--input",
  "src/renderer/shadcn.css",
  "--output",
  "out/renderer/index.css",
  "--minify",
]);

if (process.platform === "darwin") {
  await mkdir("out/core", { recursive: true });
  await promisify(execFile)("/usr/bin/xcrun", [
    "clang",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "src/native/group-members.c",
    "-o",
    "out/core/group-members",
  ]);
  await promisify(execFile)("/usr/bin/xcrun", [
    "clang",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "src/native/runtime-pty.c",
    "-o",
    "out/core/runtime-pty",
  ]);
}
// The agentos MCP stdio helper the runtime CLIs launch (portable POSIX C).
await mkdir("out/tools", { recursive: true });
await promisify(execFile)(
  process.platform === "darwin" ? "/usr/bin/xcrun" : "cc",
  [
    ...(process.platform === "darwin" ? ["clang"] : []),
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "src/native/tool-bridge.c",
    "-o",
    "out/tools/agentos-mcp",
  ],
);
