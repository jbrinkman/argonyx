import { describe, expect, it } from "vitest";
import {
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
} from "../../src/definitions/known-names.js";
import { loadDefinitions } from "../../src/definitions/resolve.js";
import { FsSource } from "../../src/definitions/sources.js";
import { type ValidationContext, validateDefinitions } from "../../src/definitions/validate.js";
import { agentMd, layerDir, libraryYaml, put, RESULT_SCHEMA, skillMd } from "./fixtures.js";

const context: ValidationContext = {
  knownTools: new Set(KNOWN_TOOLS),
  tiers: new Set(["mid", "high"]),
  knownActions: new Set(KNOWN_ACTIONS),
  knownGuards: new Set(KNOWN_GUARDS),
  knownChecks: new Set(KNOWN_CHECKS),
  stage: "load",
};

interface Fixture {
  agents?: Record<string, string>;
  skills?: Record<string, string>;
  workflows?: Record<string, string>;
}

async function validate(fixture: Fixture, ctx: ValidationContext = context) {
  const root = layerDir();
  put(root, "library.yaml", libraryYaml(1));
  for (const [name, body] of Object.entries(fixture.agents ?? {}))
    put(root, `agents/${name}/agent.md`, body);
  for (const [name, body] of Object.entries(fixture.skills ?? {}))
    put(root, `skills/${name}/SKILL.md`, body);
  for (const [name, body] of Object.entries(fixture.workflows ?? {}))
    put(root, `workflows/${name}/workflow.yaml`, body);
  const { set, report } = await loadDefinitions({
    builtIn: new FsSource(root),
    expectedLibrarySchemaVersion: 1,
  });
  return validateDefinitions(set, ctx, report);
}

function codes(result: { errors: Array<{ code: string }> }): string[] {
  return result.errors.map((e) => e.code);
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;
const okAgents = { a: agentMd("a"), planner: agentMd("planner"), qa: agentMd("qa") };

describe("validateDefinitions: retired comment kinds", () => {
  // [AC3 spec] a workflow naming the retired plan_summary kind fails validation and names its replacement.
  it("[AC3] a post_comment naming plan_summary is an error whose message names plan_questions", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: ask",
          "    actions:",
          "      - post_comment:",
          "          kind: plan_summary",
          "          from: plan",
        ),
      },
    });
    const found = result.errors.filter((e) => e.message.includes("plan_summary"));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("plan_questions");
  });

  it("[AC3] the same retired kind in on_failure is also an error naming plan_questions", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: x",
          "    actions: [explode]",
          "on_failure:",
          "  actions:",
          "    - post_comment:",
          "        kind: plan_summary",
        ),
      },
    });
    const found = result.errors.filter((e) => e.message.includes("plan_summary"));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("plan_questions");
  });
});

describe("validateDefinitions: unsupported comment kinds", () => {
  const SUPPORTED = ["plan_questions", "follow_ups", "intake_questions", "failure", "text"];

  // AC1: a removed or unknown kind is refused at validation, naming the kind.
  it("[AC1] post_comment kind pull_request is exactly one unsupported_comment_kind error naming it", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: ask",
          "    actions:",
          "      - post_comment:",
          "          kind: pull_request",
        ),
      },
    });
    const found = result.errors.filter((e) => e.code === "unsupported_comment_kind");
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("pull_request");
  });

  // AC2: the same finding for on_failure actions.
  it("[AC2] the same unsupported kind in on_failure is exactly one unsupported_comment_kind error naming it", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: x",
          "    actions: [explode]",
          "on_failure:",
          "  actions:",
          "    - post_comment:",
          "        kind: pull_request",
        ),
      },
    });
    const found = result.errors.filter((e) => e.code === "unsupported_comment_kind");
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("pull_request");
  });

  // AC3: a retired kind keeps only its own finding.
  it("[AC3] plan_summary yields exactly one error, naming plan_questions, and no unsupported_comment_kind", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: ask",
          "    actions:",
          "      - post_comment:",
          "          kind: plan_summary",
        ),
      },
    });
    expect(result.errors.filter((e) => e.message.includes("plan_summary"))).toHaveLength(1);
    expect(codes(result).filter((c) => c === "unsupported_comment_kind")).toHaveLength(0);
    const retired = result.errors.find((e) => e.code === "retired_comment_kind");
    expect(retired?.message).toContain("plan_questions");
  });

  // AC4: each supported kind is accepted.
  it("[AC4] each of the 5 supported kinds produces no unsupported_comment_kind finding", async () => {
    for (const kind of SUPPORTED) {
      const result = await validate({
        agents: okAgents,
        workflows: {
          w: lines(
            "name: w",
            "steps:",
            "  - id: ask",
            "    actions:",
            "      - post_comment:",
            `          kind: ${kind}`,
          ),
        },
      });
      expect(codes(result), kind).not.toContain("unsupported_comment_kind");
    }
  });
});

