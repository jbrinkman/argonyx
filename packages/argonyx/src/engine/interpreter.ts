import { conditionList } from "../definitions/conditions.js";
import type { ActionRef, AgentStep, LoopStep, Step } from "../definitions/schemas.js";
import { scopedToolPolicy } from "../guards/tool-policy.js";
import { loadPlan, wrapUntrusted } from "../plan/handler.js";
import { type AgentStepEnv, pauseAt, runAgentStep } from "./agent-step.js";
import { lowered } from "./limits.js";
import { rebuildFromStore } from "./resume.js";
import {
  baselineOf,
  emit,
  evaluateIf,
  type Flow,
  failFlow,
  finishStep,
  newRunState,
  OK,
  openStep,
  pathKey,
  type ResumePosition,
  type RunState,
  stop,
  storeResult,
  view,
} from "./run-state.js";
import type { EngineDeps, ResumeResolution, RunContext, RunOutcome } from "./types.js";

/** Walks `steps` in order. `resume`, when set, names where the first step to run is. */
async function walk(
  r: RunState,
  steps: readonly Step[],
  prefix: readonly string[],
  parent: string | undefined,
  resume: ResumePosition | undefined,
): Promise<Flow> {
  const start = resume ? Number(resume.segs[0]) : 0;
  for (let i = start; i < steps.length; i++) {
    const step = steps[i] as Step;
    const here = i === start ? resume : undefined;
    const flow = await runStep(r, step, [...prefix, String(i)], parent, here);
    if (flow.k === "stop") return flow;
  }
  return OK;
}

/**
 * The file scope of a step that says `scope_from`: the union of the task scopes of the latest
 * accepted revision of that plan. It reaches the `scope` guard and the write tool policy.
 */
function scopeFromPlan(
  r: RunState,
  step: AgentStep,
):
  | { k: "ok"; env: Pick<AgentStepEnv, "taskScope" | "toolPolicy" | "extraInputs"> }
  | { k: "failed"; reason: string } {
  if (step.scopeFrom === undefined) return { k: "ok", env: {} };
  const loaded = loadPlan(r.deps.store, r.ctx.runId, step.scopeFrom);
  if (!loaded) return { k: "failed", reason: `no_plan:${step.scopeFrom}` };
  const taskScope = [...new Set(loaded.plan.tasks.flatMap((t) => t.scope))];
  const { deps } = r;
  return {
    k: "ok",
    env: {
      taskScope,
      // The builder is told its scope, as an `execute_plan` task is, so it need not guess.
      extraInputs: [["scope", wrapUntrusted("scope", taskScope.join("\n"))]],
      toolPolicy: scopedToolPolicy(deps.projectSettings.protected_paths, taskScope),
    },
  };
}

