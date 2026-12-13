import type { ResolvedLimit } from "../config/limits.js";
import type { AgentStep, ExecutePlanStep, PlanStep, Step } from "../definitions/schemas.js";
import { runAgentOnce } from "../engine/agent-step.js";
import type { WorktreeSnapshot } from "../engine/guards.js";
import { lowered } from "../engine/limits.js";
import type { StepHandler } from "../engine/registries.js";
import { emit, newRunState, type RunState } from "../engine/run-state.js";
import type { EngineDeps, RunContext, StepResult, StepView } from "../engine/types.js";
import { scopedToolPolicy } from "../guards/tool-policy.js";
import { checkpoint, sameFingerprint } from "./checkpoint.js";
import { innerState, loadPlan, runInner, withInputs } from "./handler.js";
import { orderTasks } from "./order.js";
import { type EffectivePolicy, resolvePolicy } from "./policies.js";
import { replan } from "./replan.js";
import type { Plan, PlanTask } from "./schemas.js";

const INLINE_INPUTS = "plan_inputs";
/** Result statuses that mean the attempt did not succeed (spec 12 section 5, step 3). */
const FAILING = new Set(["fail", "failed", "blocked", "error"]);
const REPLAN = "replan";

/**
 * Everything a pause must carry to a resume. Stored on the step as a payload. Maps are lists of
 * `[key, value]` pairs, never objects keyed by task id: the store redacts the value of a JSON key
 * that looks like a credential (a task named `refresh-token`), which would destroy the hash.
 */
interface Persisted {
  completed: Array<[string, string]>;
  seq: Array<[string, number]>;
  used: Array<[string, number]>;
  reviews: Array<[string, number]>;
  /** Payload hash of each started task's scope baseline. */
  snapshots: Array<[string, string]>;
  replans: number;
  revisions: number;
  failing?: string;
}

interface ExecState {
  completed: Map<string, string>;
  /** Highest attempt, review, or diagnostic number used per key; names the step paths. */
  seq: Map<string, number>;
  /** Attempts counted against `max_attempts` in the current budget. */
  used: Map<string, number>;
  /** Review runs counted against `review.max_iterations` in the current budget. */
  reviews: Map<string, number>;
  /** The worktree snapshot taken when a task first started, kept across pauses (hash). */
  snapshots: Map<string, string>;
  replans: number;
  revisions: number;
  failing?: string;
}

const fresh = (): ExecState => ({
  completed: new Map(),
  seq: new Map(),
  used: new Map(),
  reviews: new Map(),
  snapshots: new Map(),
  replans: 0,
  revisions: 0,
});

function saveState(deps: EngineDeps, view: StepView, s: ExecState): void {
  const body: Persisted = {
    completed: [...s.completed],
    seq: [...s.seq],
    used: [...s.used],
    reviews: [...s.reviews],
    snapshots: [...s.snapshots],
    replans: s.replans,
    revisions: s.revisions,
    ...(s.failing !== undefined ? { failing: s.failing } : {}),
  };
  deps.store.appendStepEvent({
    stepId: view.stepId,
    kind: "retry",
    outcome: "state",
    resultHash: deps.store.putPayload(JSON.stringify(body), "execute_state"),
  });
}

/**
 * The counters of an earlier entry of this step, when there was one. The step is entered again
 * only through a budget grant, so counters come back from the store, never from memory, and the
 * grant gives the failing task a fresh attempt and review budget and resets the replan counter.
 */
function loadState(deps: EngineDeps, ctx: RunContext, view: StepView): ExecState {
  const s = fresh();
  let latest: string | undefined;
  for (const row of deps.store.exportRun(ctx.runId)?.steps ?? []) {
    if (row.path !== view.path || row.step_id === view.stepId) continue;
    for (const e of row.events) {
      if (e.kind === "retry" && e.outcome === "state" && e.result_hash !== null) {
        latest = e.result_hash;
      }
    }
  }
  const text = latest === undefined ? undefined : deps.store.getPayload(latest);
  if (text === undefined) return s;
  const p = JSON.parse(text) as Persisted;
  s.completed = new Map(p.completed);
  s.seq = new Map(p.seq);
  s.used = new Map(p.used);
  s.reviews = new Map(p.reviews);
  s.snapshots = new Map(p.snapshots);
  s.revisions = p.revisions;
  s.replans = 0;
  if (p.failing !== undefined) {
    s.used.set(p.failing, 0);
    s.reviews.set(p.failing, 0);
  }
  return s;
}

