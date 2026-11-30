import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MARKERS } from "../../src/providers/types.js";

describe("provider types (spec 05 R1, R2)", () => {
  it("MARKERS contains exactly trigger, running, needs-human, failed, done", () => {
    expect([...MARKERS].sort()).toEqual(["done", "failed", "needs-human", "running", "trigger"]);
  });

  it("the interfaces contain no provider-specific words", () => {
    const text = readFileSync(new URL("../../src/providers/types.ts", import.meta.url), "utf8");
    expect(text).not.toMatch(/github|\bgh\b|jira|gitlab/i);
  });
});
