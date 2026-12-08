import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "../db/redact.js";
import type { EngineDeps } from "../engine/types.js";
import { type Git, GitError } from "../git/types.js";

export type CheckpointResult =
  | { k: "committed"; sha: string | undefined }
  /** The worktree had no changes, or the engine has no commit hook (tests that omit it). */
  | { k: "skipped" }
  | { k: "failed"; feedback: string };

/**
 * Commits an accepted task as the last part of acceptance, through `deps.commitAccepted` (spec 10):
 * the project's hooks run, the agent's message is used, and `--no-verify` is never passed. Changes
 * stay in the worktree when the commit is rejected, so the agent can fix them.
 */
export async function checkpoint(
  deps: EngineDeps,
  worktreePath: string,
  message: string | undefined,
): Promise<CheckpointResult> {
  if (!deps.commitAccepted) return { k: "skipped" };
  const out = await deps.commitAccepted(worktreePath, message);
  if (!out.ok) return { k: "failed", feedback: out.feedback };
  if (out.skipped) return { k: "skipped" };
  return { k: "committed", sha: out.sha };
}

const DIFF_CAP_CHARS = 200_000;

/**
 * The worktree's changes against the last checkpoint (HEAD), new files included, as a unified
 * diff. New files are marked intent-to-add first, which only touches the index; the commit's own
 * `git add -A` and a discard both ignore it.
 */
export async function diffSinceCheckpoint(git: Git, worktreePath: string): Promise<string> {
  const read = await readChanges(git, worktreePath, "patch");
  const text = redact(
    read.ok ? read.output : `(the diff could not be read: ${read.output.trim()})`,
  );
  return text.length > DIFF_CAP_CHARS
    ? `${text.slice(0, DIFF_CAP_CHARS)}\n... (diff truncated)`
    : text;
}

/** A short summary of the uncommitted changes, for replan evidence. */
export async function changeSummary(git: Git, worktreePath: string): Promise<string> {
  const stat = await readChanges(git, worktreePath, "stat");
  return redact(stat.ok ? stat.output.trim() || "(no changes)" : stat.output.trim());
}

/**
 * Marks new files intent-to-add, then reads the diff against HEAD. A git that cannot run (a
 * timeout, an output over the buffer, a missing binary) is evidence like a refused read: the agents
 * that read this still run, so it never throws.
 */
async function readChanges(
  git: Git,
  worktreePath: string,
  form: "patch" | "stat",
): Promise<{ ok: boolean; output: string }> {
  try {
    // A refused or failed mark only leaves new files out of the diff; the read still goes on.
    await git.intentToAdd(worktreePath).catch((error: unknown) => {
      if (!(error instanceof GitError)) throw error;
    });
    return await git.diffHead(worktreePath, form);
  } catch (error) {
    if (error instanceof GitError) return { ok: false, output: error.message };
    throw error;
  }
}

export type DiscardResult = { ok: true } | { ok: false; error: string };

/**
 * Throws away uncommitted changes: a hard reset to the last checkpoint, then a clean of untracked
 * files. Ignored files are kept. This is the only place the engine deletes uncommitted work, and it
 * runs only at a replan.
 */
export async function discardUncommitted(git: Git, worktreePath: string): Promise<DiscardResult> {
  const reset = await git.resetHard(worktreePath);
  if (!reset.ok) return { ok: false, error: `git reset failed: ${reset.error}` };
  const clean = await git.clean(worktreePath);
  if (!clean.ok) return { ok: false, error: `git clean failed: ${clean.error}` };
  return { ok: true };
}

export type Fingerprint = { ok: true; tree: string } | { ok: false; error: string };

/**
 * An exact identity of the worktree's content: the tree git builds from HEAD plus every change and
 * new file, built in a temporary index so the real index is untouched. Unlike
 * `diffSinceCheckpoint` it is neither redacted nor capped, so it is what an integrity check
 * compares. A worktree git cannot read is an error, never "unchanged".
 */
export async function worktreeFingerprint(git: Git, worktreePath: string): Promise<Fingerprint> {
  const dir = await mkdtemp(join(tmpdir(), "argonyx-index-"));
  try {
    const indexFile = join(dir, "index");
    const read = await git.readTree(worktreePath, "HEAD", indexFile);
    if (!read.ok) return { ok: false, error: `git read-tree failed: ${read.error}` };
    const added = await git.addAll(worktreePath, indexFile);
    if (!added.ok) return { ok: false, error: `git add failed: ${added.error}` };
    const tree = await git.writeTree(worktreePath, indexFile);
    if (!tree.ok || !/^[0-9a-f]{40,64}$/.test(tree.tree)) {
      return { ok: false, error: `git write-tree failed: ${tree.ok ? tree.tree : tree.error}` };
    }
    return { ok: true, tree: tree.tree };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** True when the worktree is provably the same before and after; unreadable counts as changed. */
export const sameFingerprint = (a: Fingerprint, b: Fingerprint): boolean =>
  a.ok && b.ok && a.tree === b.tree;