/** Numbers the replan's step paths. Failed replans count too, so a path is never reused. */
function nextOrdinal(state: ExecState): number {
  const n = (state.seq.get("replan") ?? 0) + 1;
  state.seq.set("replan", n);
  return n;
}

/** The guard verdicts recorded for the given attempt rows, for replan evidence. */
function guardVerdicts(deps: EngineDeps, ctx: RunContext, stepIds: ReadonlySet<string>) {
  return (deps.store.exportRun(ctx.runId)?.guard_results ?? [])
    .filter((g) => stepIds.has(g.step_id))
    .map((g) => ({
      step: g.step_id,
      guard: g.guard,
      phase: g.phase,
      outcome: g.outcome,
      reason: g.reason,
    }));
}

function findPlanStep(steps: readonly Step[], id: string): PlanStep | undefined {
  for (const s of steps) {
    if (s.kind === "plan" && s.id === id) return s;
    if (s.kind === "loop") {
      const inner = findPlanStep(s.steps, id);
      if (inner) return inner;
    }
  }
  return undefined;
}

function planStepRow(deps: EngineDeps, ctx: RunContext, id: string): string | undefined {
  const rows = (deps.store.exportRun(ctx.runId)?.steps ?? []).filter((s) => s.step_key === id);
  return rows.at(-1)?.step_id;
}

const numbered = (items: readonly string[]): string =>
  items.map((item, i) => `${i + 1}. ${item}`).join("\n");

/** The text a task's stored result offers a later task: its artifact, else its summary. */
function handoff(deps: EngineDeps, hash: string | undefined): string | undefined {
  const text = hash === undefined ? undefined : deps.store.getPayload(hash);
  if (text === undefined) return undefined;
  const result = JSON.parse(text) as Record<string, unknown>;
  if (typeof result.artifact === "string") return result.artifact;
  return typeof result.summary === "string" ? result.summary : undefined;
}

function findingsOf(result: Record<string, unknown>): string {
  if (typeof result.artifact === "string") return result.artifact;
  if (Array.isArray(result.findings)) return result.findings.map(String).join("\n");
  return typeof result.summary === "string" ? result.summary : String(result.status ?? "");
}

/** A builder's typed request for a wider scope: the paths it needs and why. Evidence, never a grant. */
function requestOf(result: Record<string, unknown>): Record<string, unknown> {
  const paths = Array.isArray(result.needed_paths)
    ? result.needed_paths.filter((p): p is string => typeof p === "string")
    : undefined;
  return {
    ...(paths !== undefined ? { needed_paths: paths } : {}),
    ...(typeof result.reason === "string" ? { request_reason: result.reason } : {}),
  };
}

/** Whether an agent's result schema declares `needed_paths`, which makes `replan` a scope request. */
function declaresScopeRequest(deps: EngineDeps, agent: string): boolean {
  const props = (deps.definitions.agents.get(agent)?.result as { properties?: object } | undefined)
    ?.properties;
  return props !== undefined && Object.hasOwn(props, "needed_paths");
}

/** A scope request is usable only when it names at least one path and says why. */
function isCompleteRequest(result: Record<string, unknown>): boolean {
  const { needed_paths: paths, reason } = result;
  return (
    Array.isArray(paths) &&
    paths.some((p) => typeof p === "string" && p.trim() !== "") &&
    typeof reason === "string" &&
    reason.trim() !== ""
  );
}

type TaskOutcome =
  | { k: "accepted" }
  | { k: "stop"; result: StepResult }
  /** The task cannot go on as planned: exhausted, or the design is wrong. */
  | {
      k: "replan";
      why: "attempts" | "reviews" | "design";
      evidence: string;
      originStepId?: string;
    };

