import { type Condition, type ConditionText, conditionList, parseCondition } from "./conditions.js";
import {
  CHECK_STATUS_VALUES,
  KNOWN_GUARD_PREFIXES,
  WORKFLOW_COMMENT_KINDS,
} from "./known-names.js";
import type { AgentDef, DefinitionSet, LoadReport, WorkflowDef } from "./resolve.js";
import type { ActionRef, GuardRef, Issue, Policy, Step } from "./schemas.js";

export interface ValidationContext {
  knownTools: Set<string>;
  /**
   * The tiers the active profile maps. Without `profile`, an empty set skips the tier check with a
   * warning; with `profile`, an empty set makes every tier an agent uses an `unknown_tier` error.
   */
  tiers: Set<string>;
  /** The active profile's name, named in tier errors. Absent when no profile was resolved. */
  profile?: string;
  knownActions: Set<string>;
  knownGuards: Set<string>;
  knownChecks: Set<string>;
  /**
   * Where the validation runs. No rule in spec 04 differs by stage, so the validator does not
   * branch on it yet; it is carried so the run-time caller (spec 13) can state which it is.
   */
  stage: "load" | "run";
}

export interface ValidationResult {
  errors: Issue[];
  warnings: Issue[];
}

/** Comment kinds a workflow may no longer name, with the kind that replaces each. */
export const RETIRED_COMMENT_KINDS: ReadonlyMap<string, string> = new Map([
  ["plan_summary", "plan_questions"],
]);

const NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

type Props = Record<string, Record<string, unknown>>;

function resultProperties(agent: AgentDef): Props | undefined {
  const props = agent.result.properties;
  return typeof props === "object" && props !== null && !Array.isArray(props)
    ? (props as Props)
    : undefined;
}

/** Rule 4: an object schema with `properties` and `required`, every required name a property. */
function resultSchemaProblem(agent: AgentDef): string | undefined {
  const schema = agent.result;
  if (schema.type !== "object") return 'result must have type "object"';
  const props = resultProperties(agent);
  if (!props || Object.keys(props).length === 0) return "result must declare properties";
  const required = schema.required;
  if (!Array.isArray(required) || required.some((r) => typeof r !== "string")) {
    return "result must list required property names";
  }
  const missing = (required as string[]).filter((name) => !(name in props));
  if (missing.length > 0)
    return `result requires ${missing.join(", ")} but does not declare ${missing.length === 1 ? "it" : "them"}`;
  return undefined;
}

function hasStatusEnum(agent: AgentDef): boolean {
  const status = resultProperties(agent)?.status;
  return (
    status !== undefined &&
    status.type === "string" &&
    Array.isArray(status.enum) &&
    status.enum.length > 0
  );
}

function enumOrBoolean(property: Record<string, unknown> | undefined): boolean {
  return property !== undefined && (Array.isArray(property.enum) || property.type === "boolean");
}

class Collector {
  readonly errors: Issue[] = [];
  readonly warnings: Issue[] = [];
  error(code: string, message: string, locator: string): void {
    this.errors.push({ code, message, locator });
  }
  warn(code: string, message: string, locator: string): void {
    this.warnings.push({ code, message, locator });
  }
}

function validateAgent(
  agent: AgentDef,
  set: DefinitionSet,
  context: ValidationContext,
  out: Collector,
): void {
  const at = (path = "") =>
    path === "" ? agent.provenance.locator : `${agent.provenance.locator}#${path}`;
  if (!NAME_PATTERN.test(agent.name)) {
    out.error(
      "invalid_name",
      `agent name "${agent.name}" must be lowercase kebab-case`,
      at("name"),
    );
  }
  for (const tool of agent.tools) {
    if (!context.knownTools.has(tool))
      out.error("unknown_tool", `agent "${agent.name}" lists unknown tool "${tool}"`, at("tools"));
  }
  for (const skill of agent.skills) {
    if (!set.skills.has(skill))
      out.error(
        "unknown_skill",
        `agent "${agent.name}" references missing skill "${skill}"`,
        at("skills"),
      );
  }
  if (agent.tier === undefined && agent.model === undefined) {
    out.error(
      "missing_model_or_tier",
      `agent "${agent.name}" needs a tier or an explicit model`,
      at(),
    );
  } else if (agent.model === undefined && agent.tier !== undefined) {
    if (context.tiers.size === 0 && context.profile === undefined) {
      out.warn(
        "tiers_unchecked",
        `no tiers are known, so tier "${agent.tier}" of agent "${agent.name}" was not checked`,
        at("tier"),
      );
    } else if (!context.tiers.has(agent.tier)) {
      const which =
        context.profile === undefined
          ? "the active profile does not define"
          : `the active profile "${context.profile}" does not map`;
      out.error(
        "unknown_tier",
        `agent "${agent.name}" uses tier "${agent.tier}", which ${which}`,
        at("tier"),
      );
    }
  }
  const problem = resultSchemaProblem(agent);
  if (problem)
    out.error("invalid_result_schema", `agent "${agent.name}": ${problem}`, at("result"));
}

