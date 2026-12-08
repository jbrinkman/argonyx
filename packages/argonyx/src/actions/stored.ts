import type { ReadOnlyStore } from "../db/store.js";
import type { Step } from "../definitions/schemas.js";
import type { RunContext } from "../engine/types.js";

/** The latest stored result of a step, by step key, or undefined when it has none. */
export function storedResult(
  store: Pick<ReadOnlyStore, "stepResults" | "getPayload">,
  runId: string,
  stepKey: string,
): Record<string, unknown> | undefined {
  const hash = store.stepResults(runId).get(stepKey);
  if (hash === undefined) return undefined;
  const text = store.getPayload(hash);
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function findStep(steps: readonly Step[], match: (step: Step) => boolean): Step | undefined {
  for (const step of steps) {
    if (match(step)) return step;
    if (step.kind === "loop") {
      const inner = findStep(step.steps, match);
      if (inner) return inner;
    }
  }
  return undefined;
}

const fromArg = (args: Record<string, unknown>): string | undefined =>
  typeof args.from === "string" && args.from !== "" ? args.from : undefined;

/** The plan step an action reads: its `from` argument, else the workflow's first `plan` step. */
export function planStepId(ctx: RunContext, args: Record<string, unknown>): string | undefined {
  return fromArg(args) ?? findStep(ctx.workflow.steps, (s) => s.kind === "plan")?.id;
}

/** The step an action reads: its `from` argument, else `fallback`. */
export function fromStep(args: Record<string, unknown>, fallback: string): string {
  return fromArg(args) ?? fallback;
}

export const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

function collectSteps(steps: readonly Step[], match: (step: Step) => boolean): Step[] {
  return steps.flatMap((step) => [
    ...(match(step) ? [step] : []),
    ...(step.kind === "loop" ? collectSteps(step.steps, match) : []),
  ]);
}

/**
 * The ids of every `execute_plan` step that runs the plan of step `planStepId`, in workflow order.
 * A workflow may declare several (for example conditional ones), so a reader picks the one that
 * has a recorded result.
 */
export function executeStepsOf(ctx: RunContext, planStepId: string): string[] {
  return collectSteps(
    ctx.workflow.steps,
    (s) => s.kind === "execute_plan" && s.executePlan === planStepId,
  ).map((s) => s.id);
}
