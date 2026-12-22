import { posix } from "node:path";
import type { WorktreeSnapshot } from "../gates/snapshot.js";
import { diffSnapshots } from "../gates/snapshot.js";
import { type Git, GitError } from "../git/types.js";
import {
  changeSummary,
  type DiscardResult,
  diffSinceCheckpoint,
  discardUncommitted,
  type Fingerprint,
  worktreeFingerprint,
} from "./checkpoint.js";

/**
 * Everything the engine asks git about a run's worktree, behind one interface so the engine's
 * logic is testable without a repository. `gitWorktree` builds it on the `Git` interface, so a test
 * can use either a hand-written `Worktree` fake or `gitWorktree` over `FakeGit`.
 */
export interface Worktree {
  /** The worktree's changes against the last checkpoint, redacted and capped (agent input only). */
  diffSinceCheckpoint(worktreePath: string): Promise<string>;
  /** A short summary of the uncommitted changes. */
  changeSummary(worktreePath: string): Promise<string>;
  /** Throws away uncommitted changes. Ignored files are kept. */
  discardUncommitted(worktreePath: string): Promise<DiscardResult>;
  /** An exact identity of the worktree's content, for an integrity check. */
  fingerprint(worktreePath: string): Promise<Fingerprint>;
  /** Makes the worktree's content `tree` (a fingerprint) again. Ignored files are kept. */
  restore(worktreePath: string, tree: string): Promise<DiscardResult>;
  /** Keeps `tree` reachable under the run's restore ref, so git cannot prune it during a pause. */
  pin(worktreePath: string, runId: string, tree: string): Promise<DiscardResult>;
  /** Removes the run's restore ref. Removing a ref that is already gone is accepted. */
  unpin(worktreePath: string, runId: string): Promise<DiscardResult>;
  /** Unstages one path (the undo of a rejected spec commit). */
  unstage(worktreePath: string, path: string): Promise<DiscardResult>;
  /** The sorted paths changed since `before` was taken. */
  changedSince(before: WorktreeSnapshot, worktreePath: string): Promise<string[]>;
}

/**
 * Reads `tree` back over the tracked files, then removes untracked files. The order matters twice:
 * a `.gitignore` the failed attempt changed is restored first, so `clean` honours the original
 * ignore rules and keeps ignored files; and a refused read leaves every untracked file in place.
 * A file still untracked afterwards is a refusal too. Every refusal is a value, so a caller can
 * stop the run with a reason instead of catching an exception.
 */
async function restoreWorktree(
  git: Git,
  worktreePath: string,
  tree: string,
): Promise<DiscardResult> {
  const refusal = await ignoreRefusal(git, worktreePath, tree);
  if (refusal) return { ok: false, error: refusal };
  const read = await git.restoreTree(worktreePath, tree);
  if (!read.ok) return { ok: false, error: `git read-tree failed: ${read.error}` };
  const clean = await git.clean(worktreePath);
  if (!clean.ok) return { ok: false, error: `git clean failed: ${clean.error}` };
  // `clean` keeps files an ignore rule hides, and the failed attempt may have written that rule.
  // A file left behind would join the next attempt's baseline, so the restore fails instead.
  const left = await git.untrackedFiles(worktreePath);
  if (left.length > 0) {
    return { ok: false, error: `restore left untracked files: ${left.join(", ")}` };
  }
  return { ok: true };
}

/**
 * Refuses a restore when the attempt changed an ignore rule and also staged or changed other paths.
 * Reading the saved tree back would then remove the files the saved ignore rule hid (they are not
 * in the tree), so the run is failed and a new one started instead. A changed `.gitignore` alone is
 * safe: the read-back keeps every hidden file. Nothing is changed when this refuses.
 */
async function ignoreRefusal(
  git: Git,
  worktreePath: string,
  tree: string,
): Promise<string | undefined> {
  try {
    // `read-tree --reset` acts on the index, so a change staged and then undone on disk counts too.
    const tracked = [
      ...new Set([
        ...(await git.diffNames(worktreePath, tree)),
        ...(await git.diffIndexNames(worktreePath, tree)),
      ]),
    ];
    const untracked = await git.untrackedFiles(worktreePath);
    const ignoreChanged = [...tracked, ...untracked].some(
      (p) => posix.basename(p) === ".gitignore",
    );
    // Only the root `.gitignore` is the changed rule itself: a nested one may be a file it hid.
    const otherPaths = tracked.some((p) => p !== ".gitignore");
    if (ignoreChanged && otherPaths) {
      return "restore refused: the attempt changed ignore rules and staged other paths, so ignored files could be lost";
    }
    return undefined;
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    return `git diff failed: ${error.message}`;
  }
}

/** The ref that keeps a run's saved scope tree reachable (spec: restore pin). */
export const restoreRefName = (runId: string): string => `refs/argonyx/restore/${runId}`;

/** The `Worktree` over a `Git`. `snapshot` is the engine's own snapshot function. */
export function gitWorktree(
  snapshot: (worktreePath: string) => Promise<WorktreeSnapshot>,
  git: Git,
  tmpDir: string,
): Worktree {
  return {
    diffSinceCheckpoint: (path) => diffSinceCheckpoint(git, path),
    changeSummary: (path) => changeSummary(git, path),
    discardUncommitted: (path) => discardUncommitted(git, path),
    fingerprint: (path) => worktreeFingerprint(git, path, tmpDir),
    restore: (path, tree) => restoreWorktree(git, path, tree),
    pin: async (path, runId, tree) => {
      const out = await git.pinTree(path, restoreRefName(runId), tree);
      return out.ok ? { ok: true } : { ok: false, error: out.error };
    },
    unpin: async (path, runId) => {
      const out = await git.unpinRef(path, restoreRefName(runId));
      return out.ok ? { ok: true } : { ok: false, error: out.error };
    },
    unstage: async (path, file) => {
      const out = await git.unstage(path, file);
      return out.ok ? { ok: true } : { ok: false, error: out.error };
    },
    changedSince: async (before, worktreePath) =>
      diffSnapshots(before, await snapshot(worktreePath), worktreePath, git),
  };
}
