import type { AgentDoc, WorkflowDoc } from "../definitions/schemas.js";
import {
  DEFAULT_GATE_TIMEOUT_SECONDS,
  PROJECT_SETTINGS_FILE,
  type ProjectSettings,
} from "./project-settings.js";
import type { LimitName, UserSettings } from "./user-settings.js";

/** Mirrors spec 09's `LimitKey`. */
export type LimitKey =
  | LimitName
  | "max_replans"
  | "review_max_iterations"
  | "max_result_retries"
  | "follow_up_limit"
  | "gate_timeout_seconds"
  | "concurrency_global"
  | "concurrency_per_project"
  | "max_consecutive_interruptions"
  | "max_delivery_attempts";

export type LimitSource =
  | "code_default"
  | "user_settings"
  | "project_settings"
  | "workflow"
  | "agent"
  | "step"
  | "gate";

export interface ResolvedLimit {
  value: number;
  source: LimitSource;
  /** The file and key that set the winning value. */
  locator: string;
  ceiling?: number;
}
export type ResolvedLimits = Record<LimitKey, ResolvedLimit>;

/**
 * Code defaults for the per-construct limits spec 08 does not give numbers for (a spec gap,
 * flagged in docs/configuration.md): review rounds follow `max_iterations`, gates follow the
 * documented 600 s timeout, and result retries default to 2.
 */
export const MAX_RESULT_RETRIES_DEFAULT = 2;

export interface ResolveLimitsInput {
  userSettings: UserSettings;
  projectSettings?: ProjectSettings;
  /** The workflow document and the locator of its file (for example `workflows/x/workflow.yaml`). */
  workflow?: { doc: WorkflowDoc; locator: string };
  agent?: { doc: AgentDoc; locator: string };
  /** The step's own timeout, when it sets one. */
  step?: { timeoutSeconds?: number; locator: string };
}

const USER_FILE = "settings.yaml";

interface Candidate {
  value: number;
  source: LimitSource;
  locator: string;
}

function lowest(candidates: Candidate[], ceiling: number | undefined): ResolvedLimit {
  let best = candidates[0] as Candidate;
  for (const c of candidates) if (c.value < best.value) best = c;
  const out: ResolvedLimit = { value: best.value, source: best.source, locator: best.locator };
  if (ceiling !== undefined) {
    out.ceiling = ceiling;
    if (out.value > ceiling) {
      return {
        value: ceiling,
        source: "user_settings",
        locator: `${USER_FILE}: limits.ceilings`,
        ceiling,
      };
    }
  }
  return out;
}

function workflowCamel(name: LimitName): keyof NonNullable<WorkflowDoc["limits"]> {
  const map = {
    max_step_executions: "maxStepExecutions",
    max_attempts: "maxAttempts",
    max_iterations: "maxIterations",
    max_rounds: "maxRounds",
    step_timeout_seconds: "stepTimeoutSeconds",
  } as const;
  return map[name];
}

