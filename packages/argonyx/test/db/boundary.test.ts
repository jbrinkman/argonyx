import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe("SQLite boundary", () => {
  it("is imported only by src/db/sqlite.ts", () => {
    const offenders = files(SRC)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /node:sqlite|better-sqlite3/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split(sep).join("/"));
    expect(offenders).toEqual(["db/sqlite.ts"]);
  });

  it("keeps SQL out of everything but src/db", () => {
    const offenders = files(SRC)
      .filter((f) => f.endsWith(".ts") && !f.startsWith(join(SRC, "db")))
      .filter((f) => /\b(SELECT|INSERT INTO|CREATE TABLE)\b/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });
});