describe("validateDefinitions: a valid set", () => {
  it("has no errors", async () => {
    const result = await validate({
      agents: { ...okAgents, builder: agentMd("builder", { skills: ["tdd"] }) },
      skills: { tdd: skillMd("tdd") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: check-issue",
          "    check: issue_standard",
          "  - id: plan",
          "    plan:",
          "      planner: planner",
          "      reviewers: [qa]",
          "      max_rounds: 2",
          "      on_exhausted: human",
          "    if: ${{ steps.check-issue.result.status == 'conforming' }}",
          "  - id: run",
          "    execute_plan: plan",
          "  - loop: fix",
          "    max_iterations: 2",
          "    until: ${{ steps.review.result.status == 'pass' }}",
          "    on_exhausted: fail",
          "    steps:",
          "      - id: review",
          "        agent: qa",
          "  - id: done",
          "    actions: [commit_and_push, { set_marker: { marker: done } }]",
          "    if: ${{ steps.review.result.status == 'pass' }}",
          "punch_outs:",
          "  human:",
          "    message: stop",
        ),
      },
    });
    expect(result.errors).toEqual([]);
  });
});

describe("rule 1: load-time problems join the report (required fields, unknown keys)", () => {
  it("reports a missing required field as an error and an unknown key as a warning, together", async () => {
    const result = await validate({
      agents: {
        bad: agentMd("bad", { tools: "none" }),
        odd: agentMd("odd", { extra: "flavor: x" }),
      },
    });
    expect(result.errors.some((e) => e.message.includes("tools"))).toBe(true);
    expect(result.warnings.some((w) => w.message.includes("flavor"))).toBe(true);
  });
});

describe("rule 2: names", () => {
  it("rejects a name that is not lowercase kebab-case", async () => {
    const result = await validate({ agents: { Bad_Name: agentMd("Bad_Name") } });
    expect(codes(result)).toContain("invalid_name");
  });
});

describe("rule 3: agents", () => {
  it("rejects an unknown tool", async () => {
    expect(
      codes(await validate({ agents: { a: agentMd("a", { tools: "[read, teleport]" }) } })),
    ).toContain("unknown_tool");
  });
  it("rejects a missing skill", async () => {
    expect(codes(await validate({ agents: { a: agentMd("a", { skills: ["ghost"] }) } }))).toContain(
      "unknown_skill",
    );
  });
  it("requires tier or model", async () => {
    expect(codes(await validate({ agents: { a: agentMd("a", { tier: "none" }) } }))).toContain(
      "missing_model_or_tier",
    );
  });
  it("accepts an explicit model without a tier", async () => {
    const result = await validate({
      agents: { a: agentMd("a", { tier: "none", extra: "model: p/m" }) },
    });
    expect(result.errors).toEqual([]);
  });
  it("rejects a tier that is not in the profile", async () => {
    expect(codes(await validate({ agents: { a: agentMd("a", { tier: "huge" }) } }))).toContain(
      "unknown_tier",
    );
  });
  it("skips the tier check with a warning when the tier set is empty", async () => {
    const result = await validate(
      { agents: { a: agentMd("a", { tier: "huge" }) } },
      { ...context, tiers: new Set() },
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((w) => w.code === "tiers_unchecked")).toBe(true);
  });
  it("rejects a non-empty extensions list", async () => {
    expect(
      (await validate({ agents: { a: agentMd("a", { extra: "extensions: [x]" }) } })).errors.some(
        (e) => e.message.includes("extensions"),
      ),
    ).toBe(true);
  });
});

