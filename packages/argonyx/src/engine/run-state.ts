import type { StepKind } from "../db/types.js";
import {
  type ConditionText,
  conditionList,
  evaluateCondition,
  parseCondition,
} from "../definitions/conditions.js";
import { emitLimitNotice, type LimitNotice } from "./notices.js";
import type { EngineDeps, RunContext, RunOutcome, StepView } from "./types.js";

/** Where a resumed run re-enters the step list. `segs` is the step path split on `/`. */
export interface ResumePosition {
  kind: "continue" | "retry";
  segs: string[];
}

export type Flow = { k: "ok" } | { k: "stop"; outcome: RunOutcome };
export const OK: Flow = { k: "ok" };

export interface Baseline {
  attempts: number;
  iterations: number;
}

/** Mutable state of one `executeRun` or `resumeRun` call. */
export interface RunState {
  deps: EngineDeps;
  ctx: RunContext;
  results: Map<string, Record<string, unknown>>;
  artifacts: Map<string, string>;
  executions: number;
  /** Highest attempt number seen for a step path. */
  attempts: Map<string, number>;
  /** Iterations started for a loop path. */
  iterations: Map<string, number>;
  baselines: Map<string, Baseline>;
  /** Step id of the loop row for a loop path. */
  loopRows: Map<string, string>;
  notices: string[];
}

export function newRunState(deps: EngineDeps, ctx: RunContext): RunState {
  return {
    deps,
    ctx,
    results: new Map(),
    artifacts: new Map(),
    executions: 0,
    attempts: new Map(),
    iterations: new Map(),
    baselines: new Map(),
    loopRows: new Map(),
    notices: [],
  };
}

export function baselineOf(r: RunState, key: string): Baseline {
  return r.baselines.get(key) ?? { attempts: 0, iterations: 0 };
}

export function view(
  r: RunState,
  stepId: string,
  parent: string | undefined,
  path: string,
): StepView {
  return {
    stepId,
    ...(parent !== undefined ? { parentStepId: parent } : {}),
    path,
    results: r.results,
    artifacts: r.artifacts,
    notices: r.notices,
    addExecutions: (n) => {
      r.executions += n;
    },
    setArtifact: (key, text) => {
      r.artifacts.set(key, text);
    },
    baseline: (key) => baselineOf(r, key),
  };
}

export function stop(outcome: RunOutcome): Flow {
  return { k: "stop", outcome };
}

export function failFlow(r: RunState, reason: string, originStepId?: string): Flow {
  return stop({
    state: "failed",
    reason,
    ...(originStepId !== undefined ? { originStepId } : {}),
    ...(r.notices.length > 0 ? { notices: [...r.notices] } : {}),
  });
}

export function emit(r: RunState, notice: LimitNotice): string {
  const text = emitLimitNotice(r.deps, r.ctx, notice);
  r.notices.push(text);
  return text;
}

/** The value an `artifact` reference resolves to: an `artifact` string field or joined findings. */
export function artifactOf(result: Record<string, unknown>): string | undefined {
  if (typeof result.artifact === "string") return result.artifact;
  if (Array.isArray(result.findings)) return result.findings.map(String).join("\n");
  return undefined;
}

export function resultsObject(r: RunState): Record<string, Record<string, unknown>> {
  return Object.fromEntries(r.results);
}

export type IfOutcome = { ok: true; value: boolean } | { ok: false; error: string };

/** Every condition in the list must hold. A condition that does not parse is an error value. */
export function evaluateIf(r: RunState, text: ConditionText): IfOutcome {
  const results = resultsObject(r);
  let value = true;
  for (const item of conditionList(text)) {
    const parsed = parseCondition(item);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    if (!evaluateCondition(parsed.value, results)) value = false;
  }
  return { ok: true, value };
}

export function pathKey(segs: readonly string[]): string {
  return segs.join("/");
}

/** Records the structured result (and artifact) of a step and keeps it for later conditions. */
export function storeResult(
  r: RunState,
  stepKey: string,
  result: Record<string, unknown>,
  artifact: string | undefined,
): string {
  const hash = r.deps.store.putPayload(JSON.stringify(result), "result");
  if (artifact !== undefined) r.deps.store.putPayload(artifact, "artifact");
  r.results.set(stepKey, result);
  const text = artifact ?? artifactOf(result);
  if (text !== undefined) r.artifacts.set(stepKey, text);
  return hash;
}

export type Opened = { ok: true; stepId: string } | { ok: false; flow: Flow };

/** Opens a step row and counts the execution. Exceeding the cap fails the run, never punches out. */
export function openStep(
  r: RunState,
  input: {
    path: string;
    stepKey: string;
    kind: StepKind;
    agent?: string;
    attempt?: number;
    parent?: string;
  },
): Opened {
  const { deps, ctx } = r;
  const stepId = deps.store.startStep({
    stepId: deps.newId(),
    runId: ctx.runId,
    path: input.path,
    stepKey: input.stepKey,
    kind: input.kind,
    ...(input.agent !== undefined ? { agent: input.agent } : {}),
    ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
    ...(input.parent !== undefined ? { parentStepId: input.parent } : {}),
  });
  r.executions += 1;
  const cap = deps.limits.max_step_executions;
  if (r.executions > cap.value) {
    emit(r, {
      key: "max_step_executions",
      scope: `run ${ctx.runId}, step ${input.path} (${input.stepKey})`,
      value: cap.value,
      source: cap.source,
      locator: cap.locator,
      ...(cap.ceiling !== undefined ? { ceiling: cap.ceiling } : {}),
      effect: `the run was stopped before step ${input.stepKey} after ${cap.value} step executions; the run failed with no punch-out.`,
      adjust: [],
    });
    deps.store.appendStepEvent({
      stepId,
      kind: "finished",
      outcome: "failed",
      reason: "step_cap_exceeded",
    });
    return { ok: false, flow: failFlow(r, "step_cap_exceeded", stepId) };
  }
  return { ok: true, stepId };
}

export function finishStep(
  r: RunState,
  stepId: string,
  outcome: "completed" | "failed" | "punched_out" | "cancelled" | "exhausted",
  extra: { resultHash?: string; reason?: string } = {},
): void {
  r.deps.store.appendStepEvent({
    stepId,
    kind: "finished",
    outcome,
    ...(extra.resultHash !== undefined ? { resultHash: extra.resultHash } : {}),
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
  });
}
