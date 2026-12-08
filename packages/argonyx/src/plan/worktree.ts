import type { WorktreeSnapshot } from "../gates/snapshot.js";
import { diffSnapshots } from "../gates/snapshot.js";
import type { Git } from "../git/types.js";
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
  /** Unstages one path (the undo of a rejected spec commit). */
  unstage(worktreePath: string, path: string): Promise<DiscardResult>;
  /** The sorted paths changed since `before` was taken. */
  changedSince(before: WorktreeSnapshot, worktreePath: string): Promise<string[]>;
}

/** The `Worktree` over a `Git`. `snapshot` is the engine's own snapshot function. */
export function gitWorktree(
  snapshot: (worktreePath: string) => Promise<WorktreeSnapshot>,
  git: Git,
): Worktree {
  return {
    diffSinceCheckpoint: (path) => diffSinceCheckpoint(git, path),
    changeSummary: (path) => changeSummary(git, path),
    discardUncommitted: (path) => discardUncommitted(git, path),
    fingerprint: (path) => worktreeFingerprint(git, path),
    unstage: async (path, file) => {
      const out = await git.unstage(path, file);
      return out.ok ? { ok: true } : { ok: false, error: out.error };
    },
    changedSince: async (before, worktreePath) =>
      diffSnapshots(before, await snapshot(worktreePath), worktreePath, git),
  };
}
