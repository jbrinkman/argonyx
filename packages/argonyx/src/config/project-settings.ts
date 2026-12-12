import { join } from "node:path";
import {
  WORKFLOW_RULE_IDS,
  type WorkflowRuleId,
  type WorkflowSeverity,
} from "../definitions/workflow-security.js";
import { checkShape, deepMerge, type Shape, type ShapeReport } from "./shape.js";
import { LIMIT_NAMES, LIMITS_SHAPE, type LimitName, type UserSettings } from "./user-settings.js";

/**
 * How messages name a project's settings file: it lives in the config folder (not in the
 * repository), and the alias is the project's own. Display text only, built with `join` so it uses
 * the platform's separator like every other path an operator sees; the real path comes from
 * `projectSettingsPath`. Inline code, because many messages become GitHub comments, where a bare
 * `<alias>` is read as an HTML tag and disappears.
 */
export const PROJECT_SETTINGS_FILE = `\`${join("projects", "<alias>", "settings.yaml")}\` in the config folder`;

export interface Gate {
  name: string;
  run: string;
  shell?: string;
  when_changed?: string[];
  timeout_seconds?: number;
}
export interface SetupEntry {
  name: string;
  run: string;
  shell?: string;
  timeout_seconds?: number;
}
export interface Route {
  match: { labels?: string[]; type?: string };
  workflow: string;
}

export interface ProjectSettings {
  setup: SetupEntry[];
  gates: { after_each_task: Gate[]; final: Gate[] };
  routing: { routes: Route[]; default: string };
  labels: Record<string, string>;
  polling?: { poll_interval_minutes?: number; poll_max_backoff_minutes?: number };
  concurrency?: { per_project?: number };
  limits: Partial<Record<LimitName, number>>;
  protected_paths: string[];
  providers: { issue_source: Record<string, unknown>; code_host: Record<string, unknown> };
  /** Severity overrides for the workflow security validator. Rules not listed report `warning`. */
  workflow_rules: Partial<Record<WorkflowRuleId, WorkflowSeverity>>;
}

export const DEFAULT_GATE_TIMEOUT_SECONDS = 600;

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  setup: [],
  gates: { after_each_task: [], final: [] },
  routing: { routes: [], default: "issue-to-pr" },
  labels: {},
  limits: {},
  protected_paths: [],
  providers: { issue_source: {}, code_host: {} },
  workflow_rules: {},
};

const gateShape: Shape = {
  t: "obj",
  keys: {
    name: { t: "str" },
    run: { t: "str" },
    shell: { t: "str" },
    when_changed: { t: "strlist" },
    timeout_seconds: { t: "int", min: 1 },
  },
};
const setupShape: Shape = {
  t: "obj",
  keys: {
    name: { t: "str" },
    run: { t: "str" },
    shell: { t: "str" },
    timeout_seconds: { t: "int", min: 1 },
  },
};

const PROJECT_SHAPE: Shape = {
  t: "obj",
  keys: {
    setup: { t: "list", item: setupShape },
    gates: {
      t: "obj",
      keys: {
        after_each_task: { t: "list", item: gateShape },
        final: { t: "list", item: gateShape },
      },
    },
    routing: {
      t: "obj",
      keys: {
        routes: {
          t: "list",
          item: {
            t: "obj",
            keys: {
              match: {
                t: "obj",
                keys: { labels: { t: "strlist" }, type: { t: "str" } },
              },
              workflow: { t: "str" },
            },
          },
        },
        default: { t: "str" },
      },
    },
    labels: { t: "map", value: { t: "str" } },
    polling: {
      t: "obj",
      keys: {
        poll_interval_minutes: { t: "int", min: 1 },
        poll_max_backoff_minutes: { t: "int", min: 1 },
      },
    },
    concurrency: { t: "obj", keys: { per_project: { t: "int", min: 1 } } },
    limits: LIMITS_SHAPE,
    protected_paths: { t: "strlist" },
    providers: {
      t: "obj",
      keys: {
        issue_source: { t: "map", value: { t: "any" } },
        code_host: { t: "map", value: { t: "any" } },
      },
    },
    workflow_rules: { t: "map", value: { t: "any" } },
  },
};

export interface ParsedProjectSettings {
  settings: ProjectSettings;
  warnings: string[];
  errors: string[];
}

