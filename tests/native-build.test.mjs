import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileNative } from "../scripts/native.mjs";

const compiler =
  process.platform === "darwin" ? ["/usr/bin/xcrun", "clang"] : ["cc"];
const module = pathToFileURL(resolve("scripts/native.mjs")).href;

// A separate build process, as when two test scripts build one checkout.
const build = (options) =>
  promisify(execFile)(process.execPath, [
    "--input-type=module",
    "-e",
    `import { compileNative } from ${JSON.stringify(module)};
     await compileNative(JSON.parse(process.argv[1]));`,
    JSON.stringify(options),
  ]);

describe("native helper builds", () => {
  let dir, source, output, options;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agentos-native-"));
    source = join(dir, "helper.c");
    output = join(dir, "out", "helper");
    options = { compiler, args: ["-O2"], source, output };
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const setSource = (text) =>
    writeFile(
      source,
      `#include <stdio.h>\nint main(void){puts("${text}");return 0;}\n`,
    );

  it("never exposes a partial binary while two builds replace it", async () => {
    const runs = [];
    for (let round = 1; round <= 4; round++) {
      await setSource(`v${round}`);
      // Both compilers wait for each other (or fail the build), so the two
      // builds always write at the same time.
      const barrier = join(dir, `barrier-${round}`);
      await mkdir(barrier);
      const racing = {
        ...options,
        compiler: [
          process.execPath,
          resolve("tests/fixtures/compiler-barrier.mjs"),
          barrier,
          "2",
          ...compiler,
        ],
      };
      let building = true;
      const builds = Promise.all([build(racing), build(racing)]).finally(
        () => (building = false),
      );
      // Run the helper the whole time, as a test of the first build would.
      while (building) {
        const run = spawnSync(output, { encoding: "utf8" });
        if (run.error?.code !== "ENOENT") runs.push(run);
        await new Promise((next) => setImmediate(next));
      }
      await builds;
      expect(spawnSync(output, { encoding: "utf8" }).stdout).toBe(
        `v${round}\n`,
      );
    }
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs)
      expect([run.error, run.signal, run.status]).toEqual([undefined, null, 0]);
    expect(await readdir(join(dir, "out"))).toEqual(["helper"]);
  });

  it("keeps the old binary and leaves no temp file when the compile fails", async () => {
    await setSource("good");
    await compileNative(options);
    await writeFile(source, "int main(void) { return }\n");
    await expect(compileNative(options)).rejects.toThrow();
    expect(spawnSync(output, { encoding: "utf8" }).stdout).toBe("good\n");
    expect(await readdir(join(dir, "out"))).toEqual(["helper"]);
  });
});