async function runStep(
  r: RunState,
  step: Step,
  segs: string[],
  parent: string | undefined,
  resume: ResumePosition | undefined,
): Promise<Flow> {
  const { deps, ctx } = r;
  const path = pathKey(segs);
  const inside = resume !== undefined && resume.segs.length > 1;
  const target = resume !== undefined && resume.segs.length === 1;

  // The punch-out itself was answered: continue after it.
  if (target && resume.kind === "continue") return OK;

  if (!resume && step.if !== undefined) {
    const decided = evaluateIf(r, step.if);
    if (!decided.ok) {
      const o = openStep(r, {
        path,
        stepKey: step.id,
        kind: step.kind,
        ...(parent ? { parent } : {}),
      });
      if (!o.ok) return o.flow;
      finishStep(r, o.stepId, "failed", { reason: `invalid_condition: ${decided.error}` });
      return failFlow(r, `invalid_condition:${step.id}`, o.stepId);
    }
    if (!decided.value) {
      const stepId = deps.store.startStep({
        stepId: deps.newId(),
        runId: ctx.runId,
        path,
        stepKey: step.id,
        kind: step.kind,
        ...(parent ? { parentStepId: parent } : {}),
      });
      deps.store.appendStepEvent({
        stepId,
        kind: "skipped",
        reason: conditionList(step.if).join(" && "),
      });
      return OK;
    }
  }

  if (ctx.signal.aborted) return stop({ state: "cancelled" });

  switch (step.kind) {
    case "agent": {
      const scoped = scopeFromPlan(r, step);
      if (scoped.k === "failed") {
        const o = openStep(r, {
          path,
          stepKey: step.id,
          kind: step.kind,
          ...(parent ? { parent } : {}),
        });
        if (!o.ok) return o.flow;
        finishStep(r, o.stepId, "failed", { reason: scoped.reason });
        return failFlow(r, scoped.reason, o.stepId);
      }
      return runAgentStep(r, {
        step,
        path,
        ...(parent ? { parent } : {}),
        retrying: target,
        ...scoped.env,
      });
    }
    case "loop":
      return runLoop(r, step, segs, parent, resume);
    default:
      break;
  }
  if (inside) return failFlow(r, `resume_position_invalid:${path}`);

  const opened = openStep(r, {
    path,
    stepKey: step.id,
    kind: step.kind,
    ...(parent ? { parent } : {}),
  });
  if (!opened.ok) return opened.flow;
  const stepId = opened.stepId;
  const fail = (reason: string): Flow => {
    finishStep(r, stepId, "failed", { reason });
    return failFlow(r, reason, stepId);
  };

  switch (step.kind) {
    case "check": {
      const check = deps.checks.resolve(step.check);
      if (!check) return fail(`unknown_check:${step.check}`);
      const outcome = await check(ctx, deps);
      const result = { status: outcome.status, findings: outcome.findings };
      const hash = storeResult(r, step.id, result, outcome.findings.join("\n"));
      finishStep(r, stepId, "completed", { resultHash: hash });
      return OK;
    }
    case "punch_out": {
      finishStep(r, stepId, "punched_out", { reason: step.punchOut });
      return pauseAt(r, step.punchOut, step.punchOut, stepId, path, undefined);
    }
    case "actions": {
      const outcomes: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
      for (const [index, ref] of step.actions.entries()) {
        // A cancel stops delivery before the next write; effects already made stay on record.
        if (ctx.signal.aborted) {
          const hash = storeResult(r, step.id, { actions: outcomes }, undefined);
          finishStep(r, stepId, "cancelled", { resultHash: hash });
          return stop({ state: "cancelled" });
        }
        const action = deps.actions.resolve(ref.name);
        if (!action) return fail(`unknown_action:${ref.name}`);
        const out = await action.run(ctx, deps, ref.args ?? {}, {
          stepId: step.id,
          index,
          // Inside a loop the path up to this step names the iteration (loop, id, iteration number).
          ...(segs.length > 1 ? { loopPath: pathKey(segs.slice(0, -1)) } : {}),
        });
        outcomes.push({
          name: ref.name,
          ok: out.ok,
          ...(out.detail !== undefined ? { detail: out.detail } : {}),
        });
        if (out.inputPatch?.body !== undefined) {
          const { body, original } = out.inputPatch;
          ctx.input.body = body;
          if (original !== undefined) ctx.input.original = original;
          deps.store.appendRunEvent({
            runId: ctx.runId,
            kind: "issue_body_updated",
            detail: {
              action: ref.name,
              step: step.id,
              body_hash: deps.store.putPayload(body, "issue_body"),
              ...(original !== undefined
                ? { original_hash: deps.store.putPayload(original, "original_issue") }
                : {}),
            },
          });
        }
        if (out.notices) r.notices.push(...out.notices);
        if (!out.ok) {
          const hash = storeResult(r, step.id, { actions: outcomes }, undefined);
          // An action that stopped because of a cancel is a cancel, not a failed run.
          if (ctx.signal.aborted) {
            finishStep(r, stepId, "cancelled", { resultHash: hash });
            return stop({ state: "cancelled" });
          }
          finishStep(r, stepId, "failed", {
            resultHash: hash,
            reason: `action_failed:${ref.name}`,
          });
          return failFlow(r, `action_failed:${ref.name}`, stepId);
        }
      }
      const hash = storeResult(r, step.id, { actions: outcomes }, undefined);
      finishStep(r, stepId, "completed", { resultHash: hash });
      return OK;
    }
    case "plan":
    case "execute_plan": {
      const handler = deps.handlers.resolve(step.kind);
      if (!handler) return fail(`unsupported_step_kind:${step.kind}`);
      let out = await handler(deps, ctx, step, view(r, stepId, parent, path));
      if (ctx.signal.aborted && out.kind !== "completed") out = { kind: "cancelled" };
      switch (out.kind) {
        case "completed": {
          // The artifact is stored inside the result too: a resume rebuilds artifacts from stored
          // results alone, so a handler's artifact would otherwise be lost across a punch-out.
          const stored =
            out.artifact !== undefined && typeof out.result.artifact !== "string"
              ? { ...out.result, artifact: out.artifact }
              : out.result;
          const hash = storeResult(r, step.id, stored, out.artifact);
          finishStep(r, stepId, "completed", { resultHash: hash });
          return OK;
        }
        case "failed":
          if (out.originStepId === undefined) return fail(out.reason);
          finishStep(r, stepId, "failed", { reason: out.reason });
          return failFlow(r, out.reason, out.originStepId);
        case "cancelled":
          finishStep(r, stepId, "cancelled");
          return stop({ state: "cancelled" });
        case "punch_out":
          finishStep(r, stepId, "exhausted", { reason: out.reason });
          return pauseAt(r, out.punchOut, out.reason, stepId, path, out.budgetKey ?? path);
      }
    }
  }
}

