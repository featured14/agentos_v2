import { build } from "esbuild";
import { copyFile } from "node:fs/promises";

await build({
  entryPoints: [
    "src/main/index.ts",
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
  entryPoints: ["src/renderer/index.tsx"],
  outfile: "out/renderer/index.js",
  bundle: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
await copyFile("src/renderer/index.html", "out/renderer/index.html");