describe("rule 4: result schemas", () => {
  const withResult = (body: string) =>
    ["---", "name: a", "description: d", "tier: mid", "tools: []", body, "---", "p", ""].join("\n");
  it("rejects a result that is not an object schema with properties and required", async () => {
    expect(
      codes(await validate({ agents: { a: withResult("result:\n  type: string") } })),
    ).toContain("invalid_result_schema");
    expect(
      codes(
        await validate({ agents: { a: withResult("result:\n  type: object\n  properties: {}") } }),
      ),
    ).toContain("invalid_result_schema");
  });
  it("rejects a required name that is not a property", async () => {
    const body =
      "result:\n  type: object\n  properties:\n    x:\n      type: string\n  required: [y]";
    expect(codes(await validate({ agents: { a: withResult(body) } }))).toContain(
      "invalid_result_schema",
    );
  });
  const noStatus = [
    "---",
    "name: nostatus",
    "description: d",
    "tier: mid",
    "tools: []",
    "result:",
    "  type: object",
    "  properties:",
    "    ok:",
    "      type: boolean",
    "  required: [ok]",
    "---",
    "p",
    "",
  ].join("\n");
  it("requires a status enum for a loop until agent", async () => {
    const result = await validate({
      agents: { nostatus: noStatus },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - loop: l",
          "    max_iterations: 2",
          "    until: ${{ steps.s.result.ok == true }}",
          "    on_exhausted: fail",
          "    steps:",
          "      - id: s",
          "        agent: nostatus",
        ),
      },
    });
    expect(codes(result)).toContain("missing_status_enum");
  });
  it("requires a status enum for a plan reviewer and a review agent", async () => {
    const result = await validate({
      agents: { nostatus: noStatus, planner: agentMd("planner") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: p",
          "    plan: { planner: planner, reviewers: [nostatus], max_rounds: 1, on_exhausted: fail }",
        ),
        v: lines(
          "name: v",
          "steps:",
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
          "policies:",
          "  strict:",
          "    review: { agent: nostatus }",
        ),
      },
    });
    expect(
      result.errors.filter((e) => e.code === "missing_status_enum").length,
    ).toBeGreaterThanOrEqual(2);
  });
  it("checks the agents named by an execute_plan step's policies", async () => {
    const result = await validate({
      agents: { planner: agentMd("planner"), nostatus: noStatus },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
          "  - id: e",
          "    execute_plan: p",
          "    policies:",
          "      builder:",
          "        review: { agent: nostatus }",
          "        diagnostic: { agent: missing }",
        ),
      },
    });
    expect(result.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["missing_status_enum", "unknown_agent"]),
    );
  });
  it("does not require status for an agent whose result is only used by an if", async () => {
    const result = await validate({
      agents: { nostatus: noStatus, a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: s",
          "    agent: nostatus",
          "  - id: t",
          "    agent: a",
          "    if: ${{ steps.s.result.ok == true }}",
        ),
      },
    });
    expect(result.errors).toEqual([]);
  });
});

