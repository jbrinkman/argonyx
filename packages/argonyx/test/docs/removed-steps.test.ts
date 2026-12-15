import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// This file sits at packages/argonyx/test/docs/, so the repository's docs/ folder is four levels up.
const here = path.dirname(fileURLToPath(import.meta.url));
const docsDir = path.resolve(here, "..", "..", "..", "..", "docs");

function markdownFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...markdownFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      found.push(full);
    }
  }
  return found;
}

const REMOVED: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "announce-plan", pattern: /announce-plan/ },
  { name: "approve-plan", pattern: /approve-plan/ },
  { name: "plan-approval", pattern: /plan-approval/ },
  { name: "pull_request comment kind row", pattern: /^\|\s*`pull_request`\s*\|/m },
  { name: "post_comment kind: pull_request", pattern: /kind:\s*pull_request\b/ },
];

describe("docs no longer describe removed plan steps, punch-out or comment kind", () => {
  const files = markdownFiles(docsDir);

  it("finds markdown files under docs/", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const { name, pattern } of REMOVED) {
    it(`has no match for ${name} in docs/`, () => {
      const hits = files
        .filter((file) => pattern.test(readFileSync(file, "utf8")))
        .map((file) => path.relative(docsDir, file));
      expect(hits).toEqual([]);
    });
  }

  it("keeps the open_pull_request action documented", () => {
    const actions = readFileSync(path.join(docsDir, "actions.md"), "utf8");
    expect(actions).toContain("open_pull_request");
  });
});
