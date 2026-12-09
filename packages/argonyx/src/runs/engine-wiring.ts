import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionRef, ModelRuntime, runAgent, StructuredLogger } from "@argonyx/subagents";
import { configRepoIsDirty, libraryCommitSha } from "../config/library.js";
import { resolveLimits } from "../config/limits.js";
import type { ResolvedProfile } from "../config/profiles.js";
import type { Store } from "../db/store.js";
import {
  type DefinitionSet,
  type DefinitionSource,
  EXPECTED_LIBRARY_SCHEMA_VERSION,
  FsSource,
  GitRefSource,
  type Issue,
  KNOWN_ACTIONS,
  KNOWN_CHECKS,
  KNOWN_GUARDS,
  KNOWN_TOOLS,
  loadDefinitions,
  validateDefinitions,
  type WorkflowDef,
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
 * Loads the project layer from the run's own worktree (frozen at creation, so auditable), the
 * user library at `librarySha` (the commit recorded on the run, read through git; no user layer
 * when there is none), and the built-in library in place, then validates them together against
 * the real name sets and the active profile.
 */
export async function loadRunDefinitions(input: {
  project: ProjectRuntime;
  worktreePath: string;
  librarySha: string | undefined;
  git: Git;
  builtIn: DefinitionSource;
  profile: ResolvedProfile;
}): Promise<LoadedDefinitions> {
  const { project, worktreePath } = input;
  const projectDir = join(worktreePath, ".argonyx");
  const libraryMissing = input.librarySha !== undefined && !existsSync(project.configRepoPath);
  const user =
    input.librarySha !== undefined && !libraryMissing
      ? new GitRefSource({
          git: input.git,
          repoPath: project.configRepoPath,
          ref: input.librarySha,
        })
      : undefined;
  const { set, report } = await loadDefinitions({
    ...(existsSync(projectDir) ? { project: new FsSource(projectDir) } : {}),
    ...(user ? { user } : {}),
    builtIn: input.builtIn,
    expectedLibrarySchemaVersion: EXPECTED_LIBRARY_SCHEMA_VERSION,
  });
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
  const errors = result.errors.map(format);
  if (libraryMissing) {
    // The run recorded a user layer. Running without it would silently swap in lower-layer
    // definitions that the audit trail does not show, so the load fails instead.
    errors.unshift(
      `the user library recorded at commit ${input.librarySha} cannot be loaded: ${project.configRepoPath} does not exist`,
    );
  }
  return { set, errors, warnings: result.warnings.map(format) };
}

/** The user library's commit and whether its config repo has uncommitted changes. */
export async function configRepoState(
  project: ProjectRuntime,
  git: Git,
): Promise<{ sha?: string; dirty: boolean }> {
  if (!existsSync(project.configRepoPath)) return { dirty: false };
  const sha = await libraryCommitSha(project.configRepoPath, git);
  let dirty = false;
  try {
    dirty = await configRepoIsDirty(project.configRepoPath, git);
  } catch {
    // Not a git repository: nothing to warn about.
  }
  return { ...(sha !== undefined ? { sha } : {}), dirty };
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
    checks: planChecks(),
    projectSettings: settings,
    ...guard,
    logger: w.logger,
    now: w.now,
    newId: w.newId,
  };
}
