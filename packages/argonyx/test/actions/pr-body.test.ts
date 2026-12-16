import { describe, expect, test } from "vitest";
import { buildPrBody, type PrBodyInput } from "../../src/actions/pr-body.js";
import type { Plan } from "../../src/plan/schemas.js";

const plan: Plan = {
  summary: "Add the export command.",
  tasks: [
    {
      id: "add-export",
      agent: "builder",
      description: "Add the export command",
      dependencies: [],
      acceptance_criteria: ["export works"],
      scope: ["src/export.ts"],
    },
  ],
  coverage: [{ requirement_id: "AC1", requirement: "Export works", tasks: ["add-export"] }],
};

function input(overrides: Partial<PrBodyInput> = {}): PrBodyInput {
  return {
    plan,
    completed: new Set(["add-export"]),
    gates: [{ name: "check", pass: true, durationMs: 1200 }],
    closing: "Closes #99",
    runId: "run-1",
    ...overrides,
  };
}

describe("pull request body risk line", () => {
  test.each(["low", "medium", "high"] as const)("states risk %s under the summary", (level) => {
    const body = buildPrBody(input({ risk: level }));
    expect(body.split("\n")).toContain(`Risk: ${level}`);
    expect(body.indexOf(`Risk: ${level}`)).toBeGreaterThan(body.indexOf("Add the export command."));
    expect(body.indexOf(`Risk: ${level}`)).toBeLessThan(body.indexOf("## Tasks"));
  });

  test("omits the risk line when risk is not given and keeps the other sections", () => {
    const body = buildPrBody(input());
    expect(body).not.toContain("Risk:");
    expect(body).toContain("## Summary");
    expect(body).toContain("## Tasks");
    expect(body).toContain("## Acceptance");
    expect(body).toContain("## Validation");
    expect(body).toContain("Closes #99");
  });
});
