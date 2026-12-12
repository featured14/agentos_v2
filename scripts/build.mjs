import { build } from "esbuild";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { rename, rm } from "node:fs/promises";
import { replaceDir, replaceFile, tempName } from "./assets.mjs";
import { compileNative } from "./native.mjs";

await build({
  entryPoints: [
    "src/main/index.ts",
    "src/storage/worker.ts",
    "src/memory/worker.ts",
    "src/memory/inference.ts",
    "src/preload/index.ts",
    "src/agent/host.ts",
    "src/scheduler/host.ts",
    "src/runtimes/managed/host.ts",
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
  await build({
    entryPoints: ["tests/fixtures/managed-runtime/e2e-host.ts"],
    outfile: ".test-build/runtimes/managed/host.js",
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
// The circadian theme for the current time, applied by a blocking <head>
// script before the first paint (src/renderer/theme/boot.ts).
await build({
  entryPoints: ["src/renderer/theme/boot.ts"],
  outfile: "out/renderer/theme-boot.js",
  bundle: true,
  minify: true,
});
// Usage polling has its own Node entry, separate from runtime management.
await build({
  entryPoints: ["src/usage/host.ts"],
  outfile: "out/usage/host.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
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
// Copied assets are replaced atomically, so builds running at the same time
// in one checkout don't collide (see scripts/assets.mjs).
await replaceFile("src/renderer/index.html", "out/renderer/index.html");
// The bundled fonts and their OFL licences, loaded by index.css as ./fonts/*.
// Replaced, not merged, so a font removed from the sources leaves the build.
await replaceDir("src/renderer/assets/fonts", "out/renderer/fonts");
// Tailwind v4 compiles the shadcn theme and every utility class used in src/renderer.
const tailwindCli = join(
  dirname(
    createRequire(import.meta.url).resolve("@tailwindcss/cli/package.json"),
  ),
  "dist/index.mjs",
);
// Written to a temp file and renamed, like the copied assets.
const css = tempName("out/renderer/index.css");
try {
  await promisify(execFile)(process.execPath, [
    tailwindCli,
    "--input",
    "src/renderer/shadcn.css",
    "--output",
    css,
    "--minify",
  ]);
  await rename(css, "out/renderer/index.css");
} finally {
  await rm(css, { force: true });
}

// Native helpers: recompiled by every build and replaced atomically
// (see scripts/native.mjs).
const native = (source, output) =>
  compileNative({
    compiler:
      process.platform === "darwin" ? ["/usr/bin/xcrun", "clang"] : ["cc"],
    args: ["-O2", "-Wall", "-Wextra", "-Werror"],
    source,
    output,
  });
if (process.platform === "darwin") {
  await native("src/native/group-members.c", "out/core/group-members");
  await native("src/native/runtime-pty.c", "out/core/runtime-pty");
}
// The agentos MCP stdio helper the runtime CLIs launch (portable POSIX C).
await native("src/native/tool-bridge.c", "out/tools/agentos-mcp");
