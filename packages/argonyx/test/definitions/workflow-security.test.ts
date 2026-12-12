import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AgentDef, DefinitionSet, WorkflowDef } from "../../src/definitions/resolve.js";
import type {
  AgentStep,
  GuardRef,
  Policy,
  Step,
  WorkflowDoc,
} from "../../src/definitions/schemas.js";
import {
  validateWorkflowSecurity,
  WORKFLOW_RULE_IDS,
  type WorkflowFinding,
} from "../../src/definitions/workflow-security.js";
import { loadLibrary } from "../library/support.js";

const PROV = {
  layer: "project" as const,
  locator: "projects/arg/workflows/fixture/workflow.yaml",
  contentHash: "hash",
  statusHash: "status",
};

function agent(name: string, tools: string[]): AgentDef {
  return {
    kind: "agent",
    name,
    description: `${name} agent`,
    tools,
    skills: [],
    result: {},
    plannable: false,
    projectContext: true,
    prompt: "",
    provenance: PROV,
  };
}

const AGENTS = [
  agent("builder", ["read", "grep", "find", "ls", "edit", "write", "bash"]),
  agent("validator", ["read", "grep", "find", "ls"]),
];

function agentStep(id: string, extra: Partial<AgentStep> = {}): AgentStep {
  return { kind: "agent", id, agent: "builder", commit: false, context: "fresh", ...extra };
}

function workflow(name: string, steps: Step[], extra: Partial<WorkflowDoc> = {}): WorkflowDef {
  return { kind: "workflow", name, steps, punchOuts: {}, provenance: PROV, ...extra };
}

function setOf(...workflows: WorkflowDef[]): DefinitionSet {
  return {
    agents: new Map(AGENTS.map((a) => [a.name, a])),
    skills: new Map(),
    workflows: new Map(workflows.map((w) => [w.name, w])),
    builtInLibraryHash: "library",
  };
}

const COMMAND: GuardRef = { command: { name: "lint", run: "pnpm lint" } };

function run(set: DefinitionSet, options?: Parameters<typeof validateWorkflowSecurity>[1]) {
  let findings: WorkflowFinding[] = [];
  expect(() => {
    findings = validateWorkflowSecurity(set, options);
  }).not.toThrow();
  return findings;
}

function findingFor(findings: WorkflowFinding[], id: string): WorkflowFinding | undefined {
  return findings.find((f) => f.id === id);
}