/** The ids of every step inside a loop body, nested loops included. */
function bodyStepIds(steps: Step[]): string[] {
  return steps.flatMap((s) => (s.kind === "loop" ? [s.id, ...bodyStepIds(s.steps)] : [s.id]));
}

async function runLoop(
  r: RunState,
  step: LoopStep,
  segs: string[],
  parent: string | undefined,
  resume: ResumePosition | undefined,
): Promise<Flow> {
  const { deps, ctx } = r;
  const path = pathKey(segs);
  const scope = `run ${ctx.runId}, loop ${path} (${step.id})`;

  // A new invocation of the loop starts with no results from its body: a body step that reads a
  // later sibling is false on the first iteration, also when an outer loop runs this loop again.
  // A resume continues the invocation it paused in, so it keeps them.
  if (resume === undefined) for (const id of bodyStepIds(step.steps)) r.results.delete(id);

  let loopId = r.loopRows.get(path);
  if (resume === undefined || loopId === undefined) {
    const o = openStep(r, { path, stepKey: step.id, kind: "loop", ...(parent ? { parent } : {}) });
    if (!o.ok) return o.flow;
    loopId = o.stepId;
    r.loopRows.set(path, loopId);
  }
  const rowId = loopId;

  const max = lowered(deps.limits.max_iterations, {
    value: step.maxIterations,
    locator: `${ctx.workflow.provenance.locator}: loop ${step.id}.max_iterations`,
  });
  const base = baselineOf(r, path).iterations;
  let n = r.iterations.get(path) ?? 0;

  // Resuming inside iteration `n`: finish it from the inner position first.
  let innerResume: ResumePosition | undefined;
  let first = false;
  if (resume && resume.segs.length > 1) {
    if (resume.segs[1] !== step.id) return failFlow(r, `resume_position_invalid:${path}`, rowId);
    n = Number(resume.segs[2]);
    innerResume = { kind: resume.kind, segs: resume.segs.slice(3) };
    first = true;
  }

  const done = (flow: Flow): Flow => {
    if (flow.k === "stop") {
      // A pause leaves the row open: resume reuses it.
      if (flow.outcome.state === "cancelled") finishStep(r, rowId, "cancelled");
      else if (flow.outcome.state === "failed") {
        finishStep(r, rowId, "failed", { reason: flow.outcome.reason });
      }
      return flow;
    }
    return flow;
  };

  for (;;) {
    if (!first) {
      n += 1;
      r.iterations.set(path, n);
    }
    const flow = await walk(
      r,
      step.steps,
      [...segs, step.id, String(n)],
      rowId,
      first ? innerResume : undefined,
    );
    first = false;
    if (flow.k === "stop") return done(flow);

    const decided = evaluateIf(r, step.until);
    if (!decided.ok) {
      finishStep(r, rowId, "failed", { reason: `invalid_condition: ${decided.error}` });
      return failFlow(r, `invalid_condition:${step.id}`, rowId);
    }
    if (decided.value) {
      finishStep(r, rowId, "completed");
      return OK;
    }
    if (ctx.signal.aborted) return done(stop({ state: "cancelled" }));
    if (n - base >= max.value) {
      emit(r, {
        key: "max_iterations",
        scope,
        value: max.value,
        source: max.source,
        locator: max.locator,
        ...(max.ceiling !== undefined ? { ceiling: max.ceiling } : {}),
        effect:
          step.onExhausted === "fail"
            ? `the loop ran ${max.value} iterations without its until condition becoming true; the run failed.`
            : `the loop ran ${max.value} iterations without its until condition becoming true; the run paused at punch-out ${step.onExhausted}, and approval grants one fresh budget.`,
        adjust: [],
      });
      finishStep(r, rowId, "exhausted", { reason: "loop_exhausted" });
      if (step.onExhausted === "fail") return failFlow(r, `loop_exhausted:${step.id}`, rowId);
      return pauseAt(r, step.onExhausted, `loop_exhausted:${step.id}`, rowId, path, path);
    }
  }
}

