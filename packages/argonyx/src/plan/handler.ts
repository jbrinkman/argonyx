import type { Store } from "../db/store.js";
import type { AgentStep, PlanStep } from "../definitions/schemas.js";
import { runAgentStep } from "../engine/agent-step.js";
import type { Guard } from "../engine/guards.js";
import { lowered } from "../engine/limits.js";
import type { StepHandler } from "../engine/registries.js";
import { emit, newRunState, type RunState } from "../engine/run-state.js";
import { escapeDelimiters } from "../engine/task-prompt.js";
import type { EngineDeps, RunContext, StepResult, StepView } from "../engine/types.js";
import { buildCatalog, catalogAgents } from "./catalog.js";
import { extractRequirements, renderRequirements } from "./coverage.js";
import { withCoverageTable } from "./coverage-table.js";
import { runPlanRules, type SpecHeader } from "./rules.js";
import type { ArchitectEnvelope, Plan } from "./schemas.js";
import { composeSpec, discardSpecFile, writeSpecFile } from "./spec-file.js";

const INLINE_INPUTS = "plan_inputs";

/** The header the engine writes above a spec, for this run. */
export function specHeaderOf(ctx: RunContext): SpecHeader {
  return {
    issueKey: ctx.input.issueKey,
    projectId: ctx.projectId,
    projectAlias: ctx.projectAlias,
  };
}

export interface PlanRoundArgs {
  step: PlanStep;
  /** The view of the plan step the engine passed to the handler. */
  view: StepView;
  round: number;
  previous?: { spec: string; plan: string };
  /** Findings of the rejected round, verbatim. */
  findings?: string;
  /** Spec 12's replan: tasks already done and the evidence that triggered the replan. */
  completedTasks?: string;
  evidence?: string;
}

export type PlanRoundResult =
  | { k: "result"; result: Record<string, unknown>; stepId?: string }
  | { k: "failed"; reason: string }
  | { k: "cancelled" };

/** An isolated engine state for the agent steps one plan step runs. Notices are shared. */
export function innerState(deps: EngineDeps, ctx: RunContext, view: StepView): RunState {
  const r = newRunState(deps, ctx);
  if (view.notices) r.notices = view.notices;
  const exported = deps.store.exportRun(ctx.runId);
  r.executions = (exported?.steps ?? []).filter(
    (s) => !s.events.some((e) => e.kind === "skipped"),
  ).length;
  return r;
}

const DATA_OPEN = "<<<UNTRUSTED_DATA";
const DATA_CLOSE = "UNTRUSTED_DATA>>>";
/** Inputs the engine builds from trusted definitions; everything else may carry issue text. */
const TRUSTED_INPUTS = new Set(["agent_catalog"]);

/** A line equal to one of this block's delimiters is prefixed with `\`, as `escapeDelimiters` does. */
function escapeData(text: string): string {
  return escapeDelimiters(text)
    .split("\n")
    .map((line) => {
      const bare = line.endsWith("\r") ? line.slice(0, -1) : line;
      return bare === DATA_OPEN || bare === DATA_CLOSE ? `\\${line}` : line;
    })
    .join("\n");
}

/** Issue-derived and agent-produced text goes in a delimited block with its delimiters escaped. */
export function wrapUntrusted(name: string, content: string): string {
  return TRUSTED_INPUTS.has(name) ? content : `${DATA_OPEN}\n${escapeData(content)}\n${DATA_CLOSE}`;
}

/**
 * Inputs reach the agent through a pre guard, never through the step's `inputs` templates, so
 * content that looks like `${{ ... }}` is passed verbatim and never expanded. Issue-derived and
 * agent-produced inputs are wrapped as untrusted data so they cannot close a block.
 */
export function withInputs(deps: EngineDeps, inputs: Array<[string, string]>): EngineDeps {
  const guard: Guard = {
    name: INLINE_INPUTS,
    async evaluate() {
      return {
        outcome: "pass",
        reason: "inputs supplied",
        addInputs: Object.fromEntries(inputs.map(([k, v]) => [k, wrapUntrusted(k, v)])),
      };
    },
  };
  return {
    ...deps,
    guards: {
      resolve: (entry) => (entry === INLINE_INPUTS ? guard : deps.guards.resolve(entry)),
    },
  };
}

