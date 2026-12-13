import { describe, expect, it } from "vitest";
import {
  parseAgentFrontMatter,
  parseSkillFrontMatter,
  parseWorkflow,
} from "../../src/definitions/schemas.js";

const resultSchema = {
  type: "object",
  properties: { status: { type: "string", enum: ["ok", "bad"] } },
  required: ["status"],
};

const validAgent = {
  name: "builder",
  description: "Builds things",
  tier: "mid",
  tools: ["read", "edit"],
  result: resultSchema,
};

describe("schemas: agent front matter (spec 04 R1, D6)", () => {
  it("parses a valid agent and applies the documented defaults", () => {
    const parsed = parseAgentFrontMatter(validAgent);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.name).toBe("builder");
    expect(parsed.value.tools).toEqual(["read", "edit"]);
    expect(parsed.value.skills).toEqual([]);
    expect(parsed.value.plannable).toBe(false);
    expect(parsed.value.projectContext).toBe(true);
  });

  it("maps snake_case keys and an explicit model", () => {
    const parsed = parseAgentFrontMatter({
      ...validAgent,
      tier: undefined,
      model: "provider/model",
      project_context: false,
      timeout_seconds: 90,
      plannable: true,
      thinking: "high",
      forked_from: { name: "builder", layer: "built_in", content_hash: "abc" },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.model).toBe("provider/model");
    expect(parsed.value.projectContext).toBe(false);
    expect(parsed.value.timeoutSeconds).toBe(90);
    expect(parsed.value.plannable).toBe(true);
    expect(parsed.value.forkedFrom).toEqual({
      name: "builder",
      layer: "built_in",
      contentHash: "abc",
    });
  });

  it("rejects a missing required field with an error naming the field", () => {
    const { description: _omit, ...rest } = validAgent;
    const parsed = parseAgentFrontMatter(rest);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.message.includes("description"))).toBe(true);
  });

  it("treats a missing tools field as an error: tools has no default", () => {
    const { tools: _omit, ...rest } = validAgent;
    const parsed = parseAgentFrontMatter(rest);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.some((e) => e.message.includes("tools"))).toBe(true);
  });

  it("accepts an empty tools allowlist", () => {
    expect(parseAgentFrontMatter({ ...validAgent, tools: [] }).ok).toBe(true);
  });

  it("rejects a non-empty extensions list and accepts an empty one", () => {
    const bad = parseAgentFrontMatter({ ...validAgent, extensions: ["x"] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.message.includes("extensions"))).toBe(true);
    expect(parseAgentFrontMatter({ ...validAgent, extensions: [] }).ok).toBe(true);
  });

  it("reports unknown keys as warnings, not errors", () => {
    const parsed = parseAgentFrontMatter({ ...validAgent, flavor: "x" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings.some((w) => w.message.includes("flavor"))).toBe(true);
  });
});

