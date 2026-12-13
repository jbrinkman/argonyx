import type { ResolvedLimit } from "../config/limits.js";
import type { ExecutePlanStep, PlanStep } from "../definitions/schemas.js";
import { lowered } from "../engine/limits.js";
import type { EngineDeps, RunContext, StepView } from "../engine/types.js";
import { catalogAgents } from "./catalog.js";
import { extractRequirements } from "./coverage.js";
import { accept, runPlanRound, specHeaderOf } from "./handler.js";
import {
  completedTasksPreservedRule,
  type Finding,
  replanNotNoopRule,
  runPlanRules,
} from "./rules.js";
import type { ArchitectEnvelope, Plan, PlanTask } from "./schemas.js";

export interface ReplanArgs {
  deps: EngineDeps;
  ctx: RunContext;
  /** The execute_plan step's own view. */
  view: StepView;
  step: ExecutePlanStep;
  planStep: PlanStep;
  /** The row that owns the plan's revisions, so `loadPlan` finds the new one. */
  planStepRowId: string;
  /** Which replan this is, from 1. Part of the step path. */
  ordinal: number;
  current: { plan: Plan; spec: string };
  completed: readonly PlanTask[];
  /** Each completed task's final definition and stored artifact, as the architect receives them. */
  completedTasks: string;
  /** The failing task's evidence, as stored. */
  evidence: string;
  failingTaskId: string;
}

export type ReplanResult =
  | { k: "revised" }
  | { k: "rounds_exhausted"; maxRounds: ResolvedLimit }
  /** The planner ran out of attempts without a usable result: a budget, so `on_exhausted` applies. */
  | { k: "planner_exhausted"; reason: string }
  | { k: "failed"; reason: string }
  | { k: "cancelled" };

const RAW_LIMIT = 4000;

/**
 * Replans: discards the failed task's uncommitted changes, then runs the planner (spec 11's
 * `runPlanRound`) with the evidence until a revision passes every plan rule plus
 * `completed_tasks_preserved` and `replan_not_noop`, is committed, and is recorded.
 */
export async function replan(args: ReplanArgs): Promise<ReplanResult> {
  const { deps, ctx, view, planStep } = args;
  // The discard is the one place uncommitted work is deleted; a cancelled run must not do it.
  if (ctx.signal.aborted) return { k: "cancelled" };
  const discarded = await deps.worktree.discardUncommitted(ctx.worktreePath);
  if (!discarded.ok) return { k: "failed", reason: `discard_failed:${discarded.error}` };

  const maxRounds = lowered(deps.limits.max_rounds, {
    value: planStep.plan.maxRounds,
    locator: `${ctx.workflow.provenance.locator}: steps.${planStep.id}.plan.max_rounds`,
  });
  const catalog = catalogAgents(deps.definitions);
  const requirements = extractRequirements(ctx.input.body);
  const roundView: StepView = { ...view, path: `${view.path}/replan-${args.ordinal}` };
  const recordView: StepView = { ...view, stepId: args.planStepRowId };

  let previous = { spec: args.current.spec, plan: JSON.stringify(args.current.plan) };
  let findings: string | undefined;
  for (let round = 1; round <= maxRounds.value; round++) {
    if (ctx.signal.aborted) return { k: "cancelled" };
    const out = await runPlanRound(deps, ctx, {
      step: planStep,
      view: roundView,
      round,
      previous,
      completedTasks: args.completedTasks,
      evidence: args.evidence,
      ...(findings !== undefined ? { findings } : {}),
    });
    if (out.k === "cancelled") return { k: "cancelled" };
    if (out.k === "failed") {
      // Only an exhausted attempt budget is recoverable by a human; a missing planner, a failed
      // guard, or the step cap is not.
      return out.reason.startsWith("attempts_exhausted:")
        ? { k: "planner_exhausted", reason: out.reason }
        : { k: "failed", reason: out.reason };
    }

    const result = out.result;
    const envelope = result as unknown as ArchitectEnvelope;
    let rejected: Finding[] = runPlanRules({
      envelope: result,
      catalog,
      requirements,
      protectedPaths: deps.projectSettings.protected_paths,
      followUpLimit: deps.limits.follow_up_limit.value,
      specFileName: ctx.specFileName,
      completed: new Set(args.completed.map((t) => t.id)),
      specHeader: specHeaderOf(ctx),
    });
    const wellFormed = rejected.every((f) => !f.startsWith("schema:"));
    if (envelope.status !== "ok") {
      rejected = [
        "replan: the revision must have status ok with a plan; a replan cannot ask questions",
        ...rejected,
      ];
    } else if (wellFormed) {
      rejected = [
        ...rejected,
        ...completedTasksPreservedRule(envelope.plan, args.completed),
        ...replanNotNoopRule(envelope.plan, args.current.plan),
      ];
    }
    if (envelope.status === "ok" && wellFormed) {
      previous = { spec: envelope.artifact, plan: JSON.stringify(envelope.plan) };
    }

    if (rejected.length === 0 && envelope.status === "ok") {
      const accepted = await accept(
        deps,
        ctx,
        recordView,
        envelope,
        `replan:${args.failingTaskId}`,
      );
      if (accepted.ok) return { k: "revised" };
      if (accepted.cleanupFailed !== undefined) {
        return { k: "failed", reason: `spec_cleanup_failed:${accepted.cleanupFailed}` };
      }
      rejected = [`The commit of the spec file was rejected:\n${accepted.feedback}`];
    }
    findings = rejected.join("\n");
    if (!wellFormed || envelope.status !== "ok") {
      const raw = JSON.stringify(result);
      const shown = raw.length > RAW_LIMIT ? `${raw.slice(0, RAW_LIMIT)}... (truncated)` : raw;
      findings = `${findings}\n\nYour previous output was not a valid plan (shown truncated):\n${shown}`;
    }
  }
  return { k: "rounds_exhausted", maxRounds };
}