const MUTATING_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "bash"]);

/** The same deps with a tool policy that denies every tool that can change files. */
function readOnlyTools(deps: EngineDeps): EngineDeps {
  return {
    ...deps,
    toolPolicy: (call, ctx) =>
      MUTATING_TOOLS.has(call.toolName)
        ? { allow: false, reason: `${call.toolName} is not allowed: this agent is read-only` }
        : (deps.toolPolicy?.(call, ctx) ?? { allow: true }),
  };
}

export async function runInner(
  base: EngineDeps,
  ctx: RunContext,
  view: StepView,
  spec: {
    agent: string;
    key: string;
    path: string;
    inputs: Array<[string, string]>;
    /** Denies `write`, `edit`, and `bash` for this agent (reviewers and diagnostics, spec 12). */
    readOnly?: boolean;
  },
): Promise<PlanRoundResult> {
  const deps = withInputs(spec.readOnly ? readOnlyTools(base) : base, spec.inputs);
  const r = innerState(deps, ctx, view);
  const seeded = r.executions;
  const step: AgentStep = {
    kind: "agent",
    id: spec.key,
    agent: spec.agent,
    guards: { pre: [INLINE_INPUTS], post: ["schema"] },
    commit: false,
    context: "fresh",
  };
  const flow = await runAgentStep(r, {
    step,
    path: spec.path,
    ...(view.stepId !== undefined ? { parent: view.stepId } : {}),
    retrying: false,
  });
  // The interpreter's own counter must see these executions before its next step opens.
  view.addExecutions?.(r.executions - seeded);
  if (flow.k === "ok") {
    const result = r.results.get(spec.key);
    if (result === undefined) return { k: "failed", reason: `no_result:${spec.key}` };
    return { k: "result", result };
  }
  switch (flow.outcome.state) {
    case "cancelled":
      return { k: "cancelled" };
    case "failed":
      return { k: "failed", reason: flow.outcome.reason };
    default:
      return { k: "failed", reason: `unsupported_pause_in_plan:${spec.key}` };
  }
}

/**
 * Runs the architect once (one round) through the engine's agent step. The caller applies the
 * plan rules, runs the reviewers, and decides what the round means. Spec 12 reuses it to replan.
 */
export async function runPlanRound(
  deps: EngineDeps,
  ctx: RunContext,
  args: PlanRoundArgs,
): Promise<PlanRoundResult> {
  const { step, view, round } = args;
  const inputs: Array<[string, string]> = [
    ["agent_catalog", buildCatalog(deps.definitions)],
    ["requirements", renderRequirements(extractRequirements(ctx.input.body))],
    ["spec_file_path", `.argonyx/spec/${ctx.specFileName}`],
  ];
  if (args.previous) {
    inputs.push(["previous_spec", args.previous.spec], ["previous_plan", args.previous.plan]);
  }
  if (args.findings !== undefined) {
    inputs.push(["findings", args.findings]);
  }
  if (args.completedTasks !== undefined) inputs.push(["completed_tasks", args.completedTasks]);
  if (args.evidence !== undefined) inputs.push(["evidence", args.evidence]);
  const out = await runInner(deps, ctx, view, {
    agent: step.plan.planner,
    key: `${step.id}-architect`,
    path: `${view.path}/round-${round}/architect`,
    inputs,
  });
  // The table is rendered before any rule, reviewer, or write sees the artifact.
  return out.k === "result" ? { ...out, result: withCoverageTable(out.result) } : out;
}

function roundsUsed(store: Store, runId: string, path: string): { used: number; grants: number } {
  const exported = store.exportRun(runId);
  let used = 0;
  const prefix = `${path}/round-`;
  for (const s of exported?.steps ?? []) {
    if (!s.path.startsWith(prefix)) continue;
    const n = Number(s.path.slice(prefix.length).split("/")[0]);
    if (Number.isFinite(n)) used = Math.max(used, n);
  }
  let grants = 0;
  for (const e of exported?.events ?? []) {
    if (e.kind !== "budget_granted") continue;
    const key = (JSON.parse(e.detail ?? "{}") as { budgetKey?: string }).budgetKey;
    if (key === path) grants += 1;
  }
  return { used, grants };
}