function skillName(name: string, locator: string, out: Collector): void {
  if (!NAME_PATTERN.test(name))
    out.error("invalid_name", `skill name "${name}" must be lowercase kebab-case`, locator);
}

interface Walk {
  workflow: WorkflowDef;
  set: DefinitionSet;
  context: ValidationContext;
  out: Collector;
  /** Every step in the workflow by id, so a condition can tell an unknown step from a later one. */
  steps: Map<string, Step>;
  /** Steps seen so far in DFS order, which are the ones a condition may reference. */
  visible: Set<string>;
  ids: Set<string>;
  plans: Set<string>;
  needsStatus: Map<string, string>; // agent name -> why
  punchOuts: Set<string>;
}

function flatten(steps: Step[], into: Step[] = []): Step[] {
  for (const step of steps) {
    into.push(step);
    if (step.kind === "loop") flatten(step.steps, into);
  }
  return into;
}

function checkGuards(guards: GuardRef[] | undefined, locator: string, w: Walk): void {
  for (const guard of guards ?? []) {
    if (typeof guard === "string") {
      const known =
        w.context.knownGuards.has(guard) ||
        KNOWN_GUARD_PREFIXES.some((p) => guard.startsWith(p) && guard.length > p.length);
      if (!known) w.out.error("unknown_guard", `unknown guard "${guard}"`, locator);
    } else if (guard.command.name.trim() === "" || guard.command.run.trim() === "") {
      w.out.error("invalid_guard", "a command guard needs a non-empty name and run", locator);
    }
  }
}

function checkAgent(name: string, locator: string, w: Walk): AgentDef | undefined {
  const agent = w.set.agents.get(name);
  if (!agent)
    w.out.error(
      "unknown_agent",
      `workflow "${w.workflow.name}" references missing agent "${name}"`,
      locator,
    );
  return agent;
}

function checkOutcomeTarget(target: string | undefined, locator: string, w: Walk): void {
  if (target === undefined || target === "fail") return;
  if (!w.punchOuts.has(target)) {
    w.out.error(
      "unknown_punch_out",
      `"${target}" is neither "fail" nor a declared punch-out`,
      locator,
    );
  }
}

/**
 * Checks one condition or a list of them (all must hold). `later` names the steps that come after
 * this one in the same loop body: a condition inside a loop may read them, from the previous
 * iteration.
 */
function checkCondition(
  text: ConditionText,
  locator: string,
  w: Walk,
  markStatus: boolean,
  later: ReadonlySet<string>,
): void {
  for (const item of conditionList(text)) checkOneCondition(item, locator, w, markStatus, later);
}

function checkOneCondition(
  text: string,
  locator: string,
  w: Walk,
  markStatus: boolean,
  later: ReadonlySet<string>,
): void {
  const parsed = parseCondition(text);
  if (!parsed.ok) {
    w.out.error("invalid_condition", parsed.error, locator);
    return;
  }
  const c: Condition = parsed.value;
  const target = w.steps.get(c.step);
  if (!target) {
    w.out.error("condition_unknown_step", `condition references unknown step "${c.step}"`, locator);
    return;
  }
  if (!w.visible.has(c.step) && !later.has(c.step)) {
    w.out.error(
      "condition_later_step",
      `condition references step "${c.step}", which does not come earlier`,
      locator,
    );
    return;
  }
  if (target.kind === "check") {
    const values = CHECK_STATUS_VALUES[target.check];
    if (c.field !== "status" || values === undefined) {
      w.out.error(
        "condition_unknown_field",
        `check "${target.check}" declares only a status result`,
        locator,
      );
    } else if (typeof c.literal !== "string" || !values.includes(c.literal)) {
      w.out.error(
        "condition_literal",
        `check "${target.check}" status is one of ${values.join(", ")}, not ${JSON.stringify(c.literal)}`,
        locator,
      );
    }
    return;
  }
  // A plan step's result carries the planner's `status` and `risk` (spec 11), so a condition on it
  // is checked against the planner agent's result schema.
  const resultAgent =
    target.kind === "agent"
      ? target.agent
      : target.kind === "plan"
        ? target.plan.planner
        : undefined;
  if (resultAgent === undefined) {
    w.out.error(
      "condition_no_result",
      `step "${c.step}" (${target.kind}) has no result a condition can read`,
      locator,
    );
    return;
  }
  const agent = w.set.agents.get(resultAgent);
  if (!agent) return; // reported as unknown_agent
  const props = resultProperties(agent);
  const property = props?.[c.field];
  if (!property) {
    w.out.error(
      "condition_unknown_field",
      `agent "${agent.name}" declares no result field "${c.field}"`,
      locator,
    );
  } else if (!enumOrBoolean(property)) {
    w.out.error(
      "condition_field_type",
      `result field "${c.field}" of agent "${agent.name}" is neither an enum nor a boolean`,
      locator,
    );
  } else if (Array.isArray(property.enum)) {
    if (!property.enum.includes(c.literal)) {
      w.out.error(
        "condition_literal",
        `${JSON.stringify(c.literal)} is not in the enum of result field "${c.field}" of agent "${agent.name}"`,
        locator,
      );
    }
  } else if (typeof c.literal !== "boolean") {
    w.out.error(
      "condition_literal",
      `result field "${c.field}" of agent "${agent.name}" is a boolean, not compared with ${JSON.stringify(c.literal)}`,
      locator,
    );
  }
  if (markStatus) w.needsStatus.set(agent.name, `its result is used in the until of "${locator}"`);
}

