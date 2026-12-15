import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".expo", "static-build", "dist", "coverage"]);
const NEEDLES = ["replit" + ".app", "replit" + ".dev", "local" + "host"];

function sourceFiles(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      sourceFiles(full, out);
      continue;
    }
    if (/\.(ts|tsx|js|jsx|mjs|cjs|json|md)$/.test(entry.name)) out.push(full);
  }
}

test("bundle source has no retired API hosts", () => {
  const files: string[] = [];
  sourceFiles(ROOT, files);
  const hits: string[] = [];
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const needle of NEEDLES) {
      if (text.includes(needle)) {
        hits.push(`${path.relative(ROOT, file)} contains ${needle}`);
      }
    }
  }
  assert.deepEqual(hits, []);
});
