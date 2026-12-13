import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIBRARY_DIR, loadLibrary } from "./support.js";

const ARCHITECT_DIR = join(LIBRARY_DIR, "agents", "architect");

describe("architect plans existing tests that assert changed behavior (issue #69)", () => {
  it("[arg-69-AC2] AC2: the architect prompt tells it to search the test directories for tests asserting the changed behavior", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    expect(prompt).toContain(
      "search the test directories for tests asserting the changed behavior",
    );
  });

  it("[arg-69-AC2] AC2: the architect prompt tells it to add those tests to the implementing task's scope", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    expect(prompt).toContain("add them to the implementing task's scope");
  });

  it("[arg-69-AC3] AC3: the architect prompt tells it to name those tests in the spec's Design", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("architect")?.prompt ?? "";
    expect(prompt).toContain("name them in the spec's Design");
  });

  it("[arg-69-AC2] AC2: the architect eval case for issue #57 expects test/config/validate-config-repo.test.ts in the implementing task's scope", () => {
    const casesDir = join(ARCHITECT_DIR, "evals", "cases");
    const cases = readdirSync(casesDir).filter((name) => name.endsWith(".md"));
    const text = cases.map((name) => readFileSync(join(casesDir, name), "utf8")).join("\n");
    expect(text).toContain("packages/argonyx/test/config/validate-config-repo.test.ts");
    expect(text).toMatch(/scope/i);
  });

  it("[arg-69-AC2] AC2: the architect has a rubric that checks the existing-tests step", () => {
    const rubric = readFileSync(join(ARCHITECT_DIR, "evals", "rubric.md"), "utf8");
    expect(rubric).toMatch(/existing tests/i);
    expect(rubric).toMatch(/scope/i);
  });
});
