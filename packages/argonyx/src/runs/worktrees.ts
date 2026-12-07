import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ExecFn } from "../providers/registry.js";

/** `<repo>/.argonyx/worktrees`, where every run's worktree lives. */
export function worktreesDir(repoPath: string): string {
  return join(repoPath, ".argonyx", "worktrees");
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
  exec: ExecFn;
}

async function git(exec: ExecFn, repoPath: string, args: string[]) {
  return exec("git", args, { cwd: repoPath });
}

async function refExists(exec: ExecFn, repoPath: string, ref: string): Promise<boolean> {
  const r = await git(exec, repoPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return r.code === 0;
}

async function hasOrigin(exec: ExecFn, repoPath: string): Promise<boolean> {
  return (await git(exec, repoPath, ["remote", "get-url", "origin"])).code === 0;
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
  const { repoPath, exec, defaultBranch } = input;
  const warnings: string[] = [];
  const remote = `origin/${defaultBranch}`;
  let baseRef = defaultBranch;
  if (await hasOrigin(exec, repoPath)) {
    // An explicit refspec updates the tracking ref whatever `remote.origin.fetch` is set to.
    const fetched = await git(exec, repoPath, [
      "fetch",
      "origin",
      `+refs/heads/${defaultBranch}:refs/remotes/origin/${defaultBranch}`,
    ]);
    if (fetched.code === 0) baseRef = remote;
    else {
      warnings.push(
        `git fetch origin ${defaultBranch} failed (${fetched.stderr.trim().split("\n")[0] ?? ""}); using the local ${defaultBranch}`,
      );
    }
  }
  if (!(await refExists(exec, repoPath, baseRef))) {
    // Local branch missing after a failed fetch: a stale remote ref is better than nothing.
    baseRef = baseRef === remote ? defaultBranch : remote;
  }
  const sha = await git(exec, repoPath, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${baseRef}^{commit}`,
  ]);
  if (sha.code !== 0) {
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
    baseSha: sha.stdout.trim(),
    warnings,
  };
}

async function ensureExcluded(exec: ExecFn, repoPath: string): Promise<void> {
  const r = await git(exec, repoPath, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.code !== 0) throw new Error(`git rev-parse failed in ${repoPath}: ${r.stderr.trim()}`);
  const raw = r.stdout.trim();
  const file = isAbsolute(raw) ? raw : resolve(repoPath, raw);
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (current.split(/\r?\n/).some((line) => line.trim() === EXCLUDE_LINE)) return;
  await mkdir(dirname(file), { recursive: true });
  const lead = current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(file, `${lead}${EXCLUDE_LINE}\n`);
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
  options: { exec: ExecFn; reclaim?: boolean },
): Promise<CreateWorktreeResult> {
  const { exec } = options;
  const branchExists = await refExists(exec, plan.repoPath, `refs/heads/${plan.branch}`);
  const pathExists = existsSync(plan.path);
  if ((pathExists || branchExists) && options.reclaim === true) {
    await removeWorktree({
      repoPath: plan.repoPath,
      path: plan.path,
      branch: plan.branch,
      exec,
      unpushed: true,
    });
  } else if (pathExists) {
    return { ok: false, reason: "path_exists", detail: plan.path };
  } else if (branchExists) {
    return { ok: false, reason: "branch_exists", detail: plan.branch };
  }
  await ensureExcluded(exec, plan.repoPath);
  await mkdir(dirname(plan.path), { recursive: true });
  const added = await git(exec, plan.repoPath, [
    "worktree",
    "add",
    "--no-track",
    "-b",
    plan.branch,
    plan.path,
    plan.baseSha,
  ]);
  if (added.code !== 0) {
    return { ok: false, reason: "git_failed", detail: added.stderr.trim() };
  }
  return { ok: true };
}

export interface RemoveWorktreeInput {
  repoPath: string;
  path: string;
  branch: string;
  exec: ExecFn;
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
  exec: ExecFn,
  repoPath: string,
  branch: string,
  warnings: string[],
): Promise<boolean> {
  if (!(await hasOrigin(exec, repoPath))) return false;
  const r = await git(exec, repoPath, ["ls-remote", "--exit-code", "--heads", "origin", branch]);
  if (r.code === 0) return true;
  // Exit 2 means the remote answered and has no such branch; anything else is "could not ask".
  if (r.code === 2) return false;
  warnings.push(`could not check whether ${branch} is on the remote; keeping the branch`);
  return true;
}

/**
 * Removes the worktree, then deletes its branch only when the branch is not on the remote (or
 * the caller says it is unpushed). A worktree that cannot be removed is reported and left for
 * `argonyx prune`.
 */
export async function removeWorktree(input: RemoveWorktreeInput): Promise<RemoveWorktreeResult> {
  const { exec, repoPath, path, branch } = input;
  const warnings: string[] = [];
  const attempts = input.attempts ?? 3;
  let removed = !existsSync(path);
  for (let i = 0; i < attempts && !removed; i++) {
    const r = await git(exec, repoPath, ["worktree", "remove", "--force", path]);
    removed = r.code === 0 && !existsSync(path);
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
  await git(exec, repoPath, ["worktree", "prune"]);
  let branchDeleted = false;
  if (
    input.keepBranch !== true &&
    branch !== "" &&
    (await refExists(exec, repoPath, `refs/heads/${branch}`))
  ) {
    const pushed =
      input.unpushed === true ? false : await branchIsPushed(exec, repoPath, branch, warnings);
    if (!pushed) {
      const del = await git(exec, repoPath, ["branch", "-D", "--end-of-options", branch]);
      branchDeleted = del.code === 0;
      if (!branchDeleted) warnings.push(`could not delete branch ${branch}: ${del.stderr.trim()}`);
    }
  }
  return { removed, branchDeleted, warnings };
}