/**
 * A post_comment naming a renamed kind fails validation, with the new name, so an operator copy of
 * a workflow is told what to change. A post_comment naming any other kind the comment action does
 * not support (`WORKFLOW_COMMENT_KINDS`) fails validation too, instead of failing at run time.
 */
function checkCommentKind(action: ActionRef, locator: string, out: Collector): void {
  if (action.name !== "post_comment") return;
  const kind = action.args?.kind;
  if (typeof kind !== "string") return;
  const renamed = RETIRED_COMMENT_KINDS.get(kind);
  if (renamed !== undefined) {
    out.error(
      "retired_comment_kind",
      `post_comment kind "${kind}" was renamed to "${renamed}"; change the step to kind: ${renamed}`,
      locator,
    );
    return;
  }
  if (!(WORKFLOW_COMMENT_KINDS as readonly string[]).includes(kind)) {
    out.error(
      "unsupported_comment_kind",
      `post_comment kind "${kind}" is not supported; use one of ${WORKFLOW_COMMENT_KINDS.join(", ")}`,
      locator,
    );
  }
}

function checkPolicy(name: string, policy: Policy, at: string, w: Walk): void {
  checkGuards(policy.guards?.post, `${at}.guards.post`, w);
  if (policy.review) {
    checkAgent(policy.review.agent, `${at}.review.agent`, w);
    w.needsStatus.set(policy.review.agent, `it is the review agent of policy "${name}"`);
  }
  if (policy.diagnostic) checkAgent(policy.diagnostic.agent, `${at}.diagnostic.agent`, w);
}