describe("schemas: skill front matter (R1, D4)", () => {
  it("parses a valid skill and rejects a missing description", () => {
    expect(parseSkillFrontMatter({ name: "tdd", description: "Do TDD" }).ok).toBe(true);
    const bad = parseSkillFrontMatter({ name: "tdd" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((e) => e.message.includes("description"))).toBe(true);
  });
});

const validWorkflow = {
  name: "default",
  steps: [
    { id: "check-issue", check: "issue_standard" },
    {
      id: "plan",
      plan: { planner: "planner", reviewers: ["reviewer"], max_rounds: 3, on_exhausted: "fail" },
    },
    { id: "run", execute_plan: "plan", max_replans: 1, on_exhausted: "human" },
    {
      loop: "qa",
      max_iterations: 3,
      until: "${{ steps.qa-review.result.status == 'pass' }}",
      on_exhausted: "human",
      steps: [{ id: "qa-review", agent: "qa", commit: true, timeout_seconds: 60 }],
    },
    { id: "ask", punch_out: "human" },
    { id: "deliver", actions: ["commit_and_push", { set_marker: { marker: "done" } }] },
  ],
  punch_outs: { human: { message: "needs a human" } },
  on_failure: { actions: [{ set_marker: { marker: "failed" } }] },
};

describe("schemas: workflow (R1, D7)", () => {
  it("parses a workflow with every step type", () => {
    const parsed = parseWorkflow(validWorkflow);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.steps).toHaveLength(6);
    expect(parsed.value.punchOuts.human?.message).toBe("needs a human");
    expect(parsed.value.onFailure?.actions).toHaveLength(1);
  });

  it("[AC1] parses an agent step on_exhausted into onExhausted", () => {
    const parsed = parseWorkflow({
      name: "w",
      steps: [{ id: "s", agent: "qa", on_exhausted: "human" }],
      punch_outs: { human: { message: "m" } },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const step = parsed.value.steps[0];
    expect(step?.kind === "agent" && step.onExhausted).toBe("human");
  });

  it("rejects a workflow missing steps, naming the field", () => {
    const parsed = parseWorkflow({ name: "x" });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.some((e) => e.message.includes("steps"))).toBe(true);
  });

  it("rejects a step that has two step types", () => {
    const parsed = parseWorkflow({
      name: "x",
      steps: [{ id: "a", agent: "b", check: "issue_standard" }],
    });
    expect(parsed.ok).toBe(false);
  });

  it("rejects a step with no step type", () => {
    expect(parseWorkflow({ name: "x", steps: [{ id: "a" }] }).ok).toBe(false);
  });

  it("rejects a step missing its id (non-loop)", () => {
    const parsed = parseWorkflow({ name: "x", steps: [{ agent: "b" }] });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors.some((e) => e.message.includes("id"))).toBe(true);
  });

  it("rejects agent-step context values other than fresh", () => {
    expect(
      parseWorkflow({ name: "x", steps: [{ id: "a", agent: "b", context: "shared" }] }).ok,
    ).toBe(false);
    expect(
      parseWorkflow({ name: "x", steps: [{ id: "a", agent: "b", context: "fresh" }] }).ok,
    ).toBe(true);
  });

  it("parses scope_from on an agent step", () => {
    const parsed = parseWorkflow({
      name: "x",
      steps: [{ id: "a", agent: "b", scope_from: "p" }],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.steps[0]).toMatchObject({ scopeFrom: "p" });
    expect(parseWorkflow({ name: "x", steps: [{ id: "a", agent: "b", scope_from: 3 }] }).ok).toBe(
      false,
    );
  });

  it("parses policies, guards (including command guards), and limits", () => {
    const parsed = parseWorkflow({
      name: "x",
      steps: [
        {
          id: "a",
          agent: "b",
          guards: {
            pre: ["schema"],
            post: ["scope", { command: { name: "lint", run: "pnpm lint" } }],
          },
        },
      ],
      policies: {
        default: {
          max_attempts: 2,
          guards: { post: ["gates.final"] },
          review: { agent: "r", max_iterations: 2 },
        },
      },
      limits: { max_step_executions: 10, step_timeout_seconds: 300 },
    });
    expect(parsed.ok).toBe(true);
  });

  it("parses per-agent policies on an execute_plan step (spec 12 D3)", () => {
    const parsed = parseWorkflow({
      name: "x",
      steps: [
        { id: "p", plan: { planner: "pl", max_rounds: 1, on_exhausted: "fail" } },
        {
          id: "e",
          execute_plan: "p",
          policies: {
            builder: { max_attempts: 2, review: { agent: "r" }, diagnostic: { agent: "d" } },
          },
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.steps[1]).toMatchObject({
      policies: {
        builder: { maxAttempts: 2, review: { agent: "r" }, diagnostic: { agent: "d" } },
      },
    });
  });

  it("reports unknown top-level keys as warnings", () => {
    const parsed = parseWorkflow({ ...validWorkflow, mystery: 1 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings.some((w) => w.message.includes("mystery"))).toBe(true);
  });
});

describe("schemas: loop key (spec 04 section 5: a loop's key is its own name)", () => {
  it("takes its id from the loop name and needs no id field", () => {
    const parsed = parseWorkflow({
      name: "x",
      steps: [
        {
          loop: "qa",
          max_iterations: 2,
          until: "${{ steps.r.result.status == 'pass' }}",
          on_exhausted: "fail",
          steps: [{ id: "r", agent: "a" }],
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.steps[0]?.id).toBe("qa");
  });
});