/** Who a rejection finding is for: the reviewer (author-facing), a plan rule, or the schema. */
export type RejectionSource = "reviewer" | "rule" | "schema";

export interface RejectionItem {
  source: RejectionSource;
  text: string;
}

export interface Rejection {
  /** The findings text the architect receives on its next round. Unchanged by `items`. */
  findings: string;
  /** The same findings, each labelled with its source. Absent in payloads recorded before this field. */
  items?: RejectionItem[];
  spec?: string;
  plan?: string;
}

const RAW_LIMIT = 4000;
/** Opens the architect's raw output that is appended to the findings it receives (never shown to humans). */
export const RAW_OUTPUT_NOTE = "\n\nYour previous output was not a valid plan (shown truncated):\n";

/** Records a rejected round on the plan step's row, so a resume can restore it. */
function recordRejection(
  deps: EngineDeps,
  view: StepView,
  round: number,
  rejection: Rejection,
): void {
  const hash = deps.store.putPayload(JSON.stringify(rejection), "plan_rejection");
  deps.store.appendStepEvent({
    stepId: view.stepId,
    kind: "retry",
    outcome: "rejected",
    resultHash: hash,
    reason: `round-${round}`,
  });
}

/** The latest rejected round of this plan step in any earlier entry (a resume re-enters it). */
export function latestRejection(
  store: Store,
  runId: string,
  path: string,
): { round: number; rejection: Rejection } | undefined {
  let best: { round: number; hash: string } | undefined;
  for (const row of store.exportRun(runId)?.steps ?? []) {
    if (row.path !== path || row.kind !== "plan") continue;
    for (const e of row.events) {
      if (e.kind !== "retry" || e.outcome !== "rejected" || e.result_hash === null) continue;
      const round = Number(/^round-(\d+)$/.exec(e.reason ?? "")?.[1]);
      if (Number.isFinite(round) && (best === undefined || round > best.round)) {
        best = { round, hash: e.result_hash };
      }
    }
  }
  if (best === undefined) return undefined;
  const text = store.getPayload(best.hash);
  return text === undefined
    ? undefined
    : { round: best.round, rejection: JSON.parse(text) as Rejection };
}

function findingsOfReviewer(name: string, result: Record<string, unknown>): string {
  const text =
    typeof result.artifact === "string"
      ? result.artifact
      : Array.isArray(result.findings)
        ? result.findings.map(String).join("\n")
        : String(result.summary ?? "");
  return `Reviewer ${name} (${String(result.status)}):\n${text}`;
}