function walkSteps(steps: Step[], base: string, w: Walk, inLoopBody: boolean): void {
  steps.forEach((step, index) => {
    const at = `${w.workflow.provenance.locator}#${base}[${index}]`;
    // Only a loop body's later siblings may be read early (from the previous iteration).
    const later: ReadonlySet<string> = inLoopBody
      ? new Set(steps.slice(index + 1).map((s) => s.id))
      : new Set();
    const key = step.kind === "loop" ? "loop" : "id";
    if (w.ids.has(step.id)) {
      w.out.error(
        "duplicate_step_id",
        `step id "${step.id}" is used more than once`,
        `${at}.${key}`,
      );
    }
    w.ids.add(step.id);
    if (step.if !== undefined) checkCondition(step.if, `${at}.if`, w, false, later);

    switch (step.kind) {
      case "agent": {
        checkAgent(step.agent, `${at}.agent`, w);
        if (step.onExhausted !== undefined)
          checkOutcomeTarget(step.onExhausted, `${at}.on_exhausted`, w);
        if (step.scopeFrom !== undefined && !w.plans.has(step.scopeFrom)) {
          w.out.error(
            "invalid_scope_from",
            `scope_from must name an earlier plan step; "${step.scopeFrom}" is not one`,
            `${at}.scope_from`,
          );
        }
        checkGuards(step.guards?.pre, `${at}.guards.pre`, w);
        checkGuards(step.guards?.post, `${at}.guards.post`, w);
        break;
      }
      case "check": {
        if (!w.context.knownChecks.has(step.check))
          w.out.error("unknown_check", `unknown check "${step.check}"`, `${at}.check`);
        break;
      }
      case "plan": {
        const planner = checkAgent(step.plan.planner, `${at}.plan.planner`, w);
        if (planner?.plannable) {
          w.out.error(
            "planner_plannable",
            `planner agent "${planner.name}" must not be plannable`,
            `${at}.plan.planner`,
          );
        }
        for (const reviewer of step.plan.reviewers) {
          checkAgent(reviewer, `${at}.plan.reviewers`, w);
          w.needsStatus.set(reviewer, `it reviews the plan in "${step.id}"`);
        }
        checkOutcomeTarget(step.plan.onExhausted, `${at}.plan.on_exhausted`, w);
        w.plans.add(step.id);
        break;
      }
      case "execute_plan": {
        if (w.plans.size === 0) {
          w.out.error(
            "no_plan_step",
            `execute_plan needs a plan step in the workflow, and there is none`,
            `${at}.execute_plan`,
          );
        } else if (!w.plans.has(step.executePlan)) {
          w.out.error(
            "invalid_execute_plan",
            `execute_plan must name an earlier plan step; "${step.executePlan}" is not one`,
            `${at}.execute_plan`,
          );
        }
        checkOutcomeTarget(step.onExhausted, `${at}.on_exhausted`, w);
        for (const [name, p] of Object.entries(step.policies ?? {}))
          checkPolicy(name, p, `${at}.policies.${name}`, w);
        break;
      }
      case "loop": {
        checkOutcomeTarget(step.onExhausted, `${at}.on_exhausted`, w);
        w.visible.add(step.id);
        walkSteps(step.steps, `${base}[${index}].steps`, w, true);
        checkCondition(step.until, `${at}.until`, w, true, later);
        return;
      }
      case "punch_out": {
        if (!w.punchOuts.has(step.punchOut)) {
          w.out.error(
            "unknown_punch_out",
            `punch-out "${step.punchOut}" is not declared in punch_outs`,
            `${at}.punch_out`,
          );
        }
        break;
      }
      case "actions": {
        for (const action of step.actions) {
          if (!w.context.knownActions.has(action.name))
            w.out.error("unknown_action", `unknown action "${action.name}"`, `${at}.actions`);
          checkCommentKind(action, `${at}.actions`, w.out);
        }
        break;
      }
    }
    w.visible.add(step.id);
  });
}

function validateWorkflow(
  workflow: WorkflowDef,
  set: DefinitionSet,
  context: ValidationContext,
  out: Collector,
): void {
  const base = workflow.provenance.locator;
  if (!NAME_PATTERN.test(workflow.name))
    out.error(
      "invalid_name",
      `workflow name "${workflow.name}" must be lowercase kebab-case`,
      `${base}#name`,
    );
  const steps = new Map<string, Step>();
  for (const step of flatten(workflow.steps)) {
    if (!steps.has(step.id)) steps.set(step.id, step);
  }
  const w: Walk = {
    workflow,
    set,
    context,
    out,
    steps,
    visible: new Set(),
    ids: new Set(),
    plans: new Set(),
    needsStatus: new Map(),
    punchOuts: new Set(Object.keys(workflow.punchOuts)),
  };
  // Plans are registered as the walk reaches them, so a later plan does not satisfy an earlier execute_plan.
  walkSteps(workflow.steps, "steps", w, false);
  for (const action of workflow.onFailure?.actions ?? []) {
    if (!context.knownActions.has(action.name))
      out.error("unknown_action", `unknown action "${action.name}"`, `${base}#on_failure.actions`);
    checkCommentKind(action, `${base}#on_failure.actions`, out);
  }
  for (const [name, policy] of Object.entries(workflow.policies ?? {})) {
    checkPolicy(name, policy, `${base}#policies.${name}`, w);
  }
  for (const [name, why] of w.needsStatus) {
    const agent = set.agents.get(name);
    if (agent && !hasStatusEnum(agent)) {
      out.error(
        "missing_status_enum",
        `agent "${name}" must declare a string "status" property with an enum in its result because ${why}`,
        agent.provenance.locator,
      );
    }
  }
}

/**
 * One validation pass (spec 04 D11). Load-time problems (required fields, unknown keys,
 * duplicate names, bad bounds) arrive through `report` and are folded in, so every error of a
 * definition set is reported together.
 */
export function validateDefinitions(
  set: DefinitionSet,
  context: ValidationContext,
  report?: LoadReport,
): ValidationResult {
  const out = new Collector();
  for (const problem of report?.problems ?? [])
    out.error(problem.code, problem.message, problem.locator);
  for (const warning of report?.warnings ?? [])
    out.warn(warning.code, warning.message, warning.locator);
  for (const agent of set.agents.values()) validateAgent(agent, set, context, out);
  for (const skill of set.skills.values()) skillName(skill.name, skill.provenance.locator, out);
  for (const workflow of set.workflows.values()) validateWorkflow(workflow, set, context, out);
  return { errors: out.errors, warnings: out.warnings };
}
