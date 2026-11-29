import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { childLogger, rootLogger } from "../src/logger.js";

// Matches `from "pino"`, `import "pino"`, `import("pino")`, `require("pino")`, and pino subpaths.
const PINO_IMPORT = /(?:from|import|require)\s*\(?\s*["']pino(?:\/[^"']*)?["']/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

test("child logger binds context fields", () => {
  const log = childLogger({ project_id: "p", run_id: "r", step_id: "s" });
  expect(log.bindings()).toEqual({ project_id: "p", run_id: "r", step_id: "s" });
  expect(rootLogger.level).toBe(process.env.LOG_LEVEL ?? "info");
});

test("only logger.ts imports pino", () => {
  const importers = sourceFiles(fileURLToPath(new URL("../src", import.meta.url))).filter((f) =>
    PINO_IMPORT.test(readFileSync(f, "utf8")),
  );
  expect(importers.map((f) => basename(f))).toEqual(["logger.ts"]);
});

test("the pino import detector matches every import form", () => {
  for (const line of [
    'import pino from "pino";',
    'import "pino";',
    'const p = await import("pino");',
    'const p = require("pino");',
    'import x from "pino/file";',
  ]) {
    expect(PINO_IMPORT.test(line), line).toBe(true);
  }
  expect(PINO_IMPORT.test('import x from "pino-pretty-ish-but-not-pino-itself";')).toBe(false);
});