function requireFields(entries: unknown[], at: string, report: ShapeReport): void {
  entries.forEach((entry, i) => {
    const e = entry as Record<string, unknown>;
    for (const field of ["name", "run"]) {
      if (typeof e[field] !== "string" || e[field] === "") {
        report.errors.push(`${at}[${i}].${field}: is required`);
      }
    }
  });
}

const KNOWN_RULES: ReadonlySet<string> = new Set(WORKFLOW_RULE_IDS);

/**
 * Unknown rule ids warn and are dropped. A severity other than `warning` or `error` is a shape
 * error and is dropped, so the rule keeps its default.
 */
function checkWorkflowRules(settings: ProjectSettings, report: ShapeReport): void {
  const rules = settings.workflow_rules as Record<string, unknown>;
  for (const [id, severity] of Object.entries(rules)) {
    if (!KNOWN_RULES.has(id)) {
      report.warnings.push(`workflow_rules.${id}: unknown rule id`);
      delete rules[id];
    } else if (severity !== "warning" && severity !== "error") {
      report.errors.push(`workflow_rules.${id}: must be "warning" or "error"`);
      delete rules[id];
    }
  }
}

/** Schema check and defaults only. Cross-checks against user settings are in `validateProjectSettings`. */
export function parseProjectSettings(raw: unknown): ParsedProjectSettings {
  const report: ShapeReport = { errors: [], warnings: [] };
  const cleaned = raw === undefined || raw === null ? {} : checkShape(raw, PROJECT_SHAPE, report);
  const settings = deepMerge(structuredClone(DEFAULT_PROJECT_SETTINGS), cleaned);
  const routes = settings.routing.routes;
  routes.forEach((route, i) => {
    if (typeof route.workflow !== "string")
      report.errors.push(`routing.routes[${i}].workflow: is required`);
    if (!route.match) report.errors.push(`routing.routes[${i}].match: is required`);
  });
  requireFields(settings.setup, "setup", report);
  requireFields(settings.gates.after_each_task, "gates.after_each_task", report);
  requireFields(settings.gates.final, "gates.final", report);
  checkWorkflowRules(settings, report);
  return { settings, warnings: report.warnings, errors: report.errors };
}

/** Rejects values the user's settings do not allow. Returns the problems; empty means valid. */
export function validateProjectSettings(
  settings: ProjectSettings,
  user: Pick<UserSettings, "concurrency" | "limits" | "polling">,
): string[] {
  const errors: string[] = [];
  const cap = settings.concurrency?.per_project;
  if (cap !== undefined && cap > user.concurrency.global) {
    errors.push(
      `concurrency.per_project: ${cap} is above the global cap ${user.concurrency.global}`,
    );
  }
  for (const name of LIMIT_NAMES) {
    const value = settings.limits[name];
    if (value !== undefined && value > user.limits.ceilings[name]) {
      errors.push(`limits.${name}: ${value} is above the ceiling ${user.limits.ceilings[name]}`);
    }
  }
  const interval = settings.polling?.poll_interval_minutes;
  if (interval !== undefined && interval < 1) {
    errors.push("polling.poll_interval_minutes: must be at least 1");
  }
  const backoff =
    settings.polling?.poll_max_backoff_minutes ?? user.polling.poll_max_backoff_minutes;
  const effectiveInterval = interval ?? user.polling.poll_interval_minutes;
  if (backoff < effectiveInterval) {
    errors.push("polling.poll_max_backoff_minutes: must be at least poll_interval_minutes");
  }
  const timeoutCeiling = user.limits.ceilings.step_timeout_seconds;
  const timed: Array<[string, { timeout_seconds?: number }]> = [
    ...settings.setup.map((e, i) => [`setup[${i}]`, e] as [string, SetupEntry]),
    ...settings.gates.after_each_task.map(
      (g, i) => [`gates.after_each_task[${i}]`, g] as [string, Gate],
    ),
    ...settings.gates.final.map((g, i) => [`gates.final[${i}]`, g] as [string, Gate]),
  ];
  for (const [at, entry] of timed) {
    if (entry.timeout_seconds !== undefined && entry.timeout_seconds > timeoutCeiling) {
      errors.push(
        `${at}.timeout_seconds: ${entry.timeout_seconds} is above the ceiling ${timeoutCeiling}`,
      );
    }
  }
  return errors;
}