/** Resolves every limit with its provenance (spec 08 D12). */
export function resolveLimits(input: ResolveLimitsInput): ResolvedLimits {
  const { userSettings: user, projectSettings: project, workflow, agent, step } = input;
  const out = {} as Record<LimitKey, ResolvedLimit>;

  const lowerable = (name: LimitName): Candidate[] => {
    const candidates: Candidate[] = [
      {
        value: user.limits.defaults[name],
        source: "user_settings",
        locator: `${USER_FILE}: limits.defaults.${name}`,
      },
    ];
    const w = workflow?.doc.limits?.[workflowCamel(name)];
    if (w !== undefined) {
      candidates.push({
        value: w,
        source: "workflow",
        locator: `${workflow?.locator}: limits.${name}`,
      });
    }
    const p = project?.limits[name];
    if (p !== undefined) {
      candidates.push({
        value: p,
        source: "project_settings",
        locator: `${PROJECT_SETTINGS_FILE}: limits.${name}`,
      });
    }
    return candidates;
  };

  for (const name of [
    "max_step_executions",
    "max_attempts",
    "max_iterations",
    "max_rounds",
  ] as const) {
    out[name] = lowest(lowerable(name), user.limits.ceilings[name]);
  }

  // Step timeout: the step's own value, else the agent's, else the settings default is the base;
  // a workflow or project value may then only lower it.
  const base: Candidate =
    step?.timeoutSeconds !== undefined
      ? { value: step.timeoutSeconds, source: "step", locator: `${step.locator}: timeout_seconds` }
      : agent?.doc.timeoutSeconds !== undefined
        ? {
            value: agent.doc.timeoutSeconds,
            source: "agent",
            locator: `${agent.locator}: timeout_seconds`,
          }
        : {
            value: user.limits.defaults.step_timeout_seconds,
            source: "user_settings",
            locator: `${USER_FILE}: limits.defaults.step_timeout_seconds`,
          };
  const timeoutCandidates = [base];
  const wt = workflow?.doc.limits?.stepTimeoutSeconds;
  if (wt !== undefined) {
    timeoutCandidates.push({
      value: wt,
      source: "workflow",
      locator: `${workflow?.locator}: limits.step_timeout_seconds`,
    });
  }
  const pt = project?.limits.step_timeout_seconds;
  if (pt !== undefined) {
    timeoutCandidates.push({
      value: pt,
      source: "project_settings",
      locator: `${PROJECT_SETTINGS_FILE}: limits.step_timeout_seconds`,
    });
  }
  out.step_timeout_seconds = lowest(timeoutCandidates, user.limits.ceilings.step_timeout_seconds);

  // Review rounds: the lowest `review.max_iterations` among the workflow's policies lowers the
  // `max_iterations` base.
  const reviewCandidates: Candidate[] = [
    {
      value: out.max_iterations.value,
      source: out.max_iterations.source,
      locator: out.max_iterations.locator,
    },
  ];
  for (const [policyName, policy] of Object.entries(workflow?.doc.policies ?? {})) {
    if (policy.review?.maxIterations !== undefined) {
      reviewCandidates.push({
        value: policy.review.maxIterations,
        source: "step",
        locator: `${workflow?.locator}: policies.${policyName}.review.max_iterations`,
      });
    }
  }
  out.review_max_iterations = lowest(reviewCandidates, user.limits.ceilings.max_iterations);

  // Gate and setup timeouts: 600 s unless a gate or setup entry in project settings lowers it.
  const gateCandidates: Candidate[] = [
    { value: DEFAULT_GATE_TIMEOUT_SECONDS, source: "code_default", locator: "code default" },
  ];
  if (project) {
    const entries: Array<[string, { timeout_seconds?: number }]> = [
      ...project.setup.map((e, i) => [`setup[${i}]`, e] as [string, typeof e]),
      ...project.gates.after_each_task.map(
        (g, i) => [`gates.after_each_task[${i}]`, g] as [string, typeof g],
      ),
      ...project.gates.final.map((g, i) => [`gates.final[${i}]`, g] as [string, typeof g]),
    ];
    for (const [at, entry] of entries) {
      if (entry.timeout_seconds !== undefined) {
        gateCandidates.push({
          value: entry.timeout_seconds,
          source: "gate",
          locator: `${PROJECT_SETTINGS_FILE}: ${at}.timeout_seconds`,
        });
      }
    }
  }
  out.gate_timeout_seconds = lowest(gateCandidates, user.limits.ceilings.step_timeout_seconds);

  const fromUser = (value: number, key: string): ResolvedLimit => ({
    value,
    source: "user_settings",
    locator: `${USER_FILE}: ${key}`,
  });
  out.max_replans = fromUser(user.max_replans, "max_replans");
  out.follow_up_limit = fromUser(user.follow_up_limit, "follow_up_limit");
  out.max_consecutive_interruptions = fromUser(
    user.max_consecutive_interruptions,
    "max_consecutive_interruptions",
  );
  out.max_delivery_attempts = fromUser(user.max_delivery_attempts, "max_delivery_attempts");
  out.max_result_retries = {
    value: MAX_RESULT_RETRIES_DEFAULT,
    source: "code_default",
    locator: "code default",
  };
  out.concurrency_global = fromUser(user.concurrency.global, "concurrency.global");
  const perProject: Candidate[] = [
    {
      value: user.concurrency.per_project,
      source: "user_settings",
      locator: `${USER_FILE}: concurrency.per_project`,
    },
  ];
  if (project?.concurrency?.per_project !== undefined) {
    perProject.push({
      value: project.concurrency.per_project,
      source: "project_settings",
      locator: `${PROJECT_SETTINGS_FILE}: concurrency.per_project`,
    });
  }
  out.concurrency_per_project = lowest(perProject, user.concurrency.global);
  return out;
}
