import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { checkShape, deepMerge, type Shape } from "./shape.js";

/** The five limits a workflow or project may lower. */
export const LIMIT_NAMES = [
  "max_step_executions",
  "max_attempts",
  "max_iterations",
  "max_rounds",
  "step_timeout_seconds",
] as const;
export type LimitName = (typeof LIMIT_NAMES)[number];
export type LimitValues = Record<LimitName, number>;

export interface Profile {
  tiers: Record<string, string>;
}

export interface UserSettings {
  active_profile: string;
  profiles: Record<string, Profile>;
  allowed_models: string[];
  concurrency: { global: number; per_project: number };
  polling: { poll_interval_minutes: number; poll_max_backoff_minutes: number };
  limits: { defaults: LimitValues; ceilings: LimitValues };
  max_replans: number;
  follow_up_limit: number;
  provider_extensions: string[];
  max_consecutive_interruptions: number;
  max_consecutive_unconfirmed_failures: number;
  unconfirmed_failure_backoff_minutes: number;
  max_delivery_attempts: number;
}

/** Spec 08 D14, owner-reviewed. */
export const DEFAULT_USER_SETTINGS: UserSettings = {
  active_profile: "default",
  profiles: {},
  allowed_models: [],
  concurrency: { global: 10, per_project: 10 },
  polling: { poll_interval_minutes: 1, poll_max_backoff_minutes: 15 },
  limits: {
    defaults: {
      max_step_executions: 200,
      max_attempts: 3,
      max_iterations: 3,
      max_rounds: 3,
      step_timeout_seconds: 600,
    },
    ceilings: {
      max_step_executions: 500,
      max_attempts: 5,
      max_iterations: 5,
      max_rounds: 5,
      step_timeout_seconds: 7200,
    },
  },
  max_replans: 2,
  follow_up_limit: 5,
  provider_extensions: [],
  max_consecutive_interruptions: 3,
  max_consecutive_unconfirmed_failures: 3,
  unconfirmed_failure_backoff_minutes: 5,
  max_delivery_attempts: 3,
};

const positive: Shape = { t: "int", min: 1 };
export const LIMITS_SHAPE: Shape = {
  t: "obj",
  keys: Object.fromEntries(LIMIT_NAMES.map((name) => [name, positive])),
};

const USER_SHAPE: Shape = {
  t: "obj",
  keys: {
    active_profile: { t: "str" },
    profiles: {
      t: "map",
      value: { t: "obj", keys: { tiers: { t: "map", value: { t: "str" } } } },
    },
    allowed_models: { t: "strlist" },
    concurrency: { t: "obj", keys: { global: positive, per_project: positive } },
    polling: {
      t: "obj",
      keys: { poll_interval_minutes: positive, poll_max_backoff_minutes: positive },
    },
    limits: { t: "obj", keys: { defaults: LIMITS_SHAPE, ceilings: LIMITS_SHAPE } },
    max_replans: { t: "int", min: 0 },
    follow_up_limit: { t: "int", min: 0 },
    provider_extensions: { t: "strlist" },
    max_consecutive_interruptions: { t: "int", min: 0 },
    max_consecutive_unconfirmed_failures: { t: "int", min: 0 },
    unconfirmed_failure_backoff_minutes: positive,
    max_delivery_attempts: { t: "int", min: 1 },
  },
};

export interface LoadedUserSettings {
  settings: UserSettings;
  /** The file as loaded; empty when it does not exist. */
  text: string;
  warnings: string[];
  errors: string[];
}

/** Validates already-parsed YAML and merges it over the code defaults. */
export function parseUserSettings(raw: unknown): LoadedUserSettings {
  const report = { errors: [] as string[], warnings: [] as string[] };
  const cleaned = raw === undefined || raw === null ? {} : checkShape(raw, USER_SHAPE, report);
  const settings = deepMerge(structuredClone(DEFAULT_USER_SETTINGS), cleaned);
  for (const name of LIMIT_NAMES) {
    if (settings.limits.defaults[name] > settings.limits.ceilings[name]) {
      report.errors.push(
        `limits.defaults.${name}: ${settings.limits.defaults[name]} is above the ceiling ${settings.limits.ceilings[name]}`,
      );
    }
  }
  if (settings.polling.poll_max_backoff_minutes < settings.polling.poll_interval_minutes) {
    report.errors.push("polling.poll_max_backoff_minutes: must be at least poll_interval_minutes");
  }
  return { settings, text: "", warnings: report.warnings, errors: report.errors };
}

/** Reads `<configRepo>/settings.yaml`. A missing file means all defaults. */
export async function loadUserSettings(configRepo: string): Promise<LoadedUserSettings> {
  let text: string;
  try {
    text = await readFile(join(configRepo, "settings.yaml"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseUserSettings(undefined);
    throw error;
  }
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    const result = parseUserSettings(undefined);
    result.errors.push(`settings.yaml: invalid YAML (${(error as Error).message.split("\n")[0]})`);
    return { ...result, text };
  }
  return { ...parseUserSettings(raw), text };
}
