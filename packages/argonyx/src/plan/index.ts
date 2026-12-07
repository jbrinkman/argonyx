import type { CheckRegistry, StepHandlerRegistry } from "../engine/registries.js";
import { planHandler } from "./handler.js";
import { issueBodyGuard, issueStandardCheck } from "./intake.js";

export * from "./catalog.js";
export * from "./coverage.js";
export { accept, loadPlan, type PlanRoundArgs, planHandler, runPlanRound } from "./handler.js";
export { issueBodyGuard, issueStandardCheck } from "./intake.js";
export * from "./rules.js";
export * from "./schemas.js";
export * from "./spec-file.js";

/** The `plan` handler for the engine. Spec 12 supplies `execute_plan`; pass it as `executePlan`. */
export function planHandlers(
  executePlan?: ReturnType<StepHandlerRegistry["resolve"]>,
): StepHandlerRegistry {
  return {
    resolve: (kind) =>
      kind === "plan" ? planHandler : kind === "execute_plan" ? executePlan : undefined,
  };
}

/** Guards this spec adds. Pass as `extra` to `createGuardRegistry` or `guardEngineDeps`. */
export const planGuards = { issue_body: issueBodyGuard } as const;

export function planChecks(extra: Record<string, CheckRegistryFn> = {}): CheckRegistry {
  const checks: Record<string, CheckRegistryFn> = { issue_standard: issueStandardCheck, ...extra };
  return { resolve: (name) => (Object.hasOwn(checks, name) ? checks[name] : undefined) };
}

type CheckRegistryFn = NonNullable<ReturnType<CheckRegistry["resolve"]>>;
