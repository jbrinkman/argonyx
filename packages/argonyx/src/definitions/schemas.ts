import Type, { type Static, type TSchema } from "typebox";
import Value from "typebox/value";

/** Spec 04 R1: schemas and derived types for agents, skills, workflows, steps, policies, guards, actions, limits. */

export type Layer = "project" | "user" | "built_in";
export type JsonSchema = Record<string, unknown>;

export interface Issue {
  code: string;
  message: string;
  /** A path inside the document, for example `steps[2].agent`. Callers prefix the file. */
  locator: string;
}

export type Parsed<T> =
  | { ok: true; value: T; warnings: Issue[] }
  | { ok: false; errors: Issue[]; warnings: Issue[] };

export interface ForkedFrom {
  name: string;
  layer: Layer;
  contentHash: string;
}

export interface Provenance {
  layer: Layer;
  locator: string;
  contentHash: string;
  statusHash: string;
}

/** What the document itself holds; the loader adds `provenance`. */
export interface AgentDoc {
  kind: "agent";
  name: string;
  description: string;
  tier?: string;
  model?: string;
  thinking?: string;
  tools: string[];
  skills: string[];
  result: JsonSchema;
  plannable: boolean;
  projectContext: boolean;
  timeoutSeconds?: number;
  forkedFrom?: ForkedFrom;
}
export interface SkillDoc {
  kind: "skill";
  name: string;
  description: string;
  forkedFrom?: ForkedFrom;
}

export type GuardRef =
  | string
  | { command: { name: string; run: string; shell?: string; whenChanged?: string[] } };
export interface ActionRef {
  name: string;
  args?: Record<string, unknown>;
}
export type OnExhausted = string; // "fail" or a punch-out name; the validator resolves it
export interface Policy {
  maxAttempts?: number;
  guards?: { post?: GuardRef[] };
  review?: { agent: string; maxIterations?: number };
  diagnostic?: { agent: string };
}
export interface Limits {
  maxStepExecutions?: number;
  maxAttempts?: number;
  maxRounds?: number;
  maxIterations?: number;
  stepTimeoutSeconds?: number;
}

interface StepBase {
  if?: string | string[];
}
export interface AgentStep extends StepBase {
  kind: "agent";
  id: string;
  agent: string;
  inputs?: Record<string, string>;
  gates?: "after_each_task" | "final";
  guards?: { pre?: GuardRef[]; post?: GuardRef[] };
  timeoutSeconds?: number;
  commit: boolean;
  context: "fresh";
  /** A plan step id: the step's file scope is the union of that plan's task scopes. */
  scopeFrom?: string;
  /** "fail" or a punch-out name; the run pauses there when attempts run out. */
  onExhausted?: OnExhausted;
}
export interface CheckStep extends StepBase {
  kind: "check";
  id: string;
  check: string;
}
export interface PlanStep extends StepBase {
  kind: "plan";
  id: string;
  plan: { planner: string; reviewers: string[]; maxRounds: number; onExhausted: OnExhausted };
}
export interface ExecutePlanStep extends StepBase {
  kind: "execute_plan";
  id: string;
  executePlan: string;
  /** Per-agent policies that override the workflow's `policies` for the same agent. */
  policies?: Record<string, Policy>;
  maxReplans?: number;
  onExhausted?: OnExhausted;
}
export interface LoopStep extends StepBase {
  kind: "loop";
  /** A loop's key is its own name. */
  id: string;
  maxIterations: number;
  until: string;
  onExhausted: OnExhausted;
  steps: Step[];
}
export interface PunchOutStep extends StepBase {
  kind: "punch_out";
  id: string;
  punchOut: string;
}
export interface ActionsStep extends StepBase {
  kind: "actions";
  id: string;
  actions: ActionRef[];
}
export type Step =
  | AgentStep
  | CheckStep
  | PlanStep
  | ExecutePlanStep
  | LoopStep
  | PunchOutStep
  | ActionsStep;