describe("rule 5: workflow references", () => {
  const wf = (...steps: string[]) =>
    lines("name: w", "steps:", ...steps, "punch_outs:", "  human:", "    message: m");
  it("rejects duplicate step ids and loop names", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: { w: wf("  - id: s", "    agent: a", "  - id: s", "    agent: a") },
    });
    expect(codes(result)).toContain("duplicate_step_id");
  });
  it("rejects an unknown check", async () => {
    expect(
      codes(
        await validate({ agents: okAgents, workflows: { w: wf("  - id: c", "    check: nope") } }),
      ),
    ).toContain("unknown_check");
  });
  it("rejects an unknown agent in an agent step, planner, reviewer, review, and diagnostic", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: s",
          "    agent: ghost1",
          "  - id: p",
          "    plan: { planner: ghost2, reviewers: [ghost3], max_rounds: 1, on_exhausted: fail }",
          "policies:",
          "  x:",
          "    review: { agent: ghost4 }",
          "    diagnostic: { agent: ghost5 }",
        ),
      },
    });
    expect(result.errors.filter((e) => e.code === "unknown_agent")).toHaveLength(5);
  });
  it("requires scope_from to name an earlier plan step", async () => {
    const plan = "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }";
    const ok = await validate({
      agents: okAgents,
      workflows: {
        w: wf("  - id: p", plan, "  - id: s", "    agent: a", "    scope_from: p"),
      },
    });
    expect(codes(ok)).not.toContain("invalid_scope_from");
    const bad = await validate({
      agents: okAgents,
      workflows: {
        w: wf("  - id: s", "    agent: a", "    scope_from: p", "  - id: p", plan),
      },
    });
    expect(codes(bad)).toContain("invalid_scope_from");
  });
  it("requires execute_plan to name an earlier plan step, including one inside an earlier loop body", async () => {
    const later = await validate({
      agents: okAgents,
      workflows: {
        w: wf(
          "  - id: e",
          "    execute_plan: p",
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
        ),
      },
    });
    expect(codes(later)).toContain("no_plan_step");
    const notPlan = await validate({
      agents: okAgents,
      workflows: {
        w: wf(
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
          "  - id: s",
          "    agent: a",
          "  - id: e",
          "    execute_plan: s",
        ),
      },
    });
    expect(codes(notPlan)).toContain("invalid_execute_plan");
    const inLoop = await validate({
      agents: okAgents,
      workflows: {
        w: wf(
          "  - loop: l",
          "    max_iterations: 1",
          "    until: ${{ steps.r.result.status == 'pass' }}",
          "    on_exhausted: fail",
          "    steps:",
          "      - id: p",
          "        plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
          "      - id: r",
          "        agent: qa",
          "  - id: e",
          "    execute_plan: p",
        ),
      },
    });
    expect(inLoop.errors).toEqual([]);
  });
  it("requires a punch_out or on_exhausted to name a declared punch-out or fail", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: wf(
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: missing }",
          "  - id: q",
          "    punch_out: nowhere",
          "  - id: ok",
          "    punch_out: human",
        ),
      },
    });
    expect(result.errors.filter((e) => e.code === "unknown_punch_out")).toHaveLength(2);
  });
  it("[AC1] accepts an agent step on_exhausted naming a declared punch-out", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: wf("  - id: s", "    agent: a", "    on_exhausted: human"),
      },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
  it("[AC2] rejects an agent step on_exhausted naming an undeclared punch-out", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: wf("  - id: s", "    agent: a", "    on_exhausted: nowhere"),
      },
    });
    expect(codes(result)).toContain("unknown_punch_out");
  });
  it("rejects an unknown action, in steps and on_failure", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: x",
          "    actions: [explode]",
          "on_failure:",
          "  actions: [implode]",
        ),
      },
    });
    expect(result.errors.filter((e) => e.code === "unknown_action")).toHaveLength(2);
  });
  it("accepts known guards, gate prefixes, and command guards, and rejects an unknown guard", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: s",
          "    agent: a",
          "    guards:",
          "      pre: [schema, bogus]",
          "      post: [scope, gates.final, 'gates_run:unit', { command: { name: lint, run: pnpm lint } }]",
        ),
      },
    });
    expect(result.errors.filter((e) => e.code === "unknown_guard")).toHaveLength(1);
    expect(result.errors.find((e) => e.code === "unknown_guard")?.message).toContain("bogus");
  });
  it("rejects a command guard with a blank name or command", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: s",
          "    agent: a",
          "    guards:",
          "      post: [{ command: { name: ' ', run: ' ' } }]",
        ),
      },
    });
    expect(codes(result)).toContain("invalid_guard");
  });
});