interface Env {
  deps: EngineDeps;
  ctx: RunContext;
  view: StepView;
  step: ExecutePlanStep;
  spec: string;
  state: ExecState;
  /** Where limit notices are emitted. Shares the run's live list. */
  notices: RunState;
  plan: Plan;
}

interface History {
  attempts: Array<{ n: number; stepId: string; feedback: string }>;
  reviews: string[];
}

function own(
  limit: number | undefined,
  locator: string,
): { value: number; locator: string } | undefined {
  return limit === undefined ? undefined : { value: limit, locator };
}

async function runTask(env: Env, task: PlanTask): Promise<TaskOutcome> {
  const { deps, ctx, view, step, state } = env;
  const wf = ctx.workflow.provenance.locator;
  const policy: EffectivePolicy = resolvePolicy(task.agent, ctx.workflow.policies, step.policies);
  const fromStep = step.policies !== undefined && Object.hasOwn(step.policies, task.agent);
  const policyAt = fromStep
    ? `${wf}: steps.${step.id}.policies.${task.agent}`
    : `${wf}: policies.${task.agent}`;
  const maxAttempts: ResolvedLimit = lowered(
    deps.limits.max_attempts,
    own(policy.maxAttempts, `${policyAt}.max_attempts`),
  );
  const maxReviews: ResolvedLimit = lowered(
    deps.limits.review_max_iterations,
    own(policy.review?.maxIterations, `${policyAt}.review.max_iterations`),
  );
  const scope = `run ${ctx.runId}, step ${view.path}/${task.id} (task ${task.id}, agent ${task.agent})`;
  const base = `${view.path}/${task.id}`;
  const history: History = { attempts: [], reviews: [] };
  let feedback: string | undefined;
  let diagnosed = -1;

  // The tool policy is built per task from the task's scope and the project's protected paths.
  const taskDeps: EngineDeps = {
    ...deps,
    toolPolicy: scopedToolPolicy(deps.projectSettings.protected_paths, task.scope),
  };
  // One baseline for every attempt of the task, so a file an earlier attempt left outside the
  // scope is reported once and not blamed on the attempt that reverts it. It is stored and reused
  // after a pause: a fresh one would absorb the rejected file and let the checkpoint commit it.
  let snapshot: WorktreeSnapshot | undefined;
  const storedSnapshot = state.snapshots.get(task.id);
  const storedText =
    storedSnapshot === undefined ? undefined : deps.store.getPayload(storedSnapshot);
  if (storedText !== undefined) snapshot = JSON.parse(storedText) as WorktreeSnapshot;
  else if (deps.snapshot) {
    snapshot = await deps.snapshot(ctx.worktreePath);
    state.snapshots.set(task.id, deps.store.putPayload(JSON.stringify(snapshot), "task_snapshot"));
  }

  const exhausted = (
    why: "attempts" | "reviews",
    limit: ResolvedLimit,
    key: "max_attempts" | "review_max_iterations",
    lastStepId: string | undefined,
  ): TaskOutcome => {
    emit(env.notices, {
      key,
      scope,
      value: limit.value,
      source: limit.source,
      locator: limit.locator,
      ...(limit.ceiling !== undefined ? { ceiling: limit.ceiling } : {}),
      effect:
        why === "attempts"
          ? `task ${task.id} failed ${limit.value} attempts and has none left; the engine replans or applies on_exhausted.`
          : `the reviewer of task ${task.id} did not pass it in ${limit.value} iterations; the engine replans or applies on_exhausted.`,
      adjust: [],
    });
    return {
      k: "replan",
      why,
      evidence: JSON.stringify({
        task: task.id,
        reason: why === "attempts" ? "attempts_exhausted" : "review_iterations_exhausted",
        attempts: history.attempts,
        review_findings: history.reviews,
      }),
      ...(lastStepId !== undefined ? { originStepId: lastStepId } : {}),
    };
  };

  for (;;) {
    if (ctx.signal.aborted) return { k: "stop", result: { kind: "cancelled" } };
    const used = state.used.get(task.id) ?? 0;
    const lastStepId = history.attempts.at(-1)?.stepId;
    if (used >= maxAttempts.value)
      return exhausted("attempts", maxAttempts, "max_attempts", lastStepId);

    // The diagnostic reads the failure before the final attempt, once per final attempt.
    let diagnosis: string | undefined;
    const seq = state.seq.get(task.id) ?? 0;
    if (policy.diagnostic && used >= 1 && used + 1 === maxAttempts.value && diagnosed !== seq) {
      diagnosed = seq;
      const k = (state.seq.get(`${task.id}:diagnostic`) ?? 0) + 1;
      state.seq.set(`${task.id}:diagnostic`, k);
      const diffBefore = await deps.worktree.diffSinceCheckpoint(ctx.worktreePath);
      const printBefore = await deps.worktree.fingerprint(ctx.worktreePath);
      const out = await runInner(deps, ctx, view, {
        agent: policy.diagnostic.agent,
        key: `${step.id}:${task.id}:diagnostic`,
        path: `${base}/diagnostic${k}`,
        readOnly: true,
        inputs: [
          ["task", `${task.id}: ${task.description}`],
          ["acceptance_criteria", numbered(task.acceptance_criteria)],
          ["feedback", numbered(history.attempts.map((a) => a.feedback))],
          ["diff", diffBefore],
        ],
      });
      if (
        out.k === "result" &&
        !sameFingerprint(printBefore, await deps.worktree.fingerprint(ctx.worktreePath))
      ) {
        return {
          k: "stop",
          result: {
            kind: "failed",
            reason: `diagnostic_modified_worktree:${policy.diagnostic.agent}`,
          },
        };
      }
      if (out.k === "cancelled") return { k: "stop", result: { kind: "cancelled" } };
      if (out.k === "failed") {
        return { k: "stop", result: { kind: "failed", reason: `diagnostic_failed:${out.reason}` } };
      }
      diagnosis = findingsOf(out.result);
    }

    const n = seq + 1;
    state.seq.set(task.id, n);
    state.used.set(task.id, used + 1);
    const path = `${base}/attempt${n}`;

    const inputs: Array<[string, string]> = [
      ["task", `${task.id}: ${task.description}`],
      ["acceptance_criteria", numbered(task.acceptance_criteria)],
      ["scope", task.scope.join("\n")],
      ["spec", env.spec],
    ];
    for (const dep of task.dependencies) {
      const text = handoff(deps, state.completed.get(dep));
      if (text !== undefined) inputs.push([`upstream:${dep}`, text]);
    }
    if (feedback !== undefined) inputs.push(["feedback", feedback]);
    if (diagnosis !== undefined) inputs.push(["diagnosis", diagnosis]);

    const attemptDeps = withInputs(taskDeps, inputs);
    const r = innerState(attemptDeps, ctx, view);
    r.attempts.set(path, n - 1);
    const seeded = r.executions;
    const agentStep: AgentStep = {
      kind: "agent",
      id: `${step.id}:${task.id}`,
      agent: task.agent,
      guards: { pre: [INLINE_INPUTS], post: policy.guards },
      commit: false,
      context: "fresh",
    };
    const flow = await runAgentOnce(
      r,
      {
        step: agentStep,
        path,
        parent: view.stepId,
        retrying: false,
        taskScope: task.scope,
        recoverCommitMessage: true,
        ...(snapshot ? { snapshot } : {}),
      },
      { maxAttempts, used: used + 1 },
    );
    view.addExecutions?.(r.executions - seeded);

    if ("outcome" in flow) {
      switch (flow.outcome.state) {
        case "cancelled":
          return { k: "stop", result: { kind: "cancelled" } };
        case "failed":
          return {
            k: "stop",
            result: {
              kind: "failed",
              reason: flow.outcome.reason,
              ...(flow.outcome.originStepId !== undefined
                ? { originStepId: flow.outcome.originStepId }
                : {}),
            },
          };
        default:
          return {
            k: "stop",
            result: { kind: "failed", reason: `unsupported_outcome:${task.id}` },
          };
      }
    }
    if (flow.k === "ok")
      return { k: "stop", result: { kind: "failed", reason: `no_attempt:${task.id}` } };
    if (flow.k === "punch_out") {
      state.failing = task.id;
      return {
        k: "stop",
        result: { kind: "punch_out", punchOut: flow.punchOut, reason: flow.reason },
      };
    }

    const stepId = flow.stepId;
    const finishFailed = (reason: string): void => {
      deps.store.appendStepEvent({ stepId, kind: "finished", outcome: "failed", reason });
      feedback = reason;
      history.attempts.push({ n, stepId, feedback: reason });
    };

    if (flow.k === "retry") {
      finishFailed(flow.reason);
      continue;
    }

    const result = flow.result;
    const status = typeof result.status === "string" ? result.status : undefined;
    if (status === REPLAN && declaresScopeRequest(deps, task.agent) && !isCompleteRequest(result)) {
      // The schema cannot require the fields only for `replan`, so an empty request is sent back
      // here: the architect must receive the paths and the reason, and this costs an attempt.
      finishFailed(
        'A replan request must name the paths you need in "needed_paths" and say why in "reason". Set both, or finish with another status.',
      );
      continue;
    }
    if (status === REPLAN) {
      // The agent says the design is wrong. That is not a failure and uses no attempt.
      state.used.set(task.id, used);
      deps.store.appendStepEvent({
        stepId,
        kind: "finished",
        outcome: "completed",
        resultHash: flow.resultHash,
        reason: "replan",
      });
      return {
        k: "replan",
        why: "design",
        evidence: JSON.stringify({
          task: task.id,
          reason: "agent_requested_replan",
          findings: findingsOf(result),
          ...requestOf(result),
          attempts: history.attempts,
        }),
        originStepId: stepId,
      };
    }
    if (status !== undefined && FAILING.has(status)) {
      finishFailed(
        typeof result.summary === "string" && result.summary !== ""
          ? result.summary
          : `the attempt returned status ${status}`,
      );
      continue;
    }

    if (policy.review) {
      const k = (state.seq.get(`${task.id}:review`) ?? 0) + 1;
      state.seq.set(`${task.id}:review`, k);
      const diffBefore = await deps.worktree.diffSinceCheckpoint(ctx.worktreePath);
      const printBefore = await deps.worktree.fingerprint(ctx.worktreePath);
      const reviewed = await runInner(deps, ctx, view, {
        agent: policy.review.agent,
        key: `${step.id}:${task.id}:review`,
        path: `${base}/review${k}`,
        readOnly: true,
        inputs: [
          ["task", `${task.id}: ${task.description}`],
          ["acceptance_criteria", numbered(task.acceptance_criteria)],
          ["diff", diffBefore],
          ["summary", typeof result.summary === "string" ? result.summary : ""],
        ],
      });
      // A reviewer runs after the guards, so a change it makes would reach the commit unchecked.
      if (
        reviewed.k === "result" &&
        !sameFingerprint(printBefore, await deps.worktree.fingerprint(ctx.worktreePath))
      ) {
        deps.store.appendStepEvent({
          stepId,
          kind: "finished",
          outcome: "failed",
          reason: "review_modified_worktree",
        });
        return {
          k: "stop",
          result: {
            kind: "failed",
            reason: `review_modified_worktree:${policy.review.agent}`,
            originStepId: stepId,
          },
        };
      }
      // The builder's attempt row is still open here; every way out must finish it.
      if (reviewed.k === "cancelled") {
        deps.store.appendStepEvent({ stepId, kind: "finished", outcome: "cancelled" });
        return { k: "stop", result: { kind: "cancelled" } };
      }
      if (reviewed.k === "failed") {
        deps.store.appendStepEvent({
          stepId,
          kind: "finished",
          outcome: "failed",
          reason: reviewed.reason,
        });
        return { k: "stop", result: { kind: "failed", reason: reviewed.reason } };
      }
      const verdict = reviewed.result.status;
      const findings = findingsOf(reviewed.result);
      if (verdict === REPLAN) {
        deps.store.appendStepEvent({
          stepId,
          kind: "finished",
          outcome: "failed",
          reason: "review_replan",
        });
        state.used.set(task.id, used);
        return {
          k: "replan",
          why: "design",
          evidence: JSON.stringify({
            task: task.id,
            reason: "reviewer_requested_replan",
            review_findings: [findings],
            attempts: history.attempts,
          }),
          originStepId: stepId,
        };
      }
      if (verdict !== "pass") {
        // Only a rejected review counts against the review budget, and it does not count
        // against `max_attempts`. A passing review is free.
        history.reviews.push(findings);
        finishFailed(`review failed: ${findings}`);
        state.used.set(task.id, used);
        const rejected = (state.reviews.get(task.id) ?? 0) + 1;
        state.reviews.set(task.id, rejected);
        if (rejected >= maxReviews.value) {
          return exhausted("reviews", maxReviews, "review_max_iterations", stepId);
        }
        feedback = findings;
        continue;
      }
    }

    // A cancelled run must not commit: the user asked to stop, and a commit is hard to undo.
    if (ctx.signal.aborted) {
      deps.store.appendStepEvent({ stepId, kind: "finished", outcome: "cancelled" });
      return { k: "stop", result: { kind: "cancelled" } };
    }
    const message = typeof result.commit_message === "string" ? result.commit_message : undefined;
    const committed = await checkpoint(deps, ctx.worktreePath, message);
    if (committed.k === "failed") {
      finishFailed(committed.feedback);
      continue;
    }
    deps.store.appendStepEvent({
      stepId,
      kind: "finished",
      outcome: "completed",
      resultHash: flow.resultHash,
      ...(committed.k === "committed" && committed.sha !== undefined
        ? { reason: `commit ${committed.sha}` }
        : {}),
    });
    state.completed.set(task.id, flow.resultHash);
    state.snapshots.delete(task.id);
    state.used.set(task.id, 0);
    state.reviews.set(task.id, 0);
    return { k: "accepted" };
  }
}