export interface WorkflowDoc {
  kind: "workflow";
  name: string;
  steps: Step[];
  onFailure?: { actions: ActionRef[] };
  punchOuts: Record<string, { message: string }>;
  policies?: Record<string, Policy>;
  limits?: Limits;
  forkedFrom?: ForkedFrom;
}

// ---- raw typebox schemas (snake_case, as written in YAML) ----

const Str = Type.String({ minLength: 1 });
const StrList = Type.Array(Type.String());
const PositiveInt = Type.Integer({ minimum: 1 });
const ForkedFromSchema = Type.Object({
  name: Str,
  layer: Type.Union([Type.Literal("project"), Type.Literal("user"), Type.Literal("built_in")]),
  content_hash: Str,
});

export const AgentFrontMatterSchema = Type.Object({
  name: Str,
  description: Str,
  tier: Type.Optional(Str),
  model: Type.Optional(Str),
  thinking: Type.Optional(Str),
  tools: StrList, // required, no default
  skills: Type.Optional(StrList),
  result: Type.Record(Type.String(), Type.Unknown()),
  plannable: Type.Optional(Type.Boolean()),
  project_context: Type.Optional(Type.Boolean()),
  timeout_seconds: Type.Optional(PositiveInt),
  extensions: Type.Optional(StrList),
  forked_from: Type.Optional(ForkedFromSchema),
});
export const SkillFrontMatterSchema = Type.Object({
  name: Str,
  description: Str,
  forked_from: Type.Optional(ForkedFromSchema),
});

const GuardSchema = Type.Union([
  Str,
  Type.Object({
    command: Type.Object({
      name: Str,
      run: Str,
      shell: Type.Optional(Str),
      when_changed: Type.Optional(StrList),
    }),
  }),
]);
const GuardsSchema = Type.Object({
  pre: Type.Optional(Type.Array(GuardSchema)),
  post: Type.Optional(Type.Array(GuardSchema)),
});
const ActionSchema = Type.Union([
  Str,
  Type.Record(Type.String(), Type.Record(Type.String(), Type.Unknown())),
]);

const AgentStepSchema = Type.Object({
  agent: Str,
  inputs: Type.Optional(Type.Record(Type.String(), Type.String())),
  gates: Type.Optional(Type.Union([Type.Literal("after_each_task"), Type.Literal("final")])),
  guards: Type.Optional(GuardsSchema),
  timeout_seconds: Type.Optional(PositiveInt),
  commit: Type.Optional(Type.Boolean()),
  context: Type.Optional(Type.Literal("fresh")),
  scope_from: Type.Optional(Str),
  on_exhausted: Type.Optional(Str),
});
const PlanStepSchema = Type.Object({
  plan: Type.Object({
    planner: Str,
    reviewers: Type.Optional(StrList),
    max_rounds: PositiveInt,
    on_exhausted: Str,
  }),
});
const PolicySchema = Type.Object({
  max_attempts: Type.Optional(PositiveInt),
  guards: Type.Optional(Type.Object({ post: Type.Optional(Type.Array(GuardSchema)) })),
  review: Type.Optional(Type.Object({ agent: Str, max_iterations: Type.Optional(PositiveInt) })),
  diagnostic: Type.Optional(Type.Object({ agent: Str })),
});
const ExecutePlanStepSchema = Type.Object({
  execute_plan: Str,
  policies: Type.Optional(Type.Record(Type.String(), PolicySchema)),
  max_replans: Type.Optional(Type.Integer({ minimum: 0 })),
  on_exhausted: Type.Optional(Str),
});
const LoopStepSchema = Type.Object({
  loop: Str,
  max_iterations: PositiveInt,
  until: Str,
  on_exhausted: Str,
  steps: Type.Array(Type.Unknown()),
});
const LimitsSchema = Type.Object({
  max_step_executions: Type.Optional(PositiveInt),
  max_attempts: Type.Optional(PositiveInt),
  max_rounds: Type.Optional(PositiveInt),
  max_iterations: Type.Optional(PositiveInt),
  step_timeout_seconds: Type.Optional(PositiveInt),
});
const WorkflowSchema = Type.Object({
  name: Str,
  steps: Type.Array(Type.Unknown()),
  on_failure: Type.Optional(Type.Object({ actions: Type.Array(ActionSchema) })),
  punch_outs: Type.Optional(Type.Record(Type.String(), Type.Object({ message: Str }))),
  policies: Type.Optional(Type.Record(Type.String(), PolicySchema)),
  limits: Type.Optional(LimitsSchema),
  forked_from: Type.Optional(ForkedFromSchema),
});