async function runOnFailure(
  r: RunState,
  failure: { reason: string; originStepId?: string },
): Promise<void> {
  const { deps, ctx } = r;
  const actions: ActionRef[] = ctx.workflow.onFailure?.actions ?? [];
  if (actions.length === 0) return;
  const o = deps.store.startStep({
    stepId: deps.newId(),
    runId: ctx.runId,
    path: "on_failure",
    stepKey: "on_failure",
    kind: "actions",
  });
  const outcomes: Array<{ name: string; ok: boolean; detail?: unknown; error?: string }> = [];
  for (const [index, ref] of actions.entries()) {
    const action = deps.actions.resolve(ref.name);
    if (!action) {
      outcomes.push({ name: ref.name, ok: false, error: "unknown_action" });
      continue;
    }
    try {
      const out = await action.run(ctx, deps, ref.args ?? {}, {
        stepId: "on_failure",
        index,
        failure: {
          reason: failure.reason,
          ...(failure.originStepId !== undefined ? { originStepId: failure.originStepId } : {}),
          notices: [...r.notices],
        },
      });
      outcomes.push({
        name: ref.name,
        ok: out.ok,
        ...(out.detail !== undefined ? { detail: out.detail } : {}),
      });
    } catch (error) {
      outcomes.push({
        name: ref.name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const hash = deps.store.putPayload(JSON.stringify({ actions: outcomes }), "result");
  finishStep(r, o, outcomes.every((x) => x.ok) ? "completed" : "failed", { resultHash: hash });
}

/**
 * Removes the run's restore pin. The run's outcome never depends on it: a refused removal is logged
 * and the ref stays until a later call or the run's own cleanup removes it.
 */
async function unpinRestore(r: RunState): Promise<void> {
  const { deps, ctx } = r;
  try {
    const out = await deps.worktree.unpin(ctx.worktreePath, ctx.runId);
    if (!out.ok) {
      deps.logger.warn({ runId: ctx.runId }, `could not remove restore ref: ${out.error}`);
    }
  } catch (error) {
    // A git timeout or spawn failure rejects; the finished run's outcome still stands.
    deps.logger.warn({ runId: ctx.runId }, `could not remove restore ref: ${String(error)}`);
  }
}

/** Turns the final flow into the run's end state and records `finished` (or leaves it paused). */
async function conclude(r: RunState, flow: Flow): Promise<RunOutcome> {
  const { deps, ctx } = r;
  if (flow.k === "ok") {
    deps.store.appendRunEvent({ runId: ctx.runId, kind: "finished", outcome: "success" });
    await unpinRestore(r);
    return { state: "success" };
  }
  const outcome = flow.outcome;
  switch (outcome.state) {
    case "failed":
      await runOnFailure(r, outcome);
      deps.store.appendRunEvent({
        runId: ctx.runId,
        kind: "finished",
        outcome: "failed",
        reason: outcome.reason,
      });
      await unpinRestore(r);
      return outcome;
    case "cancelled":
      deps.store.appendRunEvent({ runId: ctx.runId, kind: "finished", outcome: "cancelled" });
      await unpinRestore(r);
      return outcome;
    default:
      return outcome;
  }
}

export async function executeRun(deps: EngineDeps, ctx: RunContext): Promise<RunOutcome> {
  const state = deps.store.getRunState(ctx.runId);
  if (state === undefined) return { state: "error", error: `unknown run ${ctx.runId}` };
  if (state !== "running")
    return { state: "error", error: `run ${ctx.runId} is ${state}, not running` };
  const r = newRunState(deps, ctx);
  const flow = await walk(r, ctx.workflow.steps, [], undefined, undefined);
  return conclude(r, flow);
}

export async function resumeRun(
  deps: EngineDeps,
  ctx: RunContext,
  resolution: ResumeResolution,
): Promise<RunOutcome> {
  const state = deps.store.getRunState(ctx.runId);
  if (state !== "paused") {
    return {
      state: "error",
      error: `run ${ctx.runId} is ${state ?? "unknown"}, not paused; only a paused run can resume`,
    };
  }
  const r = newRunState(deps, ctx);
  const rebuilt = rebuildFromStore(r);
  if (!rebuilt.ok) return { state: "error", error: rebuilt.error };
  const { position, budgetKey, pausedStepId, restoreTree } = rebuilt;
  const { store } = deps;
  const comments = resolution.comments ?? [];

  if (resolution.kind === "rejected") {
    store.appendRunEvent({
      runId: ctx.runId,
      kind: "rejected",
      ...(resolution.actor !== undefined ? { actor: resolution.actor } : {}),
      ...(comments.length > 0 ? { detail: { comments } } : {}),
    });
    await unpinRestore(r);
    return conclude(r, failFlow(r, "rejected", pausedStepId));
  }

  store.appendRunEvent({
    runId: ctx.runId,
    kind: "approved",
    ...(resolution.actor !== undefined ? { actor: resolution.actor } : {}),
    ...(comments.length > 0 ? { detail: { comments } } : {}),
  });
  // A scope-failure approval also resets the worktree (below); the event records that.
  store.appendRunEvent({
    runId: ctx.runId,
    kind: "resumed",
    ...(restoreTree !== undefined ? { detail: { restoresWorktree: true } } : {}),
  });
  if (comments.length > 0) ctx.input.comments = [...ctx.input.comments, ...comments];

  // A scope failure left out-of-scope changes in the worktree: approval returns it to its state
  // before the step's first attempt, so the granted budget starts from a clean baseline.
  if (restoreTree !== undefined) {
    const restored = await deps.worktree.restore(ctx.worktreePath, restoreTree);
    await unpinRestore(r);
    if (!restored.ok) {
      return conclude(r, failFlow(r, `restore_failed: ${restored.error}`, pausedStepId));
    }
  }

  if (position.kind === "retry" && budgetKey !== undefined) {
    const counters = {
      attempts: r.attempts.get(budgetKey) ?? 0,
      iterations: r.iterations.get(budgetKey) ?? 0,
    };
    r.baselines.set(budgetKey, counters);
    store.appendRunEvent({
      runId: ctx.runId,
      kind: "budget_granted",
      ...(resolution.actor !== undefined ? { actor: resolution.actor } : {}),
      punchOut: rebuilt.punchOut,
      detail: { budgetKey, ...counters },
    });
  }

  const flow = await walk(r, ctx.workflow.steps, [], undefined, position);
  return conclude(r, flow);
}