/** The plan step handler: rounds of architect, rules, and reviewers sharing one counter. */
export const planHandler: StepHandler = async (deps, ctx, rawStep, view): Promise<StepResult> => {
  const step = rawStep as PlanStep;
  const scope = `run ${ctx.runId}, step ${view.path} (plan ${step.id})`;
  const maxRounds = lowered(deps.limits.max_rounds, {
    value: step.plan.maxRounds,
    locator: `${ctx.workflow.provenance.locator}: steps.${step.id}.plan.max_rounds`,
  });
  const { used, grants } = roundsUsed(deps.store, ctx.runId, view.path);
  const allowed = maxRounds.value * (grants + 1);
  const catalog = catalogAgents(deps.definitions);
  const requirements = extractRequirements(ctx.input.body);

  let previous: PlanRoundArgs["previous"];
  let findings: string | undefined;
  if (used > 0) {
    const last = latestRejection(deps.store, ctx.runId, view.path)?.rejection;
    if (last) {
      findings = last.findings;
      if (last.spec !== undefined && last.plan !== undefined) {
        previous = { spec: last.spec, plan: last.plan };
      }
    }
  }
  for (let round = used + 1; round <= allowed; round++) {
    if (ctx.signal.aborted) return { kind: "cancelled" };
    const out = await runPlanRound(deps, ctx, {
      step,
      view,
      round,
      ...(previous ? { previous } : {}),
      ...(findings !== undefined ? { findings } : {}),
    });
    if (out.k === "cancelled") return { kind: "cancelled" };
    if (out.k === "failed") return { kind: "failed", reason: out.reason };
    const result = out.result;

    if (
      result.status === "blocked" &&
      Array.isArray(result.questions) &&
      result.questions.length > 0
    ) {
      return {
        kind: "completed",
        result: {
          status: "blocked",
          summary: String(result.summary ?? ""),
          questions: result.questions,
        },
      };
    }

    let rejection: string | undefined;
    let rejectionItems: RejectionItem[] = [];
    const ruleFindings = runPlanRules({
      envelope: result,
      catalog,
      requirements,
      protectedPaths: deps.projectSettings.protected_paths,
      followUpLimit: deps.limits.follow_up_limit.value,
      specFileName: ctx.specFileName,
      specHeader: specHeaderOf(ctx),
    });
    const envelope = result as unknown as ArchitectEnvelope;
    const valid = envelope.status === "ok" && ruleFindings.every((f) => !f.startsWith("schema:"));
    // `previous` always matches the round the findings are about: a schema-invalid round has none.
    previous = valid ? { spec: envelope.artifact, plan: JSON.stringify(envelope.plan) } : undefined;
    if (ruleFindings.length > 0) {
      rejection = ruleFindings.join("\n");
      rejectionItems = ruleFindings.map(
        (text): RejectionItem => ({
          source: text.startsWith("schema:") ? "schema" : "rule",
          text,
        }),
      );
    }

    if (rejection === undefined && envelope.status === "ok") {
      const planText = JSON.stringify(envelope.plan);
      const rejections: string[] = [];
      // Only reviewers compare the plan with the original request (spec 53).
      const originalInputs: Array<[string, string]> =
        ctx.input.original === undefined ? [] : [["original_issue", ctx.input.original]];
      for (const [i, reviewer] of step.plan.reviewers.entries()) {
        const reviewed = await runInner(deps, ctx, view, {
          agent: reviewer,
          key: `${step.id}-review-${reviewer}`,
          path: `${view.path}/round-${round}/review-${i + 1}`,
          inputs: [["spec", envelope.artifact], ["plan", planText], ...originalInputs],
        });
        if (reviewed.k === "cancelled") return { kind: "cancelled" };
        if (reviewed.k === "failed") return { kind: "failed", reason: reviewed.reason };
        if (reviewed.result.status !== "pass") {
          const text = findingsOfReviewer(reviewer, reviewed.result);
          rejections.push(text);
          rejectionItems.push({ source: "reviewer", text });
        }
      }
      if (rejections.length > 0) rejection = rejections.join("\n\n");
    }

    if (rejection === undefined && envelope.status === "ok") {
      const accepted = await accept(deps, ctx, view, envelope, "initial");
      if (accepted.ok) return accepted.result;
      if (accepted.cleanupFailed !== undefined) {
        return { kind: "failed", reason: `spec_cleanup_failed:${accepted.cleanupFailed}` };
      }
      rejection = `The commit of the spec file was rejected:\n${accepted.feedback}`;
      rejectionItems = [{ source: "rule", text: rejection }];
    }

    findings = rejection ?? "the plan was rejected";
    const items: RejectionItem[] =
      rejectionItems.length > 0 ? rejectionItems : [{ source: "rule", text: findings }];
    if (previous === undefined) {
      const raw = JSON.stringify(result);
      const shown = raw.length > RAW_LIMIT ? `${raw.slice(0, RAW_LIMIT)}... (truncated)` : raw;
      findings = `${findings}${RAW_OUTPUT_NOTE}${shown}`;
    }
    recordRejection(deps, view, round, {
      findings,
      items,
      ...(previous ? { spec: previous.spec, plan: previous.plan } : {}),
    });
  }

  const r = newRunState(deps, ctx);
  r.notices = view.notices ?? [];
  const paused = step.plan.onExhausted !== "fail";
  emit(r, {
    key: "max_rounds",
    scope,
    value: maxRounds.value,
    source: maxRounds.source,
    locator: maxRounds.locator,
    ...(maxRounds.ceiling !== undefined ? { ceiling: maxRounds.ceiling } : {}),
    effect: paused
      ? `the plan was rejected in all ${maxRounds.value} rounds; the run paused at punch-out ${step.plan.onExhausted}, and approval grants one fresh round budget.`
      : `the plan was rejected in all ${maxRounds.value} rounds; the run failed.`,
    adjust: [],
  });
  if (!paused) return { kind: "failed", reason: `plan_rounds_exhausted:${step.id}` };
  return {
    kind: "punch_out",
    punchOut: step.plan.onExhausted,
    reason: `plan_rounds_exhausted:${step.id}`,
    budgetKey: view.path,
  };
};

