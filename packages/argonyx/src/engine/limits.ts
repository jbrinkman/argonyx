import type { ResolvedLimit } from "../config/limits.js";
import type { AgentDef } from "../definitions/resolve.js";
import type { AgentStep } from "../definitions/schemas.js";

/** A value a workflow or step sets on its own and that may only lower the resolved one. */
export interface OwnLimit {
  value: number;
  locator: string;
}

/** The lowest of the resolved limit and a step's own value; never above the resolved ceiling. */
export function lowered(resolved: ResolvedLimit, own: OwnLimit | undefined): ResolvedLimit {
  if (own === undefined || own.value >= resolved.value) return resolved;
  return {
    value: own.value,
    source: "step",
    locator: own.locator,
    ...(resolved.ceiling !== undefined ? { ceiling: resolved.ceiling } : {}),
  };
}

/**
 * The timeout of one agent step (spec 08): the step's own `timeout_seconds`, else the agent's,
 * else the default. A workflow or project value may only lower it, and nothing exceeds the ceiling.
 * `defaults` is the resolved `step_timeout_seconds` (default already lowered by workflow/project).
 */
export function effectiveStepTimeout(
  defaults: ResolvedLimit,
  step: AgentStep,
  agent: AgentDef,
  stepLocator: string,
): ResolvedLimit {
  let chosen: ResolvedLimit = defaults;
  if (step.timeoutSeconds !== undefined) {
    chosen = {
      value: step.timeoutSeconds,
      source: "step",
      locator: stepLocator,
      ...(defaults.ceiling !== undefined ? { ceiling: defaults.ceiling } : {}),
    };
  } else if (agent.timeoutSeconds !== undefined) {
    chosen = {
      value: agent.timeoutSeconds,
      source: "agent",
      locator: `${agent.provenance.locator}: timeout_seconds`,
      ...(defaults.ceiling !== undefined ? { ceiling: defaults.ceiling } : {}),
    };
  }
  const lowers = defaults.source === "workflow" || defaults.source === "project_settings";
  if (lowers && defaults.value < chosen.value) chosen = defaults;
  if (chosen.ceiling !== undefined && chosen.value > chosen.ceiling) {
    return { ...chosen, value: chosen.ceiling };
  }
  return chosen;
}
