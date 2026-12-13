import { describe, expect, it } from "vitest";
import { loadLibrary } from "./support.js";

const CHANGE_VALIDATION_BULLET =
  '- Change validation (otherwise): read the task or plan, the acceptance criteria, the diff or files, and any gate results provided as "gate_results". Verify each acceptance criterion against the actual code and the gate results, and check that changes stayed in scope. Return "pass" only if every criterion is met. Return "fail" with specific, actionable findings in "artifact" when a builder can fix it. Return "replan" when the design itself is wrong and fixing the code cannot satisfy the criteria, explaining why in "artifact".';

describe("validator plan review checks existing tests that assert changed behavior (issue #69)", () => {
  it("[arg-69-AC1] AC1: the plan-review text tells the validator to search the test tree for tests asserting each changed behavior", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain(
      "search the test tree for tests asserting each behavior the issue changes",
    );
  });

  it("[arg-69-AC1] AC1: the plan-review text makes a test outside every task scope a fail with a finding", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain("outside every task scope");
    expect(prompt).toMatch(/outside every task scope[^.]*return "fail"/);
  });

  it("[arg-69-AC1] AC1: the finding names the test file, the changed behavior and the task whose scope must include it", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain(
      "a finding naming the test file, the changed behavior and the task whose scope must include it",
    );
  });

  it("[arg-69-AC2] AC2: the change-validation text is unchanged", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain(CHANGE_VALIDATION_BULLET);
  });
});