// ---- helpers ----

type Schema = TSchema;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function join(base: string, key: string): string {
  return base === "" ? key : `${base}.${key}`;
}

function pointerToLocator(base: string, pointer: string): string {
  const parts = pointer.split("/").filter((part) => part !== "");
  let out = base;
  for (const part of parts) out = /^\d+$/.test(part) ? `${out}[${part}]` : join(out, part);
  return out;
}

/** Schema errors with the field named in the message, so a reader never has to guess which one. */
function schemaIssues(schema: Schema, value: unknown, base: string): Issue[] {
  const issues: Issue[] = [];
  for (const error of Value.Errors(schema, value)) {
    const at = pointerToLocator(base, error.instancePath);
    if (error.keyword === "required") {
      const missing = (error.params as { requiredProperties?: string[] }).requiredProperties ?? [];
      for (const name of missing) {
        issues.push({
          code: "missing_field",
          message: `missing required field "${name}"`,
          locator: join(at, name),
        });
      }
    } else if (error.keyword === "additionalProperties") {
    } else {
      issues.push({
        code: "invalid_field",
        message: `${at === "" ? "document" : at}: ${error.message}`,
        locator: at,
      });
    }
  }
  return issues;
}

function unknownKeys(
  value: Record<string, unknown>,
  known: readonly string[],
  base: string,
): Issue[] {
  return Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key) => ({
      code: "unknown_key",
      message: `unknown key "${key}"`,
      locator: join(base, key),
    }));
}

function forkedFrom(raw: Static<typeof ForkedFromSchema> | undefined): { forkedFrom?: ForkedFrom } {
  return raw
    ? { forkedFrom: { name: raw.name, layer: raw.layer, contentHash: raw.content_hash } }
    : {};
}

function fail<T>(errors: Issue[], warnings: Issue[]): Parsed<T> {
  return { ok: false, errors, warnings };
}

// ---- agents and skills ----

const AGENT_KEYS = Object.keys(AgentFrontMatterSchema.properties);
const SKILL_KEYS = Object.keys(SkillFrontMatterSchema.properties);

export function parseAgentFrontMatter(raw: unknown): Parsed<AgentDoc> {
  if (!isRecord(raw))
    return fail(
      [{ code: "invalid_document", message: "front matter must be a mapping", locator: "" }],
      [],
    );
  const errors = schemaIssues(AgentFrontMatterSchema, raw, "");
  const warnings = unknownKeys(raw, AGENT_KEYS, "");
  const extensions = raw.extensions;
  if (Array.isArray(extensions) && extensions.length > 0) {
    errors.push({
      code: "extensions_unsupported",
      message: "extensions are not supported in the MVP; remove them or leave the list empty",
      locator: "extensions",
    });
  }
  if (errors.length > 0) return fail(errors, warnings);
  const v = raw as Static<typeof AgentFrontMatterSchema>;
  const value: AgentDoc = {
    kind: "agent",
    name: v.name,
    description: v.description,
    tools: v.tools,
    skills: v.skills ?? [],
    result: v.result,
    plannable: v.plannable ?? false,
    projectContext: v.project_context ?? true,
    ...(v.tier !== undefined ? { tier: v.tier } : {}),
    ...(v.model !== undefined ? { model: v.model } : {}),
    ...(v.thinking !== undefined ? { thinking: v.thinking } : {}),
    ...(v.timeout_seconds !== undefined ? { timeoutSeconds: v.timeout_seconds } : {}),
    ...forkedFrom(v.forked_from),
  };
  return { ok: true, value, warnings };
}