describe("workflow security validator (configuration validation)", () => {
  describe("run_input_as_named_input", () => {
    it("[AC1] names the exact step path and a non-empty change for run.input in agent inputs", () => {
      const set = setOf(
        workflow("risky", [
          agentStep("ask", {
            agent: "validator",
            inputs: { issue: "${{ run.input }}" },
            guards: { post: ["schema"] },
          }),
        ]),
      );
      const findings = run(set);
      const finding = findingFor(findings, "run_input_as_named_input");
      expect(finding).toBeDefined();
      expect(finding?.stepPath).toBe("steps[0]");
      expect(finding?.change.length).toBeGreaterThan(0);
      expect(finding?.message).toContain("issue");
      expect(findings.map((f) => f.id)).toEqual(["run_input_as_named_input"]);
    });

    it("[AC1] reports the nested step path inside a loop", () => {
      const set = setOf(
        workflow("nested", [
          {
            kind: "loop",
            id: "qa",
            maxIterations: 2,
            until: "${{ steps.ask.result.status == 'ok' }}",
            onExhausted: "fail",
            steps: [
              { kind: "actions", id: "noop", actions: [{ name: "set_marker" }] },
              agentStep("ask", {
                agent: "validator",
                inputs: { issue: "${{ run.input }}" },
                guards: { post: ["schema"] },
              }),
            ],
          },
        ]),
      );
      const finding = findingFor(run(set), "run_input_as_named_input");
      expect(finding?.stepPath).toBe("steps[0].steps[1]");
    });

    it("does not flag other step artifacts as run input", () => {
      const set = setOf(
        workflow("clean-inputs", [
          agentStep("first", {
            agent: "validator",
            guards: { post: ["schema"] },
          }),
          agentStep("second", {
            agent: "validator",
            inputs: { plan: "${{ steps.first.artifact }}" },
            guards: { post: ["schema"] },
          }),
        ]),
      );
      expect(findingFor(run(set), "run_input_as_named_input")).toBeUndefined();
    });
  });

  describe("write_tools_without_post_guard", () => {
    it("[AC1] flags a write-tool agent whose only guard is a pre guard", () => {
      const set = setOf(
        workflow("pre-only", [agentStep("build", { guards: { pre: ["schema"] } })]),
      );
      const finding = findingFor(run(set), "write_tools_without_post_guard");
      expect(finding?.stepPath).toBe("steps[0]");
      expect(finding?.change.length).toBeGreaterThan(0);
    });

    it("accepts a command guard in guards.post", () => {
      const set = setOf(
        workflow("command-post", [agentStep("build", { guards: { post: [COMMAND] } })]),
      );
      expect(findingFor(run(set), "write_tools_without_post_guard")).toBeUndefined();
    });
  });

  describe("commit_without_scope_guard", () => {
    it("[AC1] flags a commit step with no scope guard in guards.post", () => {
      const set = setOf(
        workflow("commit-no-scope", [
          agentStep("fix", { commit: true, guards: { post: ["schema"] } }),
        ]),
      );
      const finding = findingFor(run(set), "commit_without_scope_guard");
      expect(finding?.stepPath).toBe("steps[0]");
      expect(finding?.change.length).toBeGreaterThan(0);
    });

    it("does not flag a commit step that has the scope guard", () => {
      const set = setOf(
        workflow("commit-scope", [
          agentStep("fix", { commit: true, guards: { post: ["schema", "scope"] } }),
        ]),
      );
      expect(findingFor(run(set), "commit_without_scope_guard")).toBeUndefined();
    });
  });

  describe("agent_step_without_gates_or_guard", () => {
    it("[AC1] flags an agent step with a pre guard only", () => {
      const set = setOf(
        workflow("pre-only-agent", [
          agentStep("check", { agent: "validator", guards: { pre: ["schema"] } }),
        ]),
      );
      const finding = findingFor(run(set), "agent_step_without_gates_or_guard");
      expect(finding?.stepPath).toBe("steps[0]");
      expect(finding?.change.length).toBeGreaterThan(0);
    });

    it("accepts a command guard in guards.post", () => {
      const set = setOf(
        workflow("command-post-agent", [
          agentStep("check", { agent: "validator", guards: { post: [COMMAND] } }),
        ]),
      );
      expect(findingFor(run(set), "agent_step_without_gates_or_guard")).toBeUndefined();
    });

    it("accepts a step with gates and no guard", () => {
      const set = setOf(
        workflow("gates-only", [agentStep("check", { agent: "validator", gates: "final" })]),
      );
      expect(findingFor(run(set), "agent_step_without_gates_or_guard")).toBeUndefined();
    });
  });

  describe("unreachable_punch_out", () => {
    const punchOuts = { ask: { message: "a" }, lost: { message: "b" } };

    it("[AC1] flags a declared punch-out that no step reaches", () => {
      const set = setOf(
        workflow("orphan", [{ kind: "punch_out", id: "ask-step", punchOut: "ask" }], { punchOuts }),
      );
      const finding = findingFor(run(set), "unreachable_punch_out");
      expect(finding?.stepPath).toBe("punch_outs.lost");
      expect(finding?.change.length).toBeGreaterThan(0);
      expect(findingFor(run(set), "unreachable_punch_out")?.message).toContain("lost");
      expect(run(set).filter((f) => f.id === "unreachable_punch_out")).toHaveLength(1);
    });

    it("does not flag a punch-out reached by a punch_out step", () => {
      const set = setOf(
        workflow("reach-a", [{ kind: "punch_out", id: "ask-step", punchOut: "ask" }], {
          punchOuts: { ask: { message: "a" } },
        }),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by a loop on_exhausted", () => {
      const set = setOf(
        workflow(
          "reach-b",
          [
            {
              kind: "loop",
              id: "qa",
              maxIterations: 2,
              until: "${{ steps.ask.result.status == 'ok' }}",
              onExhausted: "ask",
              steps: [],
            },
          ],
          { punchOuts: { ask: { message: "a" } } },
        ),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("[AC3] does not flag a punch-out named only by an agent on_exhausted", () => {
      const set = setOf(
        workflow("reach-agent", [agentStep("s", { onExhausted: "ask" })], {
          punchOuts: { ask: { message: "a" } },
        }),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by an execute_plan on_exhausted", () => {
      const set = setOf(
        workflow(
          "reach-c",
          [{ kind: "execute_plan", id: "exec", executePlan: "plan", onExhausted: "ask" }],
          { punchOuts: { ask: { message: "a" } } },
        ),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by a plan step on_exhausted", () => {
      const set = setOf(
        workflow(
          "reach-d",
          [
            {
              kind: "plan",
              id: "plan",
              plan: { planner: "validator", reviewers: [], maxRounds: 2, onExhausted: "ask" },
            },
          ],
          { punchOuts: { ask: { message: "a" } } },
        ),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by a pause_on_replan guard on an agent step", () => {
      const set = setOf(
        workflow(
          "reach-e",
          [
            agentStep("fix", {
              commit: true,
              guards: { post: ["schema", "scope", "pause_on_replan:ask"] },
            }),
          ],
          { punchOuts: { ask: { message: "a" } } },
        ),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by a pause_on_replan guard in execute_plan policies", () => {
      const policies: Record<string, Policy> = {
        builder: { guards: { post: ["schema", "pause_on_replan:ask"] } },
      };
      const set = setOf(
        workflow(
          "reach-policy",
          [{ kind: "execute_plan", id: "exec", executePlan: "plan", policies }],
          { punchOuts: { ask: { message: "a" } } },
        ),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });

    it("does not flag a punch-out named by a pause_on_replan guard in workflow policies", () => {
      const set = setOf(
        workflow("reach-wf-policy", [], {
          punchOuts: { ask: { message: "a" } },
          policies: { builder: { guards: { post: ["pause_on_replan:ask"] } } },
        }),
      );
      expect(findingFor(run(set), "unreachable_punch_out")).toBeUndefined();
    });
  });

  describe("severity and ordering", () => {
    const risky = () =>
      setOf(
        workflow("risky", [
          agentStep("ask", {
            agent: "validator",
            inputs: { issue: "${{ run.input }}" },
            guards: { post: ["schema"] },
          }),
        ]),
      );

    it("reports warning severity by default", () => {
      const finding = findingFor(run(risky()), "run_input_as_named_input");
      expect(finding?.severity).toBe("warning");
    });

    it("reports the severity given for a rule id", () => {
      const finding = findingFor(
        run(risky(), { severities: { run_input_as_named_input: "error" } }),
        "run_input_as_named_input",
      );
      expect(finding?.severity).toBe("error");
    });

    it("covers every rule id with a stable id list", () => {
      expect([...WORKFLOW_RULE_IDS]).toEqual([
        "run_input_as_named_input",
        "write_tools_without_post_guard",
        "commit_without_scope_guard",
        "agent_step_without_gates_or_guard",
        "unreachable_punch_out",
      ]);
    });
  });

  describe("determinism and purity", () => {
    it("[AC5] two runs on the same in-memory input return deeply equal findings", () => {
      const set = setOf(
        workflow(
          "mixed",
          [
            agentStep("ask", {
              agent: "validator",
              inputs: { issue: "${{ run.input }}" },
            }),
            agentStep("fix", { commit: true, guards: { pre: ["schema"] } }),
          ],
          { punchOuts: { lost: { message: "b" } } },
        ),
      );
      const first = run(set);
      const second = run(set);
      expect(first.length).toBeGreaterThan(0);
      expect(second).toEqual(first);
    });

    it("[AC5] the module source imports no fs, network, Pi or agent or session modules", () => {
      const source = readFileSync(
        new URL("../../src/definitions/workflow-security.ts", import.meta.url),
        "utf8",
      );
      const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(
        (m) => m[1] ?? "",
      );
      for (const specifier of specifiers) {
        expect(specifier.startsWith("node:")).toBe(false);
        expect(specifier).not.toContain("earendil");
        expect(specifier).not.toMatch(/agents?\//);
        expect(specifier).not.toContain("session");
        expect(specifier.startsWith("./") || specifier.startsWith("../")).toBe(true);
      }
      expect(source).not.toMatch(/\bfetch\s*\(/);
    });
  });

  describe("built-in library", () => {
    it("[AC2] returns an empty list for the loaded built-in library", async () => {
      const loaded = await loadLibrary();
      expect(loaded.report.problems).toEqual([]);
      expect(validateWorkflowSecurity(loaded.set)).toEqual([]);
    });
  });
});
