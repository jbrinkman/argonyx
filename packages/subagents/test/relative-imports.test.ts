import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const SPECIFIER = /(?:from|import|require)\s*\(?\s*["'](\.{1,2}\/[^"']*|\.\.?)["']/g;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

/** Relative specifiers in `source` that resolve outside `packageDir`, whatever the depth. */
function escapingImports(file: string, source: string): string[] {
  return [...source.matchAll(SPECIFIER)]
    .map((m) => m[1] as string)
    .filter((spec) => {
      const rel = relative(packageDir, resolve(dirname(file), spec));
      return rel === ".." || rel.startsWith(`..${sep}`);
    });
}

test("the detector flags escaping imports at any depth", () => {
  const at = (rel: string) => join(packageDir, rel);
  expect(escapingImports(at("src/v.ts"), 'import "../../argonyx/src/x.js";')).toHaveLength(1);
  expect(escapingImports(at("src/a/b/v.ts"), 'import "../../../../argonyx/x.js";')).toHaveLength(1);
  expect(escapingImports(at("src/a/b/v.ts"), 'import "../../index.js";')).toHaveLength(0);
  expect(escapingImports(at("test/v.ts"), 'import "../src/index.js";')).toHaveLength(0);
});

test("no source or test file imports from outside the package", () => {
  const offenders = [...files(join(packageDir, "src")), ...files(join(packageDir, "test"))]
    .filter((f) => !f.endsWith("relative-imports.test.ts"))
    .flatMap((f) => escapingImports(f, readFileSync(f, "utf8")).map((s) => `${f}: ${s}`));
  expect(offenders).toEqual([]);
});
