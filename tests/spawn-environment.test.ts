import { readdir } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { systemPath, toolPath } from "../src/core/tool-path";

/** Host policy construction and selection of the existing local model do not
 * form child environments. Any new reference needs a boundary review. */
const approvedHomeReferences: Record<string, string> = {
  "src/main/app.ts": "home: homedir()",
  "src/memory/embedder.ts":
    'join( homedir(), ".cache/qmd/models/hf_ggml-org_embeddinggemma-300M-Q8_0.gguf", )',
};

const launchNames = new Set([
  "spawn",
  "spawnSync",
  "fork",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "command",
  "tool",
]);
const hostReferences = new Set(["homedir", "userInfo", "getPath"]);

function audit(input: ts.SourceFile, checker: ts.TypeChecker) {
  const aliases = new Map<string, string>();
  const childProcessNamespaces = new Set<string>();
  for (const statement of input.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const { importClause, moduleSpecifier } = statement;
    const bindings = importClause?.namedBindings;
    if (
      ts.isStringLiteral(moduleSpecifier) &&
      /^(node:)?child_process$/.test(moduleSpecifier.text)
    ) {
      if (importClause?.name)
        childProcessNamespaces.add(importClause.name.text);
      if (bindings && ts.isNamespaceImport(bindings))
        childProcessNamespaces.add(bindings.name.text);
    }
    if (bindings && ts.isNamedImports(bindings))
      for (const specifier of bindings.elements)
        aliases.set(
          specifier.name.text,
          specifier.propertyName?.text ?? specifier.name.text,
        );
  }
  const normalized = (node: ts.Node) =>
    node.getText(input).replace(/\s+/g, " ");
  function name(node: ts.Expression): string | undefined {
    if (ts.isIdentifier(node)) return aliases.get(node.text) ?? node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteral(node.argumentExpression)
    )
      return node.argumentExpression.text;
    if (
      ts.isCallExpression(node) &&
      name(node.expression) === "promisify" &&
      node.arguments[0]
    )
      return name(node.arguments[0]);
  }
  const violations: string[] = [];
  function inspect(node: ts.Node) {
    const code = normalized(node);
    if (
      /^process\.env(?:\.(HOME|PATH)|\[['"](?:HOME|PATH)['"]\])$/.test(code) ||
      (code === "process.env" &&
        !(
          ts.isPropertyAccessExpression(node.parent) ||
          ts.isElementAccessExpression(node.parent)
        ))
    )
      violations.push(code);
    if (ts.isCallExpression(node)) {
      const call = name(node.expression) ?? "";
      const [binary, second, third] = node.arguments;
      if (
        hostReferences.has(call) &&
        (call !== "getPath" ||
          (binary && ts.isStringLiteral(binary) && binary.text === "home")) &&
        normalized(node.parent) !== approvedHomeReferences[input.fileName]
      )
        violations.push(code);

      const expression = node.expression;
      const receiver =
        ts.isPropertyAccessExpression(expression) ||
        ts.isElementAccessExpression(expression)
          ? expression.expression
          : undefined;
      if (
        launchNames.has(call) &&
        (!receiver || childProcessNamespaces.has(receiver.getText(input)))
      ) {
        const array =
          second &&
          (ts.isArrayLiteralExpression(second) ||
            checker.isArrayLikeType(checker.getTypeAtLocation(second)));
        const options = array || call === "command" ? third : second;
        const type = options && checker.getTypeAtLocation(options);
        const env = type && checker.getPropertyOfType(type, "env");
        const envType =
          env && options && checker.getTypeOfSymbolAtLocation(env, options);
        const members = envType?.isUnion()
          ? envType.types
          : envType
            ? [envType]
            : [];
        if (
          !members.length ||
          members.some(
            (member) =>
              member.flags &
              (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Any),
          )
        )
          violations.push(`missing explicit environment: ${code}`);
        if (
          binary &&
          ts.isStringLiteral(binary) &&
          /^(claude|codex)$/.test(binary.text)
        )
          violations.push(code);
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(input);
  return violations;
}

it("keeps real HOME and inherited PATH out of child launch environments", async () => {
  const paths = (await readdir("src", { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
  const program = ts.createProgram(paths, {
    strict: true,
    skipLibCheck: true,
    jsx: ts.JsxEmit.ReactJSX,
    types: ["node"],
    module: ts.ModuleKind.NodeNext,
  });
  const checker = program.getTypeChecker();
  const violations = paths.flatMap((path) =>
    audit(program.getSourceFile(path)!, checker).map(
      (violation) => `${path}: ${violation}`,
    ),
  );
  expect(violations).toEqual([]);
  expect(systemPath).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
  expect(toolPath.startsWith(systemPath + ":")).toBe(true);
}, 10_000);

it("flags implicit environments and alternate ways of reading the host home", async () => {
  const path = "unsafe-launch-fixture.ts";
  const source = `
    import { homedir as realHome } from "node:os";
    spawn("test");
    spawnSync("test", [], { HOME: "wrong property" });
    exec("test");
    execSync("test", { env: undefined });
    command("test", []);
    spawn("test", [], { env: { HOME: realHome() } });
    os.userInfo().homedir;
    app.getPath("home");
    process.env["HOME"];
  `;
  const options = { noResolve: true, noLib: true, strict: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, version) =>
    name === path
      ? ts.createSourceFile(name, source, version, true)
      : undefined;
  const program = ts.createProgram([path], options, host);
  expect(
    audit(program.getSourceFile(path)!, program.getTypeChecker()),
  ).toHaveLength(9);
});
