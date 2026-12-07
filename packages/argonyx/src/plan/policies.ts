import type { GuardRef, Policy } from "../definitions/schemas.js";

/** The policy a task runs under, after the step and the workflow have been merged. */
export interface EffectivePolicy {
  /** Absent: the resolved `max_attempts` limit applies. */
  maxAttempts?: number;
  /** Post guards, in order. */
  guards: GuardRef[];
  review?: { agent: string; maxIterations?: number };
  diagnostic?: { agent: string };
}

const DEFAULT_POST: GuardRef[] = ["schema"];

/**
 * The effective policy for a task whose agent is `agent`: the `execute_plan` step's policy for
 * that agent if it has one, else the workflow's, else the defaults. The first one found is used
 * whole; fields are not merged across levels.
 */
export function resolvePolicy(
  agent: string,
  workflow: Readonly<Record<string, Policy>> | undefined,
  step: Readonly<Record<string, Policy>> | undefined,
): EffectivePolicy {
  const chosen =
    step !== undefined && Object.hasOwn(step, agent)
      ? step[agent]
      : workflow !== undefined && Object.hasOwn(workflow, agent)
        ? workflow[agent]
        : undefined;
  return {
    ...(chosen?.maxAttempts !== undefined ? { maxAttempts: chosen.maxAttempts } : {}),
    guards: chosen?.guards?.post ?? DEFAULT_POST,
    ...(chosen?.review ? { review: chosen.review } : {}),
    ...(chosen?.diagnostic ? { diagnostic: chosen.diagnostic } : {}),
  };
}
