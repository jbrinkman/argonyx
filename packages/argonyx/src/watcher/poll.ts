import type { LoadedLibrary } from "../config/library.js";
import { type ProjectSettings, validateProjectSettings } from "../config/project-settings.js";
import {
  defaultBranchName,
  type ReadProjectSettingsResult,
} from "../config/project-settings-reader.js";
import type { ProjectRecord } from "../config/registry.js";
import type { UserSettings } from "../config/user-settings.js";
import { redact } from "../db/redact.js";
import { GitError } from "../git/types.js";
import { isProviderError, type ProviderError } from "../providers/errors.js";
import type { CodeHost, IssueSource } from "../providers/types.js";
import type { ProjectRuntime } from "../runs/types.js";
import { admitCandidates } from "./admission.js";
import { reconcileRuns } from "./reconcile.js";
import { addMinutes, earliestDeadline, effectivePolling, nextBackoff } from "./schedule.js";
import type { WatcherDeps } from "./types.js";

/** A registered project as this machine knows it. The caller resolves its providers. */
export interface WatchedProject {
  record: ProjectRecord;
  repoPath: string;
  userSettings: UserSettings;
  /** The project's settings, read once when the watcher started. Never re-read (vibe-arg-18 D3). */
  settings: ReadProjectSettingsResult;
  /** The user and project settings text each run records (vibe-arg-18 D10). */
  settingsRecord: string;
  /** The definitions, read once when the watcher started. */
  library: LoadedLibrary;
  /** Builds the providers from the project's settings; errors make the project unavailable. */
  providers(
    settings: ProjectSettings,
  ): { ok: true; issueSource: IssueSource; codeHost: CodeHost } | { ok: false; errors: string[] };
}

export type PollResult = "polled" | "unavailable" | "backoff";

export type Prepared =
  | { ok: true; runtime: ProjectRuntime; interval: number; maxBackoff: number }
  | { ok: false; reason: string; interval: number; maxBackoff: number };

/**
 * Checks the repository, fetches the default branch, checks the project settings loaded at start,
 * builds the providers, and preflights them. The result is the runtime the manager and the admission
 * code use, or the reason the project is unavailable.
 */
