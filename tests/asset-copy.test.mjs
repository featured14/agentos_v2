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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceDir, replaceFile } from "../scripts/assets.mjs";

// Lets a test pause one build at its next rename (after it has decided what
// to replace) while other builds run, and records every rename.
const gate = vi.hoisted(() => ({ pause: null, renames: [] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal();
  const rename = async (...args) => {
    gate.renames.push(args.map(String));
    const pause = gate.pause;
    gate.pause = null;
    if (pause) {
      pause.reached();
      await pause.released;
    }
    return fs.rename(...args);
  };
  return { ...fs, default: { ...fs, rename }, rename };
});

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

// Everything under the font folder, temp files included, once builds are done.
const layout = async (dir) => (await readdir(dir, { recursive: true })).sort();
const fontLayout = ["Sans.woff2", "licences", "licences/OFL.txt"];

// Every file under `dir` with its contents, without builds' temp files.
const snapshot = async (dir) => {
  const files = {};
  for (const entry of await readdir(dir, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile() && !/^\..*\.tmp$/.test(entry.name))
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
      const fresh = round === 1 || round === 4;
      if (fresh) await rm(target, { recursive: true, force: true });
      await writeFile(join(source, "Sans.woff2"), `sans v${round}`);
      // Two builds in separate processes and two in this one.
      let building = true;
      const builds = Promise.all([
        build("replaceDir", source, target),
        build("replaceDir", source, target),
        replaceDir(source, target),
        replaceDir(source, target),
      ]).finally(() => (building = false));
      // A published folder stays readable, old or new, the whole time.
      let reads = 0;
      while (building && !fresh) {
        expect(await readFile(join(target, "Sans.woff2"), "utf8")).toMatch(
          new RegExp(`^sans v(${round - 1}|${round})$`),
        );
        expect(
          await readFile(join(target, "licences", "OFL.txt"), "utf8"),
        ).toBe("ofl");
        reads++;
      }
      await builds;
      if (!fresh) expect(reads).toBeGreaterThan(0);
      expect(await snapshot(target)).toEqual(await snapshot(source));
      expect(await layout(target)).toEqual(fontLayout);
      expect(await readdir(out)).toEqual(["fonts"]);
    }
  });

  it("keeps the fonts another build published while a slower build finishes", async () => {
    await writeFile(join(source, "Sans.woff2"), "old");
    await replaceDir(source, target);
    await writeFile(join(source, "Sans.woff2"), "new");
    // Build A sees the stale copy and stops just before replacing it.
    let reached;
    let release;
    gate.pause = {
      reached: () => reached(),
      released: new Promise((resolve) => (release = resolve)),
    };
    const atRename = new Promise((resolve) => (reached = resolve));
    gate.renames = [];
    const slow = replaceDir(source, target);
    await atRename;
    // Build B finishes in the meantime.
    await replaceDir(source, target);
    const published = await snapshot(target);
    expect(published).toEqual(await snapshot(source));
    // Build A finishes; the fonts stay readable and current throughout.
    release();
    let done = false;
    slow.finally(() => (done = true));
    do expect(await snapshot(target)).toEqual(published);
    while (!done);
    await slow;
    expect(await snapshot(target)).toEqual(published);
    expect(await layout(target)).toEqual(fontLayout);
    expect(await readdir(out)).toEqual(["fonts"]);
    // Neither build moved the published folder itself.
    expect(gate.renames.length).toBeGreaterThan(0);
    for (const paths of gate.renames) expect(paths).not.toContain(target);
  });

  it("drops a file removed from the sources and leaves a matching copy alone", async () => {
    await replaceDir(source, target);
    await writeFile(join(target, "stale.woff2"), "old");
    await replaceDir(source, target);
    expect(await snapshot(target)).toEqual({
      "Sans.woff2": "sans",
      "licences/OFL.txt": "ofl",
    });
    const { ino } = await stat(join(target, "Sans.woff2"));
    await replaceDir(source, target);
    expect((await stat(join(target, "Sans.woff2"))).ino).toBe(ino);
    expect(await layout(target)).toEqual(fontLayout);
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
