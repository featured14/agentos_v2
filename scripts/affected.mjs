import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";

const moduleOf = (file) => /^src\/([^/]+)\//.exec(file)?.[1];
const unitTest = /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/;
const e2eSpec = /^e2e\/(.+\.(?:spec|test)\.[cm]?[jt]sx?)$/;
const testSource = /\.[cm]?[jt]sx?$/;

export function buildGraph(entries) {
  const sources = new Map(entries);
  const dependencies = new Map();
  const testModules = new Map();
  const manifests = [];
  const addDependency = (module, dependency) => {
    if (!dependencies.has(module)) dependencies.set(module, new Set());
    dependencies.get(module).add(dependency);
  };

  for (const [file, source] of sources) {
    const module = moduleOf(file);
    const test = file.startsWith("tests/") && unitTest.test(file);
    if (!module && !test) continue;
    const imports = ts.preProcessFile(source, true, true).importedFiles;
    const importedModules = imports
      .filter(({ fileName }) => fileName.startsWith("."))
      .map(({ fileName }) =>
        moduleOf(posix.join(posix.dirname(file), fileName, "/")),
      )
      .filter(Boolean);

    const syntax = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    ts.forEachChild(syntax, function visit(node) {
      // Built workers may be consumed through paths rather than imports.
      if (ts.isStringLiteral(node)) {
        const outputPath = node.text.replace(/^out\//, "");
        const sourcePath = `src/${outputPath.replace(/\.js$/, ".ts")}`;
        if (
          outputPath.endsWith(".js") &&
          (node.text.startsWith("out/") || sources.has(sourcePath))
        ) {
          const builtModule = moduleOf(sourcePath);
          if (builtModule) importedModules.push(builtModule);
        }
      }
      if (module && ts.isObjectLiteralExpression(node)) {
        const property = (name) =>
          node.properties.find(
            (entry) =>
              ts.isPropertyAssignment(entry) &&
              (ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) &&
              entry.name.text === name,
          )?.initializer;
        const id = property("id");
        const deps = property("dependencies");
        if (
          id &&
          ts.isStringLiteral(id) &&
          deps &&
          ts.isArrayLiteralExpression(deps)
        ) {
          manifests.push({
            module,
            id: id.text,
            dependencies: deps.elements
              .filter(ts.isStringLiteral)
              .map((dep) => dep.text),
          });
        }
      }
      ts.forEachChild(node, visit);
    });

    if (test) testModules.set(file, new Set(importedModules));
    if (module) {
      for (const dependency of importedModules)
        addDependency(module, dependency);
    }
  }

  const moduleById = new Map(manifests.map(({ id, module }) => [id, module]));
  for (const manifest of manifests) {
    for (const dependency of manifest.dependencies) {
      addDependency(manifest.module, moduleById.get(dependency) ?? dependency);
    }
  }
  return { dependencies, testModules };
}

export function selectAffected(changed, { dependencies, testModules }, mode) {
  const modules = new Map();
  const files = new Set();

  for (const file of changed) {
    if (/^docs\//.test(file) || /^(?:README|CHANGELOG)\.md$/.test(file))
      continue;

    const module = moduleOf(file);
    if (module && !["core", "shared", "native"].includes(module)) {
      modules.set(module, file);
    } else if (file.startsWith("tests/")) {
      if (mode === "unit") {
        if (unitTest.test(file)) {
          if (testModules.has(file)) files.add(file);
        } else {
          return { all: file };
        }
      }
    } else if (file.startsWith("e2e/")) {
      if (mode === "e2e") {
        if (e2eSpec.test(file)) files.add(file);
        else return { all: file };
      }
    } else if (file === "playwright.config.ts") {
      if (mode === "e2e") return { all: file };
    } else {
      // Shared contracts, build/test configuration and unclassified files.
      return { all: file };
    }
  }

  for (const dependency of modules.keys()) {
    for (const [module, imports] of dependencies) {
      if (!modules.has(module) && imports.has(dependency)) {
        modules.set(module, `depends on ${dependency}`);
      }
    }
  }

  if (mode === "unit") {
    for (const [test, imports] of testModules) {
      if ([...imports].some((module) => modules.has(module))) files.add(test);
    }
  }

  return { modules, files: [...files].sort() };
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function run(script, ...args) {
  const { status, error, signal } = spawnSync(
    "npm",
    ["run", script, "--", ...args],
    {
      stdio: "inherit",
    },
  );
  if (error) throw error;
  if (signal) throw new Error(`${script} terminated by ${signal}`);
  process.exitCode = status ?? 1;
}

function main(args) {
  const [mode, ...flags] = args;
  if (!["unit", "e2e"].includes(mode)) {
    throw new Error(
      "Usage: node scripts/affected.mjs unit|e2e [--base <ref>] [--dry-run]",
    );
  }
  const { values } = parseArgs({
    args: flags,
    options: {
      base: { type: "string", default: "main" },
      "dry-run": { type: "boolean" },
    },
  });
  const base = values.base;
  const dispatch = (script, ...filters) => {
    if (values["dry-run"]) {
      console.log(
        `Dry run: npm run ${script}${filters.length ? ` -- ${filters.map((filter) => JSON.stringify(filter)).join(" ")}` : ""}`,
      );
      return;
    }
    return run(script, ...filters);
  };
  const ref = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${base}^{commit}`,
  ).trim();
  const mergeBase = git("merge-base", "HEAD", ref).trim();
  const changed = [
    ...git("diff", "--name-only", "--no-renames", "-z", mergeBase, "--").split(
      "\0",
    ),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ].filter(Boolean);
  console.log(
    `Affected ${mode} tests against ${base} (merge base ${mergeBase.slice(0, 12)})`,
  );

  const sources = new Map(
    [
      ...new Set(
        git(
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          "src",
          "tests",
          "e2e",
        ).split("\0"),
      ),
    ]
      .filter((file) => testSource.test(file))
      .flatMap((file) => {
        try {
          return [[file, readFileSync(file, "utf8")]];
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
          return [];
        }
      }),
  );
  const result = selectAffected(changed, buildGraph(sources), mode);
  if (result.all) {
    console.log(`All ${mode} tests (changed ${result.all})`);
    return dispatch(mode === "unit" ? "test" : "test:e2e");
  }

  for (const [module, reason] of result.modules)
    console.log(`  ${module}: ${reason}`);
  if (mode === "unit") {
    const related = changed.filter(
      (file) => moduleOf(file) && sources.has(file),
    );
    if (result.files.length || related.length) {
      if (result.files.length)
        console.log(`Vitest selected files: ${result.files.join(", ")}`);
      if (related.length)
        console.log(`Vitest import graph roots: ${related.join(", ")}`);
      return dispatch(
        "test:related",
        ...new Set([...result.files, ...related]),
      );
    }
  }
  if (mode === "e2e") {
    const tags = [...result.modules.keys()].map((module) => `@${module}`);
    const specs = result.files.filter((file) => sources.has(file));
    const selectors = [...tags, ...specs.map((file) => e2eSpec.exec(file)[1])];
    if (selectors.length) {
      console.log(`Playwright tags/specs: ${selectors.join(", ")}`);
      return dispatch(
        "test:e2e",
        "--pass-with-no-tests",
        "--grep",
        selectors
          .map(
            (name) =>
              `(?:^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`,
          )
          .join("|"),
      );
    }
  }
  console.log(
    `No ${mode} tests selected (${changed.length ? "no affected tests in this suite" : "no changes"})`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
