import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { childLogger, rootLogger } from "../src/logger.js";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => join(e.parentPath, e.name));
}

test("child logger binds context fields", () => {
  const log = childLogger({ project_id: "p", run_id: "r", step_id: "s" });
  expect(log.bindings()).toEqual({ project_id: "p", run_id: "r", step_id: "s" });
  expect(rootLogger.level).toBeTruthy();
});

test("only logger.ts imports pino", () => {
  const importers = sourceFiles(fileURLToPath(new URL("../src", import.meta.url))).filter((f) =>
    /from\s+["']pino["']/.test(readFileSync(f, "utf8")),
  );
  expect(importers.map((f) => basename(f))).toEqual(["logger.ts"]);
});
