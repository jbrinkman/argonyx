import type { ExecutePlanStep, PlanStep } from "../definitions/schemas.js";
import type { EngineDeps, RunContext, StepResult, StepView } from "./types.js";

export type HandlerKind = "plan" | "execute_plan";

export type StepHandler = (
  deps: EngineDeps,
  ctx: RunContext,
  step: PlanStep | ExecutePlanStep,
  state: StepView,
) => Promise<StepResult>;

/** Maps a step kind to its handler. Specs 11 and 12 register `plan` and `execute_plan`. */
export interface StepHandlerRegistry {
  resolve(kind: HandlerKind): StepHandler | undefined;
}

export interface ActionOutcome {
  ok: boolean;
  detail?: unknown;
  /** The standardized issue body replaces the original for every later step. */
  inputPatch?: { body?: string; original?: string };
  /** Limit notices the action emitted; a failing action's reach the run's failure comment. */
  notices?: string[];
}

export interface FailureInfo {
  reason: string;
  originStepId?: string;
  notices: readonly string[];
}

/** Where an action was called from, for actions whose canonical key depends on it. */
export interface ActionInfo {
  /** Present when the action runs from `on_failure.actions`. */
  failure?: FailureInfo;
  /** The `actions` step that called the action, and the action's position in that step. */
  stepId?: string;
  index?: number;
  /**
   * The path of the loop iteration the step runs in, so a step that runs once per iteration has a
   * distinct identity each time. Absent for a step outside any loop.
   */
  loopPath?: string;
}

export interface EngineAction {
  name: string;
  run(
    ctx: RunContext,
    deps: EngineDeps,
    args: Record<string, unknown>,
    info?: ActionInfo,
  ): Promise<ActionOutcome>;
}

export interface ActionRegistry {
  resolve(name: string): EngineAction | undefined;
}

export interface CheckOutcome {
  status: string;
  findings: string[];
}

export type CheckFn = (ctx: RunContext, deps: EngineDeps) => Promise<CheckOutcome>;

export interface CheckRegistry {
  resolve(name: string): CheckFn | undefined;
}