type Accepted =
  | { ok: true; result: StepResult }
  | { ok: false; feedback: string; cleanupFailed?: undefined }
  /** The commit was rejected and the spec file could not be put back. */
  | { ok: false; cleanupFailed: string; feedback?: undefined };

/** Writes and commits the spec, then stores the plan and records the revision. */
export async function accept(
  deps: EngineDeps,
  ctx: RunContext,
  view: StepView,
  envelope: Extract<ArchitectEnvelope, { status: "ok" }>,
  reason: string,
): Promise<Accepted> {
  const rendered = withCoverageTable(envelope);
  const text = composeSpec({
    artifact: rendered.artifact,
    issueKey: ctx.input.issueKey,
    projectId: ctx.projectId,
    projectAlias: ctx.projectAlias,
    plan: envelope.plan,
  });
  const { previous } = await writeSpecFile(ctx.worktreePath, ctx.specFileName, text);
  if (deps.commitAccepted) {
    const committed = await deps.commitAccepted(ctx.worktreePath, envelope.commit_message);
    if (!committed.ok) {
      const discarded = await discardSpecFile(
        deps.worktree,
        ctx.worktreePath,
        ctx.specFileName,
        previous,
      );
      if (!discarded.ok) return { ok: false, cleanupFailed: discarded.error };
      return { ok: false, feedback: committed.feedback };
    }
  }
  const revision =
    (deps.store.exportRun(ctx.runId)?.plan_revisions ?? []).reduce(
      (n, row) => Math.max(n, row.revision),
      0,
    ) + 1;
  deps.store.recordPlanRevision({
    stepId: view.stepId,
    revision,
    specText: rendered.artifact,
    planText: JSON.stringify(envelope.plan),
    questions: envelope.questions ?? [],
    reason,
  });
  return {
    ok: true,
    result: {
      kind: "completed",
      artifact: rendered.artifact,
      result: {
        status: "ok",
        risk: envelope.risk,
        summary: envelope.summary,
        commit_type: envelope.commit_type ?? "chore",
        task_count: envelope.plan.tasks.length,
        follow_up_count: envelope.plan.follow_ups?.length ?? 0,
        // Open questions the architect raised with a plan it still accepted (spec 15's plan_summary).
        ...(envelope.questions && envelope.questions.length > 0
          ? { questions: envelope.questions }
          : {}),
      },
    },
  };
}

/**
 * The latest accepted plan, spec and open questions of a plan step, for `execute_plan` and replans.
 * `questions` is absent for a revision recorded before migration 0004.
 */
export function loadPlan(
  store: Store,
  runId: string,
  stepId: string,
): { plan: Plan; spec: string; revision: number; questions?: string[] } | undefined {
  const exported = store.exportRun(runId);
  if (!exported) return undefined;
  const ids = new Set(
    exported.steps
      .filter((s) => s.step_id === stepId || s.step_key === stepId)
      .map((s) => s.step_id),
  );
  const rows = exported.plan_revisions.filter((p) => ids.has(p.step_id));
  const latest = rows.reduce<(typeof rows)[number] | undefined>(
    (best, row) => (best === undefined || row.revision > best.revision ? row : best),
    undefined,
  );
  if (!latest) return undefined;
  const spec = store.getPayload(latest.spec_hash);
  const planText = store.getPayload(latest.plan_hash);
  if (spec === undefined || planText === undefined) return undefined;
  // Null for a revision recorded before migration 0004: the caller falls back to the stored result.
  const questionsText =
    latest.questions_hash === null ? undefined : store.getPayload(latest.questions_hash);
  const questions =
    questionsText === undefined ? undefined : asStringList(JSON.parse(questionsText));
  return {
    plan: JSON.parse(planText) as Plan,
    spec,
    revision: latest.revision,
    ...(questions !== undefined ? { questions } : {}),
  };
}

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
