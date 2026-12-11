import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceDir, replaceFile } from "../scripts/assets.mjs";

const module = pathToFileURL(resolve("scripts/assets.mjs")).href;

// A separate build process, as when two test scripts build one checkout.
const build = (fn, source, target) =>
  promisify(execFile)(process.execPath, [
    "--input-type=module",
    "-e",
    `import * as assets from ${JSON.stringify(module)};
     await assets[process.argv[1]](process.argv[2], process.argv[3]);`,
    fn,
    source,
    target,
  ]);

// Every file under `dir` with its contents.
const snapshot = async (dir) => {
  const files = {};
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile())
      files[join(entry.parentPath, entry.name).slice(dir.length + 1)] =
        await readFile(join(entry.parentPath, entry.name), "utf8");
  return files;
};

describe("build asset copies", () => {
  let dir, source, out, target;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agentos-assets-"));
    source = join(dir, "fonts");
    out = join(dir, "out", "renderer");
    target = join(out, "fonts");
    await mkdir(join(source, "licences"), { recursive: true });
    await writeFile(join(source, "Sans.woff2"), "sans");
    await writeFile(join(source, "licences", "OFL.txt"), "ofl");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("copies a font folder from two builds at once, fresh or stale", async () => {
    for (let round = 1; round <= 6; round++) {
      if (round === 4) await rm(target, { recursive: true, force: true });
      await writeFile(join(source, "Sans.woff2"), `sans v${round}`);
      // Two builds in separate processes and two in this one.
      await Promise.all([
        build("replaceDir", source, target),
        build("replaceDir", source, target),
        replaceDir(source, target),
        replaceDir(source, target),
      ]);
      expect(await snapshot(target)).toEqual(await snapshot(source));
      expect(await readdir(out)).toEqual(["fonts"]);
    }
  });

  it("drops a file removed from the sources and leaves a matching copy alone", async () => {
    await replaceDir(source, target);
    await writeFile(join(target, "stale.woff2"), "old");
    await replaceDir(source, target);
    expect(await snapshot(target)).toEqual({
      "Sans.woff2": "sans",
      "licences/OFL.txt": "ofl",
    });
    const { ino } = await stat(target);
    await replaceDir(source, target);
    expect((await stat(target)).ino).toBe(ino);
    expect(await readdir(out)).toEqual(["fonts"]);
  });

  it("copies a file from two builds at once", async () => {
    const html = join(dir, "index.html");
    const copy = join(out, "index.html");
    for (let round = 1; round <= 3; round++) {
      await writeFile(html, `<p>v${round}</p>`);
      await Promise.all([
        build("replaceFile", html, copy),
        build("replaceFile", html, copy),
        replaceFile(html, copy),
      ]);
      expect(await readFile(copy, "utf8")).toBe(`<p>v${round}</p>`);
      expect(await readdir(out)).toEqual(["index.html"]);
    }
  });
});