export function parseSkillFrontMatter(raw: unknown): Parsed<SkillDoc> {
  if (!isRecord(raw))
    return fail(
      [{ code: "invalid_document", message: "front matter must be a mapping", locator: "" }],
      [],
    );
  const errors = schemaIssues(SkillFrontMatterSchema, raw, "");
  const warnings = unknownKeys(raw, SKILL_KEYS, "");
  if (errors.length > 0) return fail(errors, warnings);
  const v = raw as Static<typeof SkillFrontMatterSchema>;
  return {
    ok: true,
    value: {
      kind: "skill",
      name: v.name,
      description: v.description,
      ...forkedFrom(v.forked_from),
    },
    warnings,
  };
}

// ---- workflows ----

const STEP_TYPES = [
  "agent",
  "plan",
  "execute_plan",
  "loop",
  "punch_out",
  "check",
  "actions",
] as const;
const COMMON_STEP_KEYS = ["id", "if"];
// A loop is keyed by its own name (spec 04 section 5), so `id` is not one of its keys.
const LOOP_COMMON_STEP_KEYS = ["if"];
const STEP_KEYS: Record<(typeof STEP_TYPES)[number], string[]> = {
  agent: [
    "agent",
    "inputs",
    "gates",
    "guards",
    "timeout_seconds",
    "commit",
    "context",
    "scope_from",
    "on_exhausted",
  ],
  plan: ["plan"],
  execute_plan: ["execute_plan", "policies", "max_replans", "on_exhausted"],
  loop: ["loop", "max_iterations", "until", "on_exhausted", "steps"],
  punch_out: ["punch_out"],
  check: ["check"],
  actions: ["actions"],
};
const ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function parseGuards(guards: Static<typeof GuardsSchema> | undefined): {
  guards?: { pre?: GuardRef[]; post?: GuardRef[] };
} {
  if (!guards) return {};
  return {
    guards: {
      ...(guards.pre ? { pre: guards.pre.map(toGuard) } : {}),
      ...(guards.post ? { post: guards.post.map(toGuard) } : {}),
    },
  };
}

function toGuard(raw: Static<typeof GuardSchema>): GuardRef {
  if (typeof raw === "string") return raw;
  const c = raw.command;
  return {
    command: {
      name: c.name,
      run: c.run,
      ...(c.shell !== undefined ? { shell: c.shell } : {}),
      ...(c.when_changed !== undefined ? { whenChanged: c.when_changed } : {}),
    },
  };
}

function toAction(
  raw: Static<typeof ActionSchema>,
  locator: string,
  errors: Issue[],
): ActionRef | undefined {
  if (typeof raw === "string") return { name: raw };
  const keys = Object.keys(raw);
  if (keys.length !== 1) {
    errors.push({
      code: "invalid_action",
      message: "an action is a name or a mapping with exactly one key",
      locator,
    });
    return undefined;
  }
  const name = keys[0] as string;
  return { name, args: raw[name] as Record<string, unknown> };
}

function toActions(
  raw: Array<Static<typeof ActionSchema>>,
  locator: string,
  errors: Issue[],
): ActionRef[] {
  const out: ActionRef[] = [];
  raw.forEach((entry, index) => {
    const action = toAction(entry, `${locator}[${index}]`, errors);
    if (action) out.push(action);
  });
  return out;
}