describe("rule 6: conditions", () => {
  const wf = (cond: string) =>
    lines(
      "name: w",
      "steps:",
      "  - id: s",
      "    agent: a",
      `    if: "${cond}"`,
      "  - id: t",
      "    agent: a",
      `    if: "${cond}"`,
    );
  const run = (cond: string) =>
    validate({
      agents: { a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: first",
          "    agent: a",
          "  - id: second",
          "    agent: a",
          `    if: "${cond}"`,
          "  - id: third",
          "    agent: a",
        ),
      },
    });
  it("rejects a condition that does not parse", async () => {
    expect(codes(await run("steps.first.result.status == 'pass'"))).toContain("invalid_condition");
  });
  it("rejects a reference to an unknown step", async () => {
    expect(codes(await run("${{ steps.ghost.result.status == 'pass' }}"))).toContain(
      "condition_unknown_step",
    );
  });
  it("rejects a reference to a later step", async () => {
    expect(codes(await run("${{ steps.third.result.status == 'pass' }}"))).toContain(
      "condition_later_step",
    );
  });
  it("rejects a reference to the step itself", async () => {
    expect(codes(await run("${{ steps.second.result.status == 'pass' }}"))).toContain(
      "condition_later_step",
    );
  });
  it("rejects an undeclared field", async () => {
    expect(codes(await run("${{ steps.first.result.nope == 'x' }}"))).toContain(
      "condition_unknown_field",
    );
  });
  it("rejects a field that is neither an enum nor a boolean", async () => {
    const free = [
      "---",
      "name: free",
      "description: d",
      "tier: mid",
      "tools: []",
      "result:",
      "  type: object",
      "  properties:",
      "    note:",
      "      type: string",
      "  required: [note]",
      "---",
      "p",
      "",
    ].join("\n");
    const result = await validate({
      agents: { free, a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: f",
          "    agent: free",
          "  - id: g",
          "    agent: a",
          "    if: ${{ steps.f.result.note == 'x' }}",
        ),
      },
    });
    expect(codes(result)).toContain("condition_field_type");
  });
  it("rejects a reference to a step with no result, such as a punch-out", async () => {
    const result = await validate({
      agents: { a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: p",
          "    punch_out: human",
          "  - id: g",
          "    agent: a",
          "    if: ${{ steps.p.result.status == 'x' }}",
          "punch_outs:",
          "  human:",
          "    message: m",
        ),
      },
    });
    expect(codes(result)).toContain("condition_no_result");
  });
  it("resolves a condition on a plan step against the planner's result schema (spec 16 R2)", async () => {
    const planner = agentMd("planner", {
      extra: "",
    }).replace("enum: [pass, fail]", "enum: [ok, blocked]");
    const wf = (literal: string) =>
      lines(
        "name: w",
        "steps:",
        "  - id: plan",
        "    plan:",
        "      planner: planner",
        "      reviewers: []",
        "      max_rounds: 2",
        "      on_exhausted: fail",
        "  - id: g",
        "    agent: a",
        `    if: \${{ steps.plan.result.status == '${literal}' }}`,
      );
    const ok = await validate({
      agents: { planner, a: agentMd("a") },
      workflows: { w: wf("blocked") },
    });
    expect(codes(ok)).not.toContain("condition_no_result");
    expect(codes(ok)).not.toContain("condition_literal");
    const bad = await validate({
      agents: { planner, a: agentMd("a") },
      workflows: { w: wf("maybe") },
    });
    expect(codes(bad)).toContain("condition_literal");
  });
  it("accepts a check status, and checks the status values it declares", async () => {
    const ok = await validate({
      agents: { a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: c",
          "    check: issue_standard",
          "  - id: g",
          "    agent: a",
          "    if: ${{ steps.c.result.status == 'conforming' }}",
        ),
      },
    });
    expect(ok.errors).toEqual([]);
  });
  describe("condition literals (review)", () => {
    const flagged = [
      "---",
      "name: flagged",
      "description: d",
      "tier: mid",
      "tools: []",
      "result:",
      "  type: object",
      "  properties:",
      "    status:",
      "      type: string",
      "      enum: [pass, fail]",
      "    clean:",
      "      type: boolean",
      "  required: [status]",
      "---",
      "p",
      "",
    ].join("\n");
    const agentFlow = (cond: string) =>
      validate({
        agents: { flagged, a: agentMd("a") },
        workflows: {
          w: lines(
            "name: w",
            "steps:",
            "  - id: f",
            "    agent: flagged",
            "  - id: g",
            "    agent: a",
            `    if: "${cond}"`,
          ),
        },
      });
    const checkFlow = (cond: string) =>
      validate({
        agents: { a: agentMd("a") },
        workflows: {
          w: lines(
            "name: w",
            "steps:",
            "  - id: c",
            "    check: issue_standard",
            "  - id: g",
            "    agent: a",
            `    if: "${cond}"`,
          ),
        },
      });
    it("rejects a literal that is not in the field's enum", async () => {
      expect(codes(await agentFlow("${{ steps.f.result.status == 'aproved' }}"))).toContain(
        "condition_literal",
      );
      expect(codes(await agentFlow("${{ steps.f.result.status != 'aproved' }}"))).toContain(
        "condition_literal",
      );
    });
    it("rejects a non-boolean literal for a boolean field", async () => {
      expect(codes(await agentFlow("${{ steps.f.result.clean == 'yes' }}"))).toContain(
        "condition_literal",
      );
      expect(codes(await agentFlow("${{ steps.f.result.clean == 3 }}"))).toContain(
        "condition_literal",
      );
    });
    it("rejects a literal that is not one of the check's status values", async () => {
      expect(codes(await checkFlow("${{ steps.c.result.status == 'conformant' }}"))).toContain(
        "condition_literal",
      );
    });
    it("accepts declared enum values, booleans, and check statuses", async () => {
      expect((await agentFlow("${{ steps.f.result.status == 'pass' }}")).errors).toEqual([]);
      expect((await agentFlow("${{ steps.f.result.clean != false }}")).errors).toEqual([]);
      expect((await checkFlow("${{ steps.c.result.status == 'nonconforming' }}")).errors).toEqual(
        [],
      );
    });
  });
  it("makes a loop body step visible to later steps and to until, but not to the loop's own if", async () => {
    const loop = (ifLine: string[]) =>
      lines(
        "name: w",
        "steps:",
        "  - loop: l",
        ...ifLine,
        "    max_iterations: 2",
        "    until: ${{ steps.r.result.status == 'pass' }}",
        "    on_exhausted: fail",
        "    steps:",
        "      - id: r",
        "        agent: a",
        "  - id: after",
        "    agent: a",
        "    if: ${{ steps.r.result.status == 'pass' }}",
      );
    expect(
      (await validate({ agents: { a: agentMd("a") }, workflows: { w: loop([]) } })).errors,
    ).toEqual([]);
    const bad = await validate({
      agents: { a: agentMd("a") },
      workflows: { w: loop(["    if: ${{ steps.r.result.status == 'pass' }}"]) },
    });
    expect(codes(bad)).toContain("condition_later_step");
  });
  it("rejects an until that does not parse", async () => {
    const result = await validate({
      agents: { a: agentMd("a") },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - loop: l",
          "    max_iterations: 1",
          "    until: done",
          "    on_exhausted: fail",
          "    steps:",
          "      - id: r",
          "        agent: a",
        ),
      },
    });
    expect(codes(result)).toContain("invalid_condition");
  });
  void wf;
});

