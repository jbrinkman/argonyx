import type { LimitKey, LimitSource } from "../config/limits.js";
import { PROJECT_SETTINGS_FILE } from "../config/project-settings.js";
import { redact } from "../db/redact.js";
import type { EngineDeps, RunContext } from "./types.js";

export type { LimitKey };

export interface LimitNotice {
  key: LimitKey;
  /** Run id and step path, or the project for a cap. */
  scope: string;
  value: number;
  source: LimitSource;
  locator: string;
  ceiling?: number;
  /** What happened and what happens next. */
  effect: string;
  /** Exact settings or files to change. */
  adjust: string[];
}

export interface LimitDescription {
  title: string;
  unit: string;
  /** What the limit bounds. */
  what: string;
  /** How to change it, as exact settings or files. Used when a notice carries no `adjust`. */
  adjust: string[];
  /** The ceiling setting, for limits that have one. */
  ceilingSetting?: string;
}

export const LIMIT_KEYS: Record<LimitKey, LimitDescription> = {
  step_timeout_seconds: {
    title: "step timeout",
    unit: "seconds",
    what: "the wall-clock time one agent step may run",
    adjust: [
      "set timeout_seconds on the step or in the agent file",
      "raise limits.defaults.step_timeout_seconds in settings.yaml",
    ],
    ceilingSetting: "limits.ceilings.step_timeout_seconds",
  },
  max_attempts: {
    title: "attempts per step",
    unit: "attempts",
    what: "how many times one step may be run before it is exhausted",
    adjust: ["raise limits.defaults.max_attempts in settings.yaml"],
    ceilingSetting: "limits.ceilings.max_attempts",
  },
  max_iterations: {
    title: "loop iterations",
    unit: "iterations",
    what: "how many times a loop may run before it is exhausted",
    adjust: [
      "raise max_iterations on the loop in the workflow file",
      "raise limits.defaults.max_iterations in settings.yaml",
    ],
    ceilingSetting: "limits.ceilings.max_iterations",
  },
  max_rounds: {
    title: "planning rounds",
    unit: "rounds",
    what: "how many plan and review rounds a plan step may run",
    adjust: [
      "raise max_rounds on the plan step in the workflow file",
      "raise limits.defaults.max_rounds in settings.yaml",
    ],
    ceilingSetting: "limits.ceilings.max_rounds",
  },
  max_step_executions: {
    title: "step executions per run",
    unit: "step executions",
    what: "how many step executions, retries and loop iterations included, one run may use",
    adjust: [
      "raise limits.defaults.max_step_executions in settings.yaml",
      "simplify the workflow so it needs fewer steps",
    ],
    ceilingSetting: "limits.ceilings.max_step_executions",
  },
  max_replans: {
    title: "replans",
    unit: "replans",
    what: "how many times execute_plan may replan after a failed task",
    adjust: ["raise max_replans in settings.yaml"],
  },
  review_max_iterations: {
    title: "review iterations",
    unit: "iterations",
    what: "how many review rounds a policy's reviewer may run",
    adjust: [
      "raise review.max_iterations on the policy in the workflow file",
      "raise limits.defaults.max_iterations in settings.yaml",
    ],
    ceilingSetting: "limits.ceilings.max_iterations",
  },
  max_result_retries: {
    title: "invalid result retries",
    unit: "retries",
    what: "how many invalid submit_result calls one agent session may make",
    adjust: ["this is a code default (MAX_RESULT_RETRIES_DEFAULT); it has no setting yet"],
  },
  follow_up_limit: {
    title: "follow-up tasks",
    unit: "follow-ups",
    what: "how many follow-up tasks one run may add",
    adjust: ["raise follow_up_limit in settings.yaml"],
  },
  gate_timeout_seconds: {
    title: "gate timeout",
    unit: "seconds",
    what: "the time one validation gate or setup command may run",
    adjust: [`set timeout_seconds on the gate in ${PROJECT_SETTINGS_FILE}`],
    ceilingSetting: "limits.ceilings.step_timeout_seconds",
  },
  concurrency_global: {
    title: "global concurrency",
    unit: "runs",
    what: "how many runs may be active across every project",
    adjust: ["raise concurrency.global in settings.yaml"],
  },
  concurrency_per_project: {
    title: "per-project concurrency",
    unit: "runs",
    what: "how many runs may be active in one project",
    adjust: [
      "raise concurrency.per_project in settings.yaml",
      `raise concurrency.per_project in ${PROJECT_SETTINGS_FILE} (it can only lower the user value)`,
    ],
    ceilingSetting: "concurrency.global",
  },
  max_consecutive_interruptions: {
    title: "consecutive interruptions",
    unit: "interrupted runs",
    what: "how many runs in a row may be interrupted before an issue stops being re-admitted",
    adjust: ["raise max_consecutive_interruptions in settings.yaml"],
  },
  max_delivery_attempts: {
    title: "delivery attempts",
    unit: "tries",
    what: "how many tries, including the first, one pull request open may make before the run fails",
    adjust: ["raise max_delivery_attempts in settings.yaml"],
  },
};

/** Plain text in a fixed shape: no markdown tables, no secrets. */
export function formatLimitNotice(n: LimitNotice): string {
  const d = LIMIT_KEYS[n.key];
  const ceiling = n.ceiling === undefined ? "" : ` (ceiling ${n.ceiling})`;
  const adjust = (n.adjust.length > 0 ? n.adjust : d.adjust).join(", or ");
  const lines = [
    `LIMIT HIT: ${d.title} (${n.key})`,
    `Where: ${n.scope}`,
    `Limit: ${n.value} ${d.unit}, set by ${n.locator}${ceiling}`,
    `Effect: ${n.effect}`,
    `To change it: ${adjust}.${
      n.ceiling !== undefined && d.ceilingSetting !== undefined
        ? ` The most it can be set to is ${d.ceilingSetting} (${n.ceiling}).`
        : ""
    }`,
  ];
  return redact(lines.join("\n"));
}

/**
 * Records the notice as a limit event (full text stored as a payload), logs it at WARN, and
 * returns the text for the run outcome. Callers decide when a limit has stopped work.
 */
export function emitLimitNotice(deps: EngineDeps, ctx: RunContext, notice: LimitNotice): string {
  const text = formatLimitNotice(notice);
  deps.store.recordLimitEvent({
    runId: ctx.runId,
    projectId: ctx.projectId,
    limitKey: notice.key,
    scope: notice.scope,
    value: String(notice.value),
    source: notice.source,
    locator: notice.locator,
    ...(notice.ceiling !== undefined ? { ceiling: String(notice.ceiling) } : {}),
    consequence: notice.effect,
    notice: text,
  });
  deps.logger.warn({ limit: notice.key, run_id: ctx.runId, scope: notice.scope }, text);
  return text;
}