function parseStep(
  raw: unknown,
  locator: string,
  errors: Issue[],
  warnings: Issue[],
): Step | undefined {
  if (!isRecord(raw)) {
    errors.push({ code: "invalid_step", message: "a step must be a mapping", locator });
    return undefined;
  }
  const types = STEP_TYPES.filter((type) => raw[type] !== undefined);
  if (types.length !== 1) {
    errors.push({
      code: "invalid_step",
      message:
        types.length === 0
          ? `a step needs exactly one of ${STEP_TYPES.join(", ")}; found none`
          : `a step needs exactly one of ${STEP_TYPES.join(", ")}; found ${types.join(" and ")}`,
      locator,
    });
    return undefined;
  }
  const type = types[0] as (typeof STEP_TYPES)[number];
  warnings.push(
    ...unknownKeys(
      raw,
      [...(type === "loop" ? LOOP_COMMON_STEP_KEYS : COMMON_STEP_KEYS), ...STEP_KEYS[type]],
      locator,
    ),
  );
  const before = errors.length;

  const ifValid =
    raw.if === undefined ||
    typeof raw.if === "string" ||
    (Array.isArray(raw.if) &&
      raw.if.length > 0 &&
      raw.if.every((item) => typeof item === "string"));
  if (!ifValid) {
    errors.push({
      code: "invalid_field",
      message: `${join(locator, "if")}: must be a string or a non-empty list of strings`,
      locator: join(locator, "if"),
    });
  }
  const ifPart = ifValid && raw.if !== undefined ? { if: raw.if as string | string[] } : {};

  let id: string;
  if (type === "loop") {
    id = typeof raw.loop === "string" ? raw.loop : "";
  } else if (typeof raw.id !== "string" || raw.id === "") {
    errors.push({
      code: "missing_field",
      message: 'missing required field "id"',
      locator: join(locator, "id"),
    });
    id = "";
  } else {
    id = raw.id;
  }
  if (id !== "" && !ID_PATTERN.test(id)) {
    errors.push({
      code: "invalid_id",
      message: `step id "${id}" must be lowercase kebab-case`,
      locator,
    });
  }

  switch (type) {
    case "agent": {
      errors.push(...schemaIssues(AgentStepSchema, raw, locator));
      if (errors.length > before) return undefined;
      const v = raw as Static<typeof AgentStepSchema>;
      return {
        kind: "agent",
        id,
        agent: v.agent,
        commit: v.commit ?? false,
        context: "fresh",
        ...ifPart,
        ...(v.inputs ? { inputs: v.inputs } : {}),
        ...(v.gates ? { gates: v.gates } : {}),
        ...(v.scope_from !== undefined ? { scopeFrom: v.scope_from } : {}),
        ...(v.on_exhausted !== undefined ? { onExhausted: v.on_exhausted } : {}),
        ...parseGuards(v.guards),
        ...(v.timeout_seconds !== undefined ? { timeoutSeconds: v.timeout_seconds } : {}),
      };
    }
    case "check": {
      if (typeof raw.check !== "string" || raw.check === "") {
        errors.push({
          code: "invalid_field",
          message: `${join(locator, "check")}: must be a name`,
          locator: join(locator, "check"),
        });
      }
      if (errors.length > before) return undefined;
      return { kind: "check", id, check: raw.check as string, ...ifPart };
    }
    case "plan": {
      errors.push(...schemaIssues(PlanStepSchema, raw, locator));
      if (errors.length > before) return undefined;
      const p = (raw as Static<typeof PlanStepSchema>).plan;
      return {
        kind: "plan",
        id,
        plan: {
          planner: p.planner,
          reviewers: p.reviewers ?? [],
          maxRounds: p.max_rounds,
          onExhausted: p.on_exhausted,
        },
        ...ifPart,
      };
    }
    case "execute_plan": {
      errors.push(...schemaIssues(ExecutePlanStepSchema, raw, locator));
      if (errors.length > before) return undefined;
      const v = raw as Static<typeof ExecutePlanStepSchema>;
      return {
        kind: "execute_plan",
        id,
        executePlan: v.execute_plan,
        ...ifPart,
        ...(v.policies
          ? {
              policies: Object.fromEntries(
                Object.entries(v.policies).map(([k, p]) => [k, policy(p)]),
              ),
            }
          : {}),
        ...(v.max_replans !== undefined ? { maxReplans: v.max_replans } : {}),
        ...(v.on_exhausted !== undefined ? { onExhausted: v.on_exhausted } : {}),
      };
    }
    case "loop": {
      errors.push(...schemaIssues(LoopStepSchema, raw, locator));
      if (errors.length > before) return undefined;
      const v = raw as Static<typeof LoopStepSchema>;
      const steps: Step[] = [];
      v.steps.forEach((child, index) => {
        const parsed = parseStep(child, `${join(locator, "steps")}[${index}]`, errors, warnings);
        if (parsed) steps.push(parsed);
      });
      if (errors.length > before) return undefined;
      return {
        kind: "loop",
        id,
        maxIterations: v.max_iterations,
        until: v.until,
        onExhausted: v.on_exhausted,
        steps,
        ...ifPart,
      };
    }
    case "punch_out": {
      if (typeof raw.punch_out !== "string" || raw.punch_out === "") {
        errors.push({
          code: "invalid_field",
          message: `${join(locator, "punch_out")}: must be a name`,
          locator: join(locator, "punch_out"),
        });
        return undefined;
      }
      return { kind: "punch_out", id, punchOut: raw.punch_out, ...ifPart };
    }
    case "actions": {
      const shape = Type.Object({ actions: Type.Array(ActionSchema) });
      errors.push(...schemaIssues(shape, raw, locator));
      if (errors.length > before) return undefined;
      const actions = toActions(
        (raw as Static<typeof shape>).actions,
        join(locator, "actions"),
        errors,
      );
      if (errors.length > before) return undefined;
      return { kind: "actions", id, actions, ...ifPart };
    }
  }
}

