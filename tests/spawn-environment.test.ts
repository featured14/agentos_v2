import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { toolPath } from "../src/core/tool-path";

/** Host policy construction and selection of the existing local model do not
 * form child environments. Any new reference needs a boundary review. */
const approvedHomeReferences: Record<string, string> = {
  "src/main/app.ts": "home: homedir()",
  "src/memory/embedder.ts":
    'join( homedir(), ".cache/qmd/models/hf_ggml-org_embeddinggemma-300M-Q8_0.gguf", )',
};

it("keeps real HOME and inherited PATH out of child launch environments", async () => {
  const violations: string[] = [];
  for (const entry of await readdir("src", {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const input = ts.createSourceFile(
      path,
      await readFile(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    function inspect(node: ts.Node) {
      const code = node.getText(input).replace(/\s+/g, " ");
      if (
        (ts.isCallExpression(node) &&
          /(?:^|\.)homedir$/.test(node.expression.getText(input))) ||
        (ts.isPropertyAccessExpression(node) &&
          /^process\.env\.(HOME|PATH)$/.test(code))
      ) {
        const permitted = approvedHomeReferences[path];
        if (
          !permitted ||
          node.parent.getText(input).replace(/\s+/g, " ") !== permitted
        )
          violations.push(`${path}: ${code}`);
      }
      if (
        ts.isCallExpression(node) &&
        /(?:^|\.)(spawn|fork|execFile)$/.test(node.expression.getText(input))
      ) {
        const binary = node.arguments[0];
        if (
          binary &&
          ts.isStringLiteral(binary) &&
          /^(claude|codex)$/.test(binary.text)
        )
          violations.push(`${path}: ${code}`);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(input);
  }
  expect(violations).toEqual([]);
  expect(
    toolPath
      .split(":")
      .every((path) => /^\/(?:usr\/|bin$|sbin$|opt\/homebrew\/)/.test(path)),
  ).toBe(true);
});