export async function prepareProject(
  deps: WatcherDeps,
  project: WatchedProject,
): Promise<Prepared> {
  const { logger, git } = deps;
  const projectId = project.record.project_id;
  const base = effectivePolling(project.userSettings, undefined);
  const fail = (reason: string, polling = base): Prepared => ({ ok: false, reason, ...polling });

  // A directory that is gone raises a GitError (git cannot start there): it is the same expected
  // problem as a directory that is not a repository, not an unexpected failure.
  const isRepository = await git.isRepository(project.repoPath).catch((error: unknown) => {
    if (!(error instanceof GitError)) throw error;
    return false;
  });
  if (!isRepository) {
    return fail(`${project.repoPath} is missing or is not a git repository`);
  }
  const branch = await defaultBranchName(git, project.repoPath);
  if ((await git.remoteUrl(project.repoPath, "origin")) !== undefined) {
    const fetched = await git
      .fetch(project.repoPath, "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`)
      .catch((error: unknown) => {
        if (!(error instanceof GitError)) throw error;
        return { ok: false as const, error: error.message };
      });
    if (!fetched.ok) {
      logger.warn(
        { project_id: projectId },
        `git fetch origin ${branch} failed: ${redact(fetched.error).split("\n")[0]}`,
      );
    }
  }
  const read = project.settings;
  if (!read.ok) return fail(`project settings: ${read.errors.join("; ")}`);
  const settings = read.settings;
  // Delivery bases its work on the default branch; settings and gates are not read from it.
  const hasDefault =
    (await git.resolveCommit(project.repoPath, `origin/${branch}`)) !== undefined ||
    (await git.resolveCommit(project.repoPath, branch)) !== undefined;
  if (!hasDefault) return fail(`default branch "${branch}" was not found in ${project.repoPath}`);
  // The file alone cannot know the user's ceilings and polling limits; check them together.
  const problems = validateProjectSettings(settings, project.userSettings);
  if (problems.length > 0) return fail(`project settings: ${problems.join("; ")}`);
  const polling = effectivePolling(project.userSettings, settings);

  const providers = project.providers(settings);
  if (!providers.ok) return fail(providers.errors.join("; "), polling);
  for (const [role, provider] of [
    ["issue source", providers.issueSource],
    ["code host", providers.codeHost],
  ] as const) {
    let ok: { ok: boolean; reason?: string };
    try {
      ok = await provider.preflight();
    } catch (error) {
      ok = { ok: false, reason: error instanceof Error ? error.message : "preflight failed" };
    }
    if (!ok.ok)
      return fail(`${role} (${provider.kind}): ${ok.reason ?? "preflight failed"}`, polling);
  }
  return {
    ok: true,
    ...polling,
    runtime: {
      record: project.record,
      repoPath: project.repoPath,
      defaultBranch: branch,
      issueSource: providers.issueSource,
      codeHost: providers.codeHost,
      userSettings: project.userSettings,
      projectSettings: { settings },
      settingsRecord: project.settingsRecord,
      library: project.library,
    },
  };
}

/**
 * One poll of one project (spec 14, "Project poll"). Unexpected exceptions propagate; every
 * expected provider or repository problem is recorded and ends the poll with a backoff.
 */
export async function pollProject(deps: WatcherDeps, project: WatchedProject): Promise<PollResult> {
  const { store, logger } = deps;
  const projectId = project.record.project_id;
  const prepared = await prepareProject(deps, project);
  const { interval, maxBackoff } = prepared;

  const schedule = (minutes: number, floorMs = 0): void => {
    const now = deps.now();
    const at = Math.max(addMinutes(now, minutes).getTime(), now.getTime() + floorMs);
    store.setPollSchedule({
      project_id: projectId,
      next_poll_at: new Date(at).toISOString(),
      backoff_minutes: minutes,
    });
  };
  const failBackoff = (): number =>
    nextBackoff(store.getPollSchedule(projectId)?.backoff_minutes, interval, maxBackoff);
  const markUnavailable = (reason: string): PollResult => {
    if (store.projectStatus(projectId) !== "unavailable") {
      store.recordProjectEvent(projectId, "unavailable", { reason });
      logger.warn(
        { project_id: projectId },
        `project ${project.record.alias} is unavailable: ${reason}`,
      );
    }
    schedule(failBackoff());
    return "unavailable";
  };

  if (!prepared.ok) return markUnavailable(prepared.reason);
  const { runtime } = prepared;
  deps.polling.set(projectId, { interval, maxBackoff });
  // A project that could not be prepared at startup was not swept; close its lost runs before
  // anything is admitted, or their active claims would block new runs.
  if (!deps.swept.has(projectId)) {
    await deps.manager.sweep([runtime]);
    deps.swept.add(projectId);
  }

  deps.capacity.beginPoll(projectId);
  try {
    const candidates = await runtime.issueSource.listAdmittable();
    await reconcileRuns(deps, runtime);
    await admitCandidates(deps, runtime, candidates);
  } catch (error) {
    if (!isProviderError(error)) throw error;
    return handleProviderError(deps, project, error, schedule, failBackoff, markUnavailable);
  }
  deps.capacity.endPoll(projectId);

  if (store.projectStatus(projectId) === "unavailable") {
    store.recordProjectEvent(projectId, "available", {});
    logger.info({ project_id: projectId }, `project ${project.record.alias} is available again`);
  }
  schedule(interval);
  // A waiting issue's own deadline can fall between two polls; poll no later than the earliest one
  // so a released dependency is seen within the documented maximum delay.
  const deadline = earliestDeadline(store.waitingIssues(projectId));
  const current = store.getPollSchedule(projectId);
  if (deadline !== undefined && current !== undefined && deadline < current.next_poll_at) {
    store.setPollSchedule({ ...current, next_poll_at: deadline });
  }
  return "polled";
}

function handleProviderError(
  deps: WatcherDeps,
  project: WatchedProject,
  error: ProviderError,
  schedule: (minutes: number, floorMs?: number) => void,
  failBackoff: () => number,
  markUnavailable: (reason: string) => PollResult,
): PollResult {
  const projectId = project.record.project_id;
  if (error.kind === "rate_limited" || error.kind === "transient") {
    deps.store.recordProviderEvent({
      projectId,
      kind: "poll_error",
      detail: { kind: error.kind, message: error.message },
    });
    deps.logger.warn(
      { project_id: projectId },
      `poll of ${project.record.alias} failed (${error.kind}): ${error.message}`,
    );
    schedule(failBackoff(), error.retryAfterMs ?? 0);
    return "backoff";
  }
  if (error.kind === "unauthorized" || error.kind === "unavailable") {
    return markUnavailable(`${error.kind}: ${error.message}`);
  }
  throw error;
}