const WORKFLOW_KEYS = Object.keys(WorkflowSchema.properties);

function policy(raw: Static<typeof PolicySchema>): Policy {
  return {
    ...(raw.max_attempts !== undefined ? { maxAttempts: raw.max_attempts } : {}),
    ...(raw.guards
      ? { guards: raw.guards.post ? { post: raw.guards.post.map(toGuard) } : {} }
      : {}),
    ...(raw.review
      ? {
          review: {
            agent: raw.review.agent,
            ...(raw.review.max_iterations !== undefined
              ? { maxIterations: raw.review.max_iterations }
              : {}),
          },
        }
      : {}),
    ...(raw.diagnostic ? { diagnostic: { agent: raw.diagnostic.agent } } : {}),
  };
}

function limits(raw: Static<typeof LimitsSchema>): Limits {
  return {
    ...(raw.max_step_executions !== undefined
      ? { maxStepExecutions: raw.max_step_executions }
      : {}),
    ...(raw.max_attempts !== undefined ? { maxAttempts: raw.max_attempts } : {}),
    ...(raw.max_rounds !== undefined ? { maxRounds: raw.max_rounds } : {}),
    ...(raw.max_iterations !== undefined ? { maxIterations: raw.max_iterations } : {}),
    ...(raw.step_timeout_seconds !== undefined
      ? { stepTimeoutSeconds: raw.step_timeout_seconds }
      : {}),
  };
}

export function parseWorkflow(raw: unknown): Parsed<WorkflowDoc> {
  if (!isRecord(raw))
    return fail(
      [{ code: "invalid_document", message: "a workflow must be a mapping", locator: "" }],
      [],
    );
  const errors = schemaIssues(WorkflowSchema, raw, "");
  const warnings = unknownKeys(raw, WORKFLOW_KEYS, "");
  const steps: Step[] = [];
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((child, index) => {
      const step = parseStep(child, `steps[${index}]`, errors, warnings);
      if (step) steps.push(step);
    });
  }
  if (errors.length > 0) return fail(errors, warnings);
  const v = raw as Static<typeof WorkflowSchema>;
  const actionErrors: Issue[] = [];
  const onFailure = v.on_failure
    ? { actions: toActions(v.on_failure.actions, "on_failure.actions", actionErrors) }
    : undefined;
  if (actionErrors.length > 0) return fail(actionErrors, warnings);
  const value: WorkflowDoc = {
    kind: "workflow",
    name: v.name,
    steps,
    punchOuts: v.punch_outs ?? {},
    ...(onFailure ? { onFailure } : {}),
    ...(v.policies
      ? { policies: Object.fromEntries(Object.entries(v.policies).map(([k, p]) => [k, policy(p)])) }
      : {}),
    ...(v.limits ? { limits: limits(v.limits) } : {}),
    ...forkedFrom(v.forked_from),
  };
  return { ok: true, value, warnings };
}