/** The `execute_plan` handler: runs the validated plan's tasks in order, replanning when needed. */
export const executePlanHandler: StepHandler = async (deps, ctx, rawStep, view) => {
  const step = rawStep as ExecutePlanStep;
  const planStep = findPlanStep(ctx.workflow.steps, step.executePlan);
  const planRow = planStepRow(deps, ctx, step.executePlan);
  if (!planStep || planRow === undefined) {
    return { kind: "failed", reason: `no_plan:${step.executePlan}` };
  }
  const notices = newRunState(deps, ctx);
  notices.notices = view.notices ?? [];

  const maxReplans = lowered(deps.limits.max_replans, {
    value: step.maxReplans ?? Number.POSITIVE_INFINITY,
    locator: `${ctx.workflow.provenance.locator}: steps.${step.id}.max_replans`,
  });
  const onExhausted = step.onExhausted ?? "fail";
  const state = loadState(deps, ctx, view);
  const scope = `run ${ctx.runId}, step ${view.path} (execute_plan ${step.id})`;

  const stopAt = (
    why: string,
    limit: ResolvedLimit,
    failing: string,
    origin: string | undefined,
    /** False when another limit notice already names the budget that ran out. */
    notice = true,
  ): StepResult => {
    const paused = onExhausted !== "fail";
    if (notice) {
      emit(notices, {
        key: "max_replans",
        scope,
        value: limit.value,
        source: limit.source,
        locator: limit.locator,
        ...(limit.ceiling !== undefined ? { ceiling: limit.ceiling } : {}),
        effect: paused
          ? `${why}; the run paused at punch-out ${onExhausted}, and approval gives task ${failing} a fresh attempt budget and resets the replan counter.`
          : `${why}; the run failed.`,
        adjust: [],
      });
    }
    if (!paused) {
      return {
        kind: "failed",
        reason: `replans_exhausted:${failing}`,
        ...(origin !== undefined ? { originStepId: origin } : {}),
      };
    }
    state.failing = failing;
    saveState(deps, view, state);
    return {
      kind: "punch_out",
      punchOut: onExhausted,
      reason: `replans_exhausted:${failing}`,
      budgetKey: view.path,
    };
  };

  for (;;) {
    const loaded = loadPlan(deps.store, ctx.runId, planRow);
    if (!loaded) return { kind: "failed", reason: `no_plan:${step.executePlan}` };
    const { plan, spec } = loaded;
    // Later steps reading the plan's artifact must see the latest accepted spec, not the first one.
    view.setArtifact?.(step.executePlan, spec);
    const env: Env = { deps, ctx, view, step, spec, state, notices, plan };

    let again = false;
    for (const task of orderTasks(plan.tasks, new Set(state.completed.keys()))) {
      if (ctx.signal.aborted) return { kind: "cancelled" };
      const out = await runTask(env, task);
      if (out.k === "accepted") continue;
      if (out.k === "stop") {
        if (out.result.kind === "punch_out") saveState(deps, view, state);
        return out.result;
      }

      // The task cannot go on as planned: replan, or apply on_exhausted once replans run out.
      if (state.replans >= maxReplans.value) {
        return stopAt(
          `the plan was revised ${state.replans} times and task ${task.id} still cannot be completed`,
          maxReplans,
          task.id,
          out.originStepId,
        );
      }
      const completed = plan.tasks.filter((t) => state.completed.has(t.id));
      const summary = await deps.worktree.changeSummary(ctx.worktreePath);
      const parsed = JSON.parse(out.evidence) as { attempts?: Array<{ stepId: string }> };
      const attemptIds = new Set((parsed.attempts ?? []).map((a) => a.stepId));
      if (out.originStepId !== undefined) attemptIds.add(out.originStepId);
      const raw = JSON.stringify({
        ...parsed,
        guard_verdicts: guardVerdicts(deps, ctx, attemptIds),
        diff_summary: summary,
      });
      // The store redacts what it keeps. The planner gets that stored text, so it never sees
      // anything the audit trail does not hold, and the two are the same by construction.
      const evidenceHash = deps.store.putPayload(raw, "replan_evidence");
      const evidence = deps.store.getPayload(evidenceHash) ?? raw;
      deps.store.appendStepEvent({
        stepId: view.stepId,
        kind: "retry",
        outcome: "replan",
        resultHash: evidenceHash,
        reason: `replan:${task.id}`,
      });
      state.replans += 1;
      const result = await replan({
        deps,
        ctx,
        view,
        step,
        planStep,
        planStepRowId: planRow,
        ordinal: nextOrdinal(state),
        current: { plan, spec },
        completed,
        completedTasks: JSON.stringify(
          completed.map((t) => ({
            ...t,
            artifact: handoff(deps, state.completed.get(t.id)) ?? null,
          })),
        ),
        evidence,
        failingTaskId: task.id,
      });
      // The replan discarded the uncommitted changes (unless it was cancelled first), so every
      // saved baseline is stale, including the one a pause below would store.
      if (result.k !== "cancelled") state.snapshots.clear();
      if (result.k === "cancelled") return { kind: "cancelled" };
      if (result.k === "failed") return { kind: "failed", reason: result.reason };
      if (result.k === "planner_exhausted") {
        // The agent step already emitted the max_attempts notice for the planner.
        return stopAt(
          `the planner could not produce a revision after task ${task.id} failed (${result.reason})`,
          maxReplans,
          task.id,
          out.originStepId,
          false,
        );
      }
      if (result.k === "rounds_exhausted") {
        const limit = result.maxRounds;
        emit(notices, {
          key: "max_rounds",
          scope,
          value: limit.value,
          source: limit.source,
          locator: limit.locator,
          ...(limit.ceiling !== undefined ? { ceiling: limit.ceiling } : {}),
          effect: `no revision of the plan passed the plan rules in ${limit.value} rounds after task ${task.id} failed.`,
          adjust: [],
        });
        return stopAt(
          `the replan after task ${task.id} produced no acceptable revision`,
          maxReplans,
          task.id,
          out.originStepId,
        );
      }
      state.revisions += 1;
      // A revised plan starts every remaining task with fresh counters.
      state.used.clear();
      state.reviews.clear();
      again = true;
      break;
    }
    if (!again) {
      return {
        kind: "completed",
        result: {
          status: "ok",
          completed: [...state.completed.keys()],
          replans: state.replans,
          revisions: state.revisions,
        },
      };
    }
  }
};
