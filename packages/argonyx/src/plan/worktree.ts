import type { WorktreeSnapshot } from "../gates/snapshot.js";
import { diffSnapshots } from "../gates/snapshot.js";
import type { ExecFn } from "../providers/registry.js";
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
 * logic is testable without a repository. `gitWorktree` is the real implementation; tests give the
 * engine an in-memory fake and only the tests of `checkpoint.ts` run real git.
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
  /** The sorted paths changed since `before` was taken. */
  changedSince(before: WorktreeSnapshot, worktreePath: string): Promise<string[]>;
}

/** The git-backed `Worktree`. `snapshot` is the engine's own snapshot function. */
export function gitWorktree(
  snapshot: (worktreePath: string) => Promise<WorktreeSnapshot>,
  exec: ExecFn,
): Worktree {
  return {
    diffSinceCheckpoint,
    changeSummary,
    discardUncommitted,
    fingerprint: worktreeFingerprint,
    changedSince: async (before, worktreePath) =>
      diffSnapshots(before, await snapshot(worktreePath), worktreePath, exec),
  };
}
