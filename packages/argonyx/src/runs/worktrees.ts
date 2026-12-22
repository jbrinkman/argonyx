import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { ensureExcluded } from "../git/exclude.js";
import { type Git, GitError } from "../git/types.js";

/** `<repo>/.argonyx/worktrees`, where every run's worktree lives. */
export function worktreesDir(repoPath: string): string {
  return join(repoPath, ".argonyx", "worktrees");
}

/**
 * The worktree path a run row stores: relative to the repository, so no row holds the host path.
 * The repository path is supplied again when the row is read (`worktreeOfRow`).
 */
export function worktreeRowPath(repoPath: string, worktreePath: string): string {
  return relative(repoPath, worktreePath);
}

/**
 * The absolute worktree of a run row. An empty value stays empty (no worktree). A row written
 * before rows stored relative paths already holds an absolute one, which is returned as it is.
 */
export function worktreeOfRow(repoPath: string, stored: string): string {
  if (stored === "") return "";
  return isAbsolute(stored) ? stored : join(repoPath, stored);
}

const EXCLUDE_LINE = ".argonyx/worktrees/";

export interface WorktreePlan {
  repoPath: string;
  branch: string;
  path: string;
  baseRef: string;
  baseSha: string;
  /** Problems that did not stop the plan, such as a failed fetch. */
  warnings: string[];
}

export interface PlanWorktreeInput {
  repoPath: string;
  alias: string;
  issueKey: string;
  slug: string;
  seq: number;
  defaultBranch: string;
  git: Git;
}

/** A name safe as one path segment and inside a branch name. */
function safeKey(issueKey: string): string {
  const cleaned = issueKey.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return cleaned === "" ? "issue" : cleaned;
}

/**
 * The side-effect-free half of worktree creation: fetch the default branch (a failure is a
 * warning and the local branch is used), pick the base ref, and compute the names and base SHA.
 */