describe("rule 7: loops and plans carry their bounds", () => {
  it("reports a loop without max_iterations, until, or on_exhausted, and a plan without max_rounds", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - loop: l",
          "    steps:",
          "      - id: r",
          "        agent: a",
          "  - id: p",
          "    plan: { planner: planner, on_exhausted: fail }",
        ),
      },
    });
    const text = result.errors.map((e) => e.message).join("\n");
    for (const field of ["max_iterations", "until", "on_exhausted", "max_rounds"])
      expect(text).toContain(field);
  });
  it("rejects a non-positive max_iterations", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - loop: l",
          "    max_iterations: 0",
          "    until: ${{ steps.r.result.status == 'pass' }}",
          "    on_exhausted: fail",
          "    steps:",
          "      - id: r",
          "        agent: qa",
        ),
      },
    });
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe("rules 8 and 9: planners and plan presence", () => {
  it("rejects a plannable planner agent", async () => {
    const result = await validate({
      agents: { planner: agentMd("planner", { plannable: true }) },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: p",
          "    plan: { planner: planner, max_rounds: 1, on_exhausted: fail }",
        ),
      },
    });
    expect(codes(result)).toContain("planner_plannable");
  });
  it("rejects execute_plan when the workflow has no plan step", async () => {
    const result = await validate({
      agents: okAgents,
      workflows: { w: lines("name: w", "steps:", "  - id: e", "    execute_plan: p") },
    });
    expect(codes(result)).toContain("no_plan_step");
  });
});

describe("all errors are reported together (D11)", () => {
  it("returns every error of a broken set in one pass, each with a code, message, and locator", async () => {
    const result = await validate({
      agents: {
        Bad: agentMd("Bad", { tools: "[teleport]" }),
        a: agentMd("a", { skills: ["ghost"] }),
      },
      workflows: {
        w: lines(
          "name: w",
          "steps:",
          "  - id: c",
          "    check: nope",
          "  - id: s",
          "    agent: ghost",
        ),
      },
    });
    expect(new Set(codes(result))).toEqual(
      new Set(["invalid_name", "unknown_tool", "unknown_skill", "unknown_check", "unknown_agent"]),
    );
    for (const error of result.errors) {
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.locator.length).toBeGreaterThan(0);
    }
  });
});

