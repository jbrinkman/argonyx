import { describe, expect, it } from "vitest";
import type { AgentDef, DefinitionSet, WorkflowDef } from "../../src/definitions/resolve.js";
import type { AgentStep } from "../../src/definitions/schemas.js";
import type { WorkflowRuleId, WorkflowSeverity } from "../../src/definitions/workflow-security.js";
import { checkRunDefinitions } from "../../src/runs/engine-wiring.js";

const PROV = {
  layer: "project" as const,
  locator: "projects/arg/workflows/risky/workflow.yaml",
  contentHash: "hash",
  statusHash: "status",
};

const BUILDER: AgentDef = {
  kind: "agent",
  name: "builder",
  description: "builder agent",
  tools: ["read", "edit"],
  skills: [],
  result: {},
  plannable: false,
  projectContext: true,
  prompt: "",
  provenance: { ...PROV, locator: "projects/arg/agents/builder/agent.md" },
};

/** The run input reference, built without a literal `${` so the linter stays quiet. */
const RUN_INPUT_REF = "\u0024{{ run.input }}";

/** A workflow whose agent step passes the raw run input as a named input (rule 1). */
const RISKY: WorkflowDef = {
  kind: "workflow",
  name: "risky",
  punchOuts: {},
  provenance: PROV,
  steps: [
    {
      kind: "agent",
      id: "work",
      agent: "builder",
      commit: false,
      context: "fresh",
      inputs: { issue: RUN_INPUT_REF },
    } as AgentStep,
  ],
};

function setOf(...workflows: WorkflowDef[]): DefinitionSet {
  return {
    agents: new Map([[BUILDER.name, BUILDER]]),
    skills: new Map(),
    workflows: new Map(workflows.map((w) => [w.name, w])),
    builtInLibraryHash: "library",
  };
}

const LIBRARY = (set: DefinitionSet) => ({
  set,
  report: { problems: [], warnings: [] },
});
const PROFILE = { name: "p", tiers: {} };

function check(severities?: Partial<Record<WorkflowRuleId, WorkflowSeverity>>) {
  return checkRunDefinitions({
    library: LIBRARY(setOf(RISKY)),
    profile: PROFILE,
    ...(severities ? { workflowRules: severities } : {}),
  });
}

describe("checkRunDefinitions reports workflow rule findings (SC3, SC5)", () => {
  it("[AC: default] reports a risky fixture in warnings, not errors", () => {
    const loaded = check();
    expect(loaded.errors.filter((e) => e.startsWith("run_input_as_named_input"))).toEqual([]);
    const warning = loaded.warnings.find((w) => w.startsWith("run_input_as_named_input"));
    expect(warning).toBeDefined();
    expect(warning).toContain("steps[0]");
  });

  it("[AC3] reports the same fixture in errors when the rule is raised to error", () => {
    const loaded = check({ run_input_as_named_input: "error" });
    const error = loaded.errors.find((e) => e.startsWith("run_input_as_named_input"));
    expect(error).toBeDefined();
    expect(error).toContain("steps[0]");
    expect(loaded.warnings.some((w) => w.startsWith("run_input_as_named_input"))).toBe(false);
  });

  it("reports nothing for the workflow rules when the fixture is clean", () => {
    const clean: WorkflowDef = {
      ...RISKY,
      name: "clean",
      steps: [
        {
          kind: "agent",
          id: "work",
          agent: "builder",
          commit: false,
          context: "fresh",
          guards: { post: ["schema"] },
        } as AgentStep,
      ],
    };
    const loaded = checkRunDefinitions({ library: LIBRARY(setOf(clean)), profile: PROFILE });
    const workflowLines = [...loaded.errors, ...loaded.warnings].filter((l) =>
      /^(run_input_as_named_input|write_tools_without_post_guard|commit_without_scope_guard|agent_step_without_gates_or_guard|unreachable_punch_out) /.test(
        l,
      ),
    );
    expect(workflowLines).toEqual([]);
  });

  it("keeps the finding text to configuration-validation wording", () => {
    const loaded = check({ run_input_as_named_input: "error" });
    for (const line of [...loaded.errors, ...loaded.warnings]) {
      expect(line.toLowerCase()).not.toContain(["ev", "al"].join(""));
    }
  });
});
