import type { CheckRegistry, StepHandlerRegistry } from "../engine/registries.js";
import { executePlanHandler } from "./execute.js";
import { planHandler } from "./handler.js";
import { issueBodyGuard, issueStandardCheck } from "./intake.js";

export * from "./catalog.js";
export * from "./coverage.js";
export * from "./coverage-table.js";
export { executePlanHandler } from "./execute.js";
export { accept, loadPlan, type PlanRoundArgs, planHandler, runPlanRound } from "./handler.js";
export { issueBodyGuard, issueStandardCheck } from "./intake.js";
export * from "./order.js";
export * from "./policies.js";
export * from "./rules.js";
export * from "./schemas.js";
export * from "./spec-file.js";

/** The `plan` and `execute_plan` handlers for the engine. */
export function planHandlers(
  executePlan: ReturnType<StepHandlerRegistry["resolve"]> = executePlanHandler,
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
