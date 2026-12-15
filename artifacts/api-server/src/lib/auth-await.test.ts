import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import ts from "typescript";

const SRC = new URL("../", import.meta.url);

function typescriptFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "dist" || entry === "node_modules") continue;
      files.push(...typescriptFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts") && entry !== "auth-await.test.ts") {
      files.push(path);
    }
  }
  return files;
}

/** Parser check: every getAuthUserId() call is directly awaited. */
export function unawaitedAuthCalls(source: string, fileName: string): string[] {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === "getAuthUserId"
    ) {
      const awaited = node.parent && ts.isAwaitExpression(node.parent);
      if (!awaited) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        problems.push(`${fileName}:${line + 1}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return problems;
}

/** Line backstop for a call the parser would miss, such as a split identifier. */
export function grepUnaAwaitedAuth(source: string, fileName: string): string[] {
  const problems: string[] = [];
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed.includes("getAuthUserId(")) continue;
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    if (trimmed.startsWith("import ")) continue;
    if (trimmed.includes("function getAuthUserId")) continue;
    if (trimmed.includes("await getAuthUserId(")) continue;
    problems.push(`${fileName}:${index + 1}`);
  }
  return problems;
}

test("a sample un-awaited getAuthUserId call is rejected", () => {
  const sample = "export async function f(req) {\n  const id = getAuthUserId(req);\n  return id;\n}\n";
  assert.deepEqual(unawaitedAuthCalls(sample, "sample.ts"), ["sample.ts:2"]);
  assert.deepEqual(grepUnaAwaitedAuth(sample, "sample.ts"), ["sample.ts:2"]);
  const awaited = "export async function f(req) {\n  const id = await getAuthUserId(req);\n  return id;\n}\n";
  assert.deepEqual(unawaitedAuthCalls(awaited, "ok.ts"), []);
  assert.deepEqual(grepUnaAwaitedAuth(awaited, "ok.ts"), []);
});

test("api-server source awaits every getAuthUserId call", () => {
  const root = SRC.pathname;
  const problems: string[] = [];
  for (const file of typescriptFiles(root)) {
    const source = readFileSync(file, "utf8");
    const name = relative(root, file);
    problems.push(...unawaitedAuthCalls(source, name), ...grepUnaAwaitedAuth(source, name));
  }
  assert.deepEqual(problems, []);
});
