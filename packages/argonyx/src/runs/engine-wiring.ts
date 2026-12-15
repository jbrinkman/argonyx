import type { ExtensionRef, ModelRuntime, runAgent, StructuredLogger } from "@argonyx/subagents";
import { deliveryEvidence } from "../actions/delivery-evidence.js";
import type { LoadedLibrary } from "../config/library.js";
import { resolveLimits } from "../config/limits.js";
import type { ResolvedProfile } from "../config/profiles.js";
import type { Store } from "../db/store.js";
import {
  type DefinitionSet,
  type Issue,
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
  validateDefinitions,
  validateWorkflowSecurity,
  type WorkflowDef,
  type WorkflowRuleId,
  type WorkflowSeverity,
} from "../definitions/index.js";
import type { ActionRegistry } from "../engine/registries.js";
import type { EngineDeps } from "../engine/types.js";
import type { ProcessRunner } from "../gates/process.js";
import type { Git } from "../git/types.js";
import { guardEngineDeps } from "../guards/engine-deps.js";
import { planChecks, planGuards, planHandlers } from "../plan/index.js";
import type { ProjectRuntime } from "./types.js";

export interface LoadedDefinitions {
  set: DefinitionSet;
  /** Every validation error, formatted one per line; empty when the set is valid. */
  errors: string[];
  warnings: string[];
}

function format(issue: Issue): string {
  return `${issue.code} ${issue.locator}: ${issue.message}`;
}

/**
 * Runs the workflow rules over every workflow and converts each finding to an `Issue`. Each
 * workflow is checked alone, so its finding names it through its own provenance locator. A
 * finding of severity `error` goes to `errors`, one of severity `warning` to `warnings`.
 */
export function workflowIssues(
  set: DefinitionSet,
  severities: Partial<Record<WorkflowRuleId, WorkflowSeverity>> = {},
): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  for (const workflow of set.workflows.values()) {
    const single: DefinitionSet = {
      ...set,
      workflows: new Map([[workflow.name, workflow]]),
    };
    for (const finding of validateWorkflowSecurity(single, { severities })) {
      const issue: Issue = {
        code: finding.id,
        locator: `${workflow.provenance.locator}#${finding.stepPath}`,
        message: `${finding.message}. ${finding.change}`,
      };
      (finding.severity === "error" ? errors : warnings).push(issue);
    }
  }
  return { errors, warnings };
}

/**
 * Validates the definitions the watcher loaded at start against the real name sets and the run's
 * active profile, then runs the workflow rules with the project's severities. Nothing is read
 * here: the set is the one every run of this watcher uses.
 */
export function checkRunDefinitions(input: {
  library: LoadedLibrary;
  profile: ResolvedProfile;
  workflowRules?: Partial<Record<WorkflowRuleId, WorkflowSeverity>>;
}): LoadedDefinitions {
  const { set, report } = input.library;
  const result = validateDefinitions(
    set,
    {
      knownTools: new Set(KNOWN_TOOLS),
      tiers: new Set(Object.keys(input.profile.tiers)),
      knownActions: new Set(KNOWN_ACTIONS),
      knownGuards: new Set(KNOWN_GUARDS),
      knownChecks: new Set(KNOWN_CHECKS),
      stage: "run",
    },
    report,
  );
  const rules = workflowIssues(set, input.workflowRules);
  return {
    set,
    errors: [...result.errors, ...rules.errors].map(format),
    warnings: [...result.warnings, ...rules.warnings].map(format),
  };
}

export interface EngineWiring {
  store: Store;
  project: ProjectRuntime;
  definitions: DefinitionSet;
  workflow: WorkflowDef;
  profile: ResolvedProfile;
  runAgent: typeof runAgent;
  modelRuntime?: ModelRuntime | undefined;
  actions: ActionRegistry;
  logger: StructuredLogger;
  now: () => Date;
  newId: () => string;
  git: Git;
  /** Starts gate commands; default a real process. Tests inject a fake. */
  exec?: ProcessRunner | undefined;
}

/** The provider extensions the user lists, named explicitly for every agent session. */
function extensionRefs(paths: readonly string[]): ExtensionRef[] {
  return paths.map((path) => ({ path }));
}

/**
 * Assembles `EngineDeps` for one run: limits resolved with provenance, the guard registry, the
 * `plan` and `execute_plan` handlers, the action registry, and a `runAgent` that adds the
 * user's provider extensions to every session.
 */
export function buildEngineDeps(w: EngineWiring): EngineDeps {
  const { settings } = w.project.projectSettings;
  const user = w.project.userSettings;
  const extensions = extensionRefs(user.provider_extensions);
  const guard = guardEngineDeps(settings, {
    git: w.git,
    extra: planGuards,
    ...(w.exec ? { exec: w.exec } : {}),
  });
  const baseRun = w.runAgent;
  const wrapped: typeof runAgent = (spec, hooks, signal, options) =>
    baseRun(
      extensions.length === 0
        ? spec
        : { ...spec, extensions: [...(spec.extensions ?? []), ...extensions] },
      hooks,
      signal,
      options,
    );
  return {
    store: w.store,
    definitions: w.definitions,
    profile: w.profile,
    limits: resolveLimits({
      userSettings: user,
      projectSettings: settings,
      workflow: { doc: w.workflow, locator: w.workflow.provenance.locator },
    }),
    allowedModels: user.allowed_models,
    runAgent: wrapped,
    ...(w.modelRuntime ? { modelRuntime: w.modelRuntime } : {}),
    handlers: planHandlers(),
    actions: w.actions,
    checks: planChecks({ delivery_evidence: deliveryEvidence(w.git) }),
    projectSettings: settings,
    ...guard,
    logger: w.logger,
    now: w.now,
    newId: w.newId,
  };
}
