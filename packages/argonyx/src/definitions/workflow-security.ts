import type { AgentDef, DefinitionSet, WorkflowDef } from "./resolve.js";
import type { AgentStep, GuardRef, Policy, Step } from "./schemas.js";

/**
 * Configuration validation for workflows: flags patterns that weaken Argonyx's security model.
 * Pure and deterministic. It reads an in-memory definition set and returns typed findings;
 * it never throws for an expected finding, and it does no I/O.
 */

export const WORKFLOW_RULE_IDS = [
  "run_input_as_named_input",
  "write_tools_without_post_guard",
  "commit_without_scope_guard",
  "agent_step_without_gates_or_guard",
  "unreachable_punch_out",
] as const;

export type WorkflowRuleId = (typeof WORKFLOW_RULE_IDS)[number];
export type WorkflowSeverity = "warning" | "error";

export interface WorkflowFinding {
  id: WorkflowRuleId;
  severity: WorkflowSeverity;
  /** A locator inside the workflow, for example `steps[2].steps[0]`. */
  stepPath: string;
  /** Names the workflow, then says what is wrong. */
  message: string;
  /** What to change to clear the finding. */
  change: string;
}

export interface WorkflowSecurityOptions {
  /** Severity per rule id. Rules not listed report `warning`. */
  severities?: Partial<Record<WorkflowRuleId, WorkflowSeverity>>;
}

const WRITE_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "bash"]);
const RUN_INPUT = /\$\{\{\s*run\.input\s*\}\}/;
const PAUSE_PREFIX = "pause_on_replan:";

function hasPostGuard(step: AgentStep): boolean {
  return (step.guards?.post ?? []).length > 0;
}

function hasScopeGuard(step: AgentStep): boolean {
  return (step.guards?.post ?? []).some((guard) => guard === "scope");
}

/** Visits every step depth first, with its locator. Loops are entered. */
function walkSteps(steps: Step[], prefix: string, visit: (step: Step, path: string) => void): void {
  steps.forEach((step, index) => {
    const path = prefix === "" ? `steps[${index}]` : `${prefix}.steps[${index}]`;
    visit(step, path);
    if (step.kind === "loop") walkSteps(step.steps, path, visit);
  });
}

function pauseNames(guards: GuardRef[] | undefined): string[] {
  return (guards ?? []).flatMap((guard) =>
    typeof guard === "string" && guard.startsWith(PAUSE_PREFIX)
      ? [guard.slice(PAUSE_PREFIX.length)]
      : [],
  );
}

function policyPauseNames(policies: Record<string, Policy> | undefined): string[] {
  return Object.values(policies ?? {}).flatMap((policy) => pauseNames(policy.guards?.post));
}

/** Every punch-out name a workflow reaches (rule 5). The value `fail` is not a punch-out name. */
function reachedPunchOuts(workflow: WorkflowDef): Set<string> {
  const names: string[] = [];
  walkSteps(workflow.steps, "", (step) => {
    switch (step.kind) {
      case "punch_out":
        names.push(step.punchOut);
        break;
      case "loop":
        names.push(step.onExhausted);
        break;
      case "execute_plan":
        if (step.onExhausted !== undefined) names.push(step.onExhausted);
        names.push(...policyPauseNames(step.policies));
        break;
      case "plan":
        names.push(step.plan.onExhausted);
        break;
      case "agent":
        if (step.onExhausted !== undefined) names.push(step.onExhausted);
        names.push(...pauseNames(step.guards?.pre), ...pauseNames(step.guards?.post));
        break;
      default:
        break;
    }
  });
  names.push(...policyPauseNames(workflow.policies));
  return new Set(names.filter((name) => name !== "fail"));
}

function agentStepRules(
  workflow: WorkflowDef,
  step: AgentStep,
  path: string,
  agents: Map<string, AgentDef>,
  add: (id: WorkflowRuleId, stepPath: string, message: string, change: string) => void,
): void {
  const where = `workflow "${workflow.name}" ${path}`;

  for (const [input, template] of Object.entries(step.inputs ?? {})) {
    if (RUN_INPUT.test(template)) {
      add(
        "run_input_as_named_input",
        path,
        `${where}: named input "${input}" passes \${{ run.input }} into the prompt as plain text`,
        `Remove the named input "${input}" from ${path}. The run input already reaches the agent in the fenced untrusted-data block.`,
      );
    }
  }

  const agent = agents.get(step.agent);
  if (agent?.tools.some((tool) => WRITE_TOOLS.has(tool)) && !hasPostGuard(step)) {
    add(
      "write_tools_without_post_guard",
      path,
      `${where}: agent "${step.agent}" has write tools and no post guard`,
      `Add a post guard to guards.post of ${path}, such as schema, scope or a command guard.`,
    );
  }

  if (step.commit && !hasScopeGuard(step)) {
    add(
      "commit_without_scope_guard",
      path,
      `${where}: commit step has no scope guard`,
      `Add "scope" to guards.post of ${path} so committed files are checked against the plan.`,
    );
  }

  if (step.gates === undefined && !hasPostGuard(step)) {
    add(
      "agent_step_without_gates_or_guard",
      path,
      `${where}: agent step has neither gates nor a post guard`,
      `Set gates on ${path}, or add a post guard such as schema to guards.post.`,
    );
  }
}

/** Runs the workflow rules over every workflow in the set. Findings are ordered by workflow name, step order, then rule. */
export function validateWorkflowSecurity(
  set: DefinitionSet,
  options: WorkflowSecurityOptions = {},
): WorkflowFinding[] {
  const findings: WorkflowFinding[] = [];
  const workflows = [...set.workflows.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );

  for (const workflow of workflows) {
    const local: Array<Omit<WorkflowFinding, "severity">> = [];
    const add = (id: WorkflowRuleId, stepPath: string, message: string, change: string) => {
      local.push({ id, stepPath, message, change });
    };

    walkSteps(workflow.steps, "", (step, path) => {
      if (step.kind === "agent") agentStepRules(workflow, step, path, set.agents, add);
    });

    const reached = reachedPunchOuts(workflow);
    for (const name of Object.keys(workflow.punchOuts)) {
      if (!reached.has(name)) {
        add(
          "unreachable_punch_out",
          `punch_outs.${name}`,
          `workflow "${workflow.name}": punch-out "${name}" is declared but no step reaches it`,
          `Add a punch_out step, an on_exhausted, a plan on_exhausted, or a pause_on_replan:${name} guard that names "${name}", or remove "${name}" from punch_outs.`,
        );
      }
    }

    for (const finding of local) {
      findings.push({
        ...finding,
        severity: options.severities?.[finding.id] ?? "warning",
      });
    }
  }
  return findings;
}