void RESULT_SCHEMA;

describe("rule 6: list-form if and loop-body reads of a later step", () => {
  const agents = { a: agentMd("a") };
  const wf = (...l: string[]) => validate({ agents, workflows: { w: lines(...l) } });

  // [engine-conditions] a list-form `if` is accepted when every item is a valid condition on an earlier step.
  it("accepts a list-form if whose items all reference earlier steps", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - id: first",
      "    agent: a",
      "  - id: second",
      "    agent: a",
      "    if:",
      "      - \"${{ steps.first.result.status == 'pass' }}\"",
      "      - \"${{ steps.first.result.status != 'fail' }}\"",
    );
    expect(result.errors).toEqual([]);
  });

  // [engine-conditions] every item of a list-form `if` is checked, not only the first.
  it("rejects a list-form if when a later item does not parse", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - id: first",
      "    agent: a",
      "  - id: second",
      "    agent: a",
      "    if:",
      "      - \"${{ steps.first.result.status == 'pass' }}\"",
      "      - steps.first.result.status == 'pass'",
    );
    expect(codes(result)).toContain("invalid_condition");
  });

  // [engine-conditions] every item of a list-form `if` is checked against the step it names.
  it("rejects a list-form if whose item references a later step", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - id: first",
      "    agent: a",
      "  - id: second",
      "    agent: a",
      "    if:",
      "      - \"${{ steps.first.result.status == 'pass' }}\"",
      "      - \"${{ steps.third.result.status == 'pass' }}\"",
      "  - id: third",
      "    agent: a",
    );
    expect(codes(result)).toContain("condition_later_step");
  });

  // [engine-conditions] an empty list is not a condition list.
  it("rejects an empty list-form if", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - id: first",
      "    agent: a",
      "  - id: second",
      "    agent: a",
      "    if: []",
    );
    expect(codes(result)).toContain("invalid_field");
  });

  // [engine-conditions] a loop body step may reference a later step of the same loop.
  it("accepts a loop body step that reads a later step of the same loop", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - loop: qa",
      "    max_iterations: 2",
      "    until: \"${{ steps.review.result.status == 'pass' }}\"",
      "    on_exhausted: fail",
      "    steps:",
      "      - id: fix",
      "        agent: a",
      "        if: \"${{ steps.review.result.status == 'fail' }}\"",
      "      - id: review",
      "        agent: a",
    );
    expect(result.errors).toEqual([]);
  });

  // [engine-conditions] a loop body step may not read a later step outside its loop.
  it("rejects a loop body step that reads a later step after the loop", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - loop: qa",
      "    max_iterations: 2",
      "    until: \"${{ steps.review.result.status == 'pass' }}\"",
      "    on_exhausted: fail",
      "    steps:",
      "      - id: fix",
      "        agent: a",
      "        if: \"${{ steps.after.result.status == 'fail' }}\"",
      "      - id: review",
      "        agent: a",
      "  - id: after",
      "    agent: a",
    );
    expect(codes(result)).toContain("condition_later_step");
  });

  // [engine-conditions] a loop body step may not read a later step inside another loop.
  it("rejects a loop body step that reads a later step in another loop", async () => {
    const result = await wf(
      "name: w",
      "steps:",
      "  - loop: qa",
      "    max_iterations: 2",
      "    until: \"${{ steps.review.result.status == 'pass' }}\"",
      "    on_exhausted: fail",
      "    steps:",
      "      - id: fix",
      "        agent: a",
      "        if: \"${{ steps.other.result.status == 'fail' }}\"",
      "      - id: review",
      "        agent: a",
      "  - loop: second",
      "    max_iterations: 2",
      "    until: \"${{ steps.other.result.status == 'pass' }}\"",
      "    on_exhausted: fail",
      "    steps:",
      "      - id: other",
      "        agent: a",
    );
    expect(codes(result)).toContain("condition_later_step");
  });
});
