import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { LIBRARY_DIR, loadLibrary } from "./support.js";

const WORKFLOW = parseYaml(
  readFileSync(join(LIBRARY_DIR, "workflows", "issue-to-pr", "workflow.yaml"), "utf8"),
) as {
  steps: Array<{
    loop?: string;
    steps?: Array<Record<string, unknown>>;
    max_iterations?: number;
    on_exhausted?: string;
  }>;
  punch_outs: Record<string, { message: string }>;
};

const qaLoop = () => {
  const loop = WORKFLOW.steps.find((s) => s.loop === "qa");
  if (!loop?.steps) throw new Error("no qa loop");
  return loop;
};

describe("qa loop ends early when only a plan or spec change can fix it (library-qa)", () => {
  // [library-qa] AC3: the validator says when to return replan instead of fail.
  it("[library-qa] AC3: the change-validation text says to return replan instead of fail when only plan or spec text is wrong", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("validator")?.prompt ?? "";
    expect(prompt).toContain('Return "replan" instead of "fail"');
    expect(prompt).toContain("every remaining finding concerns the plan or spec text");
    expect(prompt).toMatch(/plan or spec text[^.]*builder may not edit the spec/);
  });

  it("[library-qa] the builder result schema declares no_change as an optional boolean", async () => {
    const { set } = await loadLibrary();
    const result = set.agents.get("builder")?.result as {
      properties: Record<string, { type?: string }>;
      required?: string[];
    };
    expect(result.properties.no_change?.type).toBe("boolean");
    expect(result.required).toEqual(["status", "summary"]);
  });

  it("[library-qa] the builder fix-mode text sets no_change when findings need a plan or spec change, and forbids editing the spec", async () => {
    const { set } = await loadLibrary();
    const prompt = set.agents.get("builder")?.prompt ?? "";
    expect(prompt).toContain("no_change");
    expect(prompt).toMatch(/no_change[^\n]*plan or spec/);
    expect(prompt).toMatch(/never edit a spec/i);
  });

  it("[library-qa] the qa-replan message says the plan or spec needs to change", () => {
    expect(WORKFLOW.punch_outs["qa-replan"]?.message).toContain("The plan or spec needs to change");
  });

  it("[library-qa] the qa loop checks for a no-change fix with qa-stalled before fix, and the cap and qa-failed are unchanged", () => {
    const loop = qaLoop();
    const ids = (loop.steps ?? []).map((s) => s.id);
    const stalled = (loop.steps ?? []).find((s) => s.id === "qa-stalled");
    expect(stalled).toBeDefined();
    expect(ids.indexOf("qa-stalled")).toBeLessThan(ids.indexOf("fix"));
    // A "$" + "{{" join keeps the expression text out of a template-looking string.
    expect(stalled?.if).toEqual([
      `${"$"}{{ steps.validate.result.status == 'fail' }}`,
      `${"$"}{{ steps.fix.result.no_change == true }}`,
    ]);
    expect(stalled?.punch_out).toBe("qa-replan");
    expect(loop.max_iterations).toBe(3);
    expect(loop.on_exhausted).toBe("qa-failed");
  });
});
