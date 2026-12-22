import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { StructuredLogger } from "@argonyx/subagents";
import type { Store } from "../db/store.js";
import type { RunRow, RunState } from "../db/types.js";
import type { Git } from "../git/types.js";
import { errorText } from "./errors.js";
import { clearMarkerIntent } from "./projection.js";
import type { ProjectRuntime } from "./types.js";
import { removeWorktree, worktreeOfRow, worktreeRowPath, worktreesDir } from "./worktrees.js";

export interface SweepReport {
  /** Runs this sweep closed. */
  closed: Array<{ runId: string; outcome: "success" | "interrupted" }>;
  /** `active_runs` rows removed because their run is terminal. */
  staleActiveRuns: number;
  removedWorktrees: string[];
  /** Failed and cancelled worktrees, kept until `argonyx prune`. */
  keptWorktrees: string[];
  warnings: string[];
}

export interface SweepInput {
  store: Store;
  git: Git;
  logger: StructuredLogger;
  projects: ProjectRuntime[];
  /** Runs this process is driving; they are not lost. */
  owned: ReadonlySet<string>;
}

const TERMINAL: readonly RunState[] = ["success", "failed", "cancelled", "interrupted"];

function prIntentDone(store: Store, runId: string): boolean {
  const intents = store.exportRun(runId)?.intents ?? [];
  return intents.some((i) => i.action_key === "pr" && i.state === "done");
}

async function removeTree(
  input: SweepInput,
  project: ProjectRuntime,
  path: string,
  branch: string,
  keepBranch: boolean,
  report: SweepReport,
): Promise<void> {
  const out = await removeWorktree({
    repoPath: project.repoPath,
    path,
    branch,
    git: input.git,
    ...(keepBranch ? { keepBranch: true } : {}),
  });
  report.warnings.push(...out.warnings);
  if (out.removed) report.removedWorktrees.push(path);
}

/** Closes a run no process owns (spec 13 D6): `success` when its PR was delivered, else `interrupted`. */
async function closeLost(
  input: SweepInput,
  project: ProjectRuntime,
  run: RunRow,
  report: SweepReport,
): Promise<void> {
  const { store } = input;
  const delivered = prIntentDone(store, run.run_id);
  const outcome = delivered ? "success" : "interrupted";
  store.appendRunEvent({
    runId: run.run_id,
    kind: "finished",
    outcome,
    ...(delivered ? {} : { reason: "process_lost" }),
  });
  report.closed.push({ runId: run.run_id, outcome });
  const phase = (store.exportRun(run.run_id)?.events ?? []).filter(
    (e) => e.kind === "paused" || e.kind === "resumed",
  ).length;
  try {
    await clearMarkerIntent({
      store,
      runId: run.run_id,
      source: project.issueSource,
      issueKey: run.issue_ref,
      marker: "running",
      epoch: phase,
    });
  } catch (error) {
    // The tracker is a projection; an unreachable provider is retried by a later run's start.
    report.warnings.push(`could not clear running on issue ${run.issue_ref}: ${errorText(error)}`);
  }
  if (run.worktree_path) {
    const path = worktreeOfRow(project.repoPath, run.worktree_path);
    await removeTree(input, project, path, run.branch ?? "", delivered, report);
  }
}

/**
 * The startup sweep (spec 13 D6): close runs a crash left `running`, drop stale `active_runs`
 * rows, remove worktrees nobody owns (except failed and cancelled ones, which wait for
 * `argonyx prune`), and let git forget removed worktrees.
 */
export async function sweepRuns(input: SweepInput): Promise<SweepReport> {
  const { store } = input;
  const report: SweepReport = {
    closed: [],
    staleActiveRuns: 0,
    removedWorktrees: [],
    keptWorktrees: [],
    warnings: [],
  };
  // One synchronous snapshot of every project's lost runs, taken together with `owned`: a run
  // admitted while the closes below are awaited is not in it, so it is never closed as lost.
  const lost = input.projects.flatMap((project) =>
    store
      .listRunsByState("running", project.record.project_id)
      .filter((run) => !input.owned.has(run.run_id))
      .map((run) => ({ project, run })),
  );
  for (const { project, run } of lost) {
    await closeLost(input, project, run, report);
  }
  report.staleActiveRuns = store.releaseStaleActiveRuns();

  for (const project of input.projects) {
    const projectId = project.record.project_id;
    const dir = worktreesDir(project.repoPath);
    const names = existsSync(dir) ? await readdir(dir) : [];
    for (const name of names.sort()) {
      const path = join(dir, name);
      const run = store.findRunByWorktreePath(projectId, worktreeRowPath(project.repoPath, path));
      const state = run ? store.getRunState(run.run_id) : undefined;
      if (run && (state === "running" || state === "paused")) continue;
      if (state === "failed" || state === "cancelled") {
        report.keptWorktrees.push(path);
        continue;
      }
      await removeTree(input, project, path, run?.branch ?? "", state === "success", report);
    }
    await input.git.worktreePrune(project.repoPath);
  }
  for (const warning of report.warnings) input.logger.warn({}, warning);
  return report;
}

// ---- prune -----------------------------------------------------------------------------------

export interface PruneInput {
  store: Store;
  git: Git;
  projects: Array<{ projectId: string; repoPath: string }>;
  dryRun: boolean;
  includeFailed: boolean;
  now: () => Date;
  /** Age after which a failed or cancelled worktree is pruned without `includeFailed`. Default 7. */
  keepDays?: number;
}

export interface PruneAction {
  runId: string;
  path: string;
  action: "removed" | "would_remove" | "kept";
}

const DAY_MS = 24 * 3600 * 1000;

/**
 * Removes worktrees of terminal runs. Failed and cancelled ones go only with `includeFailed` or
 * once older than seven days; every other terminal run's worktree goes at once.
 */
export async function pruneRuns(input: PruneInput): Promise<PruneAction[]> {
  const { store } = input;
  const keepMs = (input.keepDays ?? 7) * DAY_MS;
  const actions: PruneAction[] = [];
  for (const project of input.projects) {
    const runs = TERMINAL.flatMap((state) => store.listRunsByState(state, project.projectId));
    runs.sort((a, b) => a.at.localeCompare(b.at));
    for (const run of runs) {
      if (!run.worktree_path) continue;
      const path = worktreeOfRow(project.repoPath, run.worktree_path);
      if (!existsSync(path)) continue;
      const state = store.getRunState(run.run_id);
      let remove = true;
      if (state === "failed" || state === "cancelled") {
        const finishedAt = store
          .exportRun(run.run_id)
          ?.events.find((e) => e.kind === "finished")?.at;
        const age = finishedAt ? input.now().getTime() - Date.parse(finishedAt) : 0;
        remove = input.includeFailed || age > keepMs;
      }
      if (!remove) {
        actions.push({ runId: run.run_id, path, action: "kept" });
        continue;
      }
      if (input.dryRun) {
        actions.push({ runId: run.run_id, path, action: "would_remove" });
        continue;
      }
      const out = await removeWorktree({
        repoPath: project.repoPath,
        path,
        branch: run.branch ?? "",
        git: input.git,
        ...(state === "success" ? { keepBranch: true } : {}),
      });
      actions.push({ runId: run.run_id, path, action: out.removed ? "removed" : "kept" });
    }
  }
  return actions;
}