export async function planWorktree(input: PlanWorktreeInput): Promise<WorktreePlan> {
  const { repoPath, git, defaultBranch } = input;
  const warnings: string[] = [];
  const remote = `origin/${defaultBranch}`;
  let baseRef = defaultBranch;
  if ((await git.remoteUrl(repoPath, "origin")) !== undefined) {
    // An explicit refspec updates the tracking ref whatever `remote.origin.fetch` is set to.
    // A fetch that cannot run (a timeout, a missing binary) is a failed fetch like a refused one.
    const fetched = await git
      .fetch(
        repoPath,
        "origin",
        `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
      )
      .catch((error: unknown) => {
        if (!(error instanceof GitError)) throw error;
        return { ok: false as const, error: error.message };
      });
    if (fetched.ok) baseRef = remote;
    else {
      warnings.push(
        `git fetch origin ${defaultBranch} failed (${fetched.error.split("\n")[0] ?? ""}); using the local ${defaultBranch}`,
      );
    }
  }
  if ((await git.resolveCommit(repoPath, baseRef)) === undefined) {
    // Local branch missing after a failed fetch: a stale remote ref is better than nothing.
    baseRef = baseRef === remote ? defaultBranch : remote;
  }
  const baseSha = await git.resolveCommit(repoPath, baseRef);
  if (baseSha === undefined) {
    throw new Error(`cannot resolve the default branch ${defaultBranch} in ${repoPath}`);
  }
  const key = safeKey(input.issueKey);
  const stem = `${input.alias}-${key}`;
  const suffix = input.seq > 1 ? `-r${input.seq}` : "";
  return {
    repoPath,
    branch: `argonyx/${stem}-${input.slug}${suffix}`,
    path: join(worktreesDir(repoPath), `${stem}-r${input.seq}`),
    baseRef,
    baseSha,
    warnings,
  };
}

export type CreateWorktreeResult =
  | { ok: true }
  | { ok: false; reason: "path_exists" | "branch_exists" | "git_failed"; detail: string };

/**
 * `git worktree add --no-track -b <branch> <path> <baseSha>`: the commit the plan recorded, so a base ref that moves in between
 * cannot change what the run starts from. Refuses when the path or branch
 * already exists, unless `reclaim` says it belongs to a finished run (then it is removed first).
 */
export async function createWorktree(
  plan: WorktreePlan,
  options: { git: Git; reclaim?: boolean },
): Promise<CreateWorktreeResult> {
  const { git } = options;
  const branchExists =
    (await git.resolveCommit(plan.repoPath, `refs/heads/${plan.branch}`)) !== undefined;
  const pathExists = existsSync(plan.path);
  if ((pathExists || branchExists) && options.reclaim === true) {
    await removeWorktree({
      repoPath: plan.repoPath,
      path: plan.path,
      branch: plan.branch,
      git,
      unpushed: true,
    });
  } else if (pathExists) {
    return { ok: false, reason: "path_exists", detail: plan.path };
  } else if (branchExists) {
    return { ok: false, reason: "branch_exists", detail: plan.branch };
  }
  await ensureExcluded(git, plan.repoPath, EXCLUDE_LINE);
  await mkdir(dirname(plan.path), { recursive: true });
  const added = await git.worktreeAdd(plan.repoPath, {
    branch: plan.branch,
    path: plan.path,
    startPoint: plan.baseSha,
  });
  if (!added.ok) return { ok: false, reason: "git_failed", detail: added.error };
  return { ok: true };
}

export interface RemoveWorktreeInput {
  repoPath: string;
  path: string;
  branch: string;
  git: Git;
  /** The caller knows the branch was never pushed, so it is deleted without asking the remote. */
  unpushed?: boolean;
  /** Remove the worktree only; the branch stays (a delivered run's branch is its pull request). */
  keepBranch?: boolean;
  /** Attempts before giving up (Windows can hold files briefly). Default 3. */
  attempts?: number;
  retryDelayMs?: number;
}

export interface RemoveWorktreeResult {
  /** True when the worktree directory is gone. */
  removed: boolean;
  branchDeleted: boolean;
  warnings: string[];
}

async function branchIsPushed(
  git: Git,
  repoPath: string,
  branch: string,
  warnings: string[],
): Promise<boolean> {
  if ((await git.remoteUrl(repoPath, "origin")) === undefined) return false;
  const r = await git.lsRemoteHead(repoPath, "origin", branch);
  if (r.exitCode === 0) return true;
  // Exit 2 means the remote answered and has no such branch; anything else is "could not ask".
  if (r.exitCode === 2) return false;
  warnings.push(`could not check whether ${branch} is on the remote; keeping the branch`);
  return true;
}

/**
 * Removes the worktree, then deletes its branch only when the branch is not on the remote (or
 * the caller says it is unpushed). A worktree that cannot be removed is reported and left for
 * `argonyx prune`.
 */
export async function removeWorktree(input: RemoveWorktreeInput): Promise<RemoveWorktreeResult> {
  const { git, repoPath, path, branch } = input;
  const warnings: string[] = [];
  const attempts = input.attempts ?? 3;
  let removed = !existsSync(path);
  for (let i = 0; i < attempts && !removed; i++) {
    const r = await git.worktreeRemove(repoPath, path);
    removed = r.ok && !existsSync(path);
    if (!removed && existsSync(path)) {
      // git forgot the worktree (or never knew it) but the directory is still there.
      try {
        await rm(path, { recursive: true, force: true });
        removed = !existsSync(path);
      } catch (error) {
        warnings.push(`could not remove ${path}: ${(error as Error).message}`);
      }
    }
    if (!removed && i + 1 < attempts) {
      await new Promise((r2) => setTimeout(r2, input.retryDelayMs ?? 200));
    }
  }
  if (!removed) {
    warnings.push(`worktree ${path} could not be removed; argonyx prune will retry`);
    return { removed, branchDeleted: false, warnings };
  }
  await git.worktreePrune(repoPath);
  let branchDeleted = false;
  if (
    input.keepBranch !== true &&
    branch !== "" &&
    (await git.resolveCommit(repoPath, `refs/heads/${branch}`)) !== undefined
  ) {
    const pushed =
      input.unpushed === true ? false : await branchIsPushed(git, repoPath, branch, warnings);
    if (!pushed) {
      const del = await git.branchDelete(repoPath, branch);
      branchDeleted = del.ok;
      if (!del.ok) warnings.push(`could not delete branch ${branch}: ${del.error}`);
    }
  }
  return { removed, branchDeleted, warnings };
}
