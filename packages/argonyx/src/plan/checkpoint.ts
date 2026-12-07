import { DEFAULT_GATE_TIMEOUT_SECONDS } from "../config/project-settings.js";
import { redact } from "../db/redact.js";
import type { EngineDeps } from "../engine/types.js";
import { gateEnv } from "../gates/env.js";
import { runProcess } from "../gates/process.js";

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

async function git(
  worktreePath: string,
  args: readonly string[],
): Promise<{ ok: boolean; output: string }> {
  const out = await runProcess({
    file: "git",
    args,
    cwd: worktreePath,
    env: gateEnv(),
    timeoutMs: DEFAULT_GATE_TIMEOUT_SECONDS * 1000,
  });
  return {
    ok: out.exitCode === 0 && !out.timedOut && out.spawnError === undefined,
    output: out.spawnError ?? out.output,
  };
}

/**
 * The worktree's changes against the last checkpoint (HEAD), new files included, as a unified
 * diff. New files are marked intent-to-add first, which only touches the index; the commit's own
 * `git add -A` and a discard both ignore it.
 */
export async function diffSinceCheckpoint(worktreePath: string): Promise<string> {
  await git(worktreePath, ["add", "-N", "--", "."]);
  const diff = await git(worktreePath, ["diff", "HEAD", "--no-ext-diff", "--no-color"]);
  const text = redact(
    diff.ok ? diff.output : `(the diff could not be read: ${diff.output.trim()})`,
  );
  return text.length > DIFF_CAP_CHARS
    ? `${text.slice(0, DIFF_CAP_CHARS)}\n... (diff truncated)`
    : text;
}

/** A short summary of the uncommitted changes, for replan evidence. */
export async function changeSummary(worktreePath: string): Promise<string> {
  await git(worktreePath, ["add", "-N", "--", "."]);
  const stat = await git(worktreePath, ["diff", "HEAD", "--stat", "--no-color"]);
  return redact(stat.ok ? stat.output.trim() || "(no changes)" : stat.output.trim());
}

export type DiscardResult = { ok: true } | { ok: false; error: string };

/**
 * Throws away uncommitted changes: `git reset --hard` to the last checkpoint, then `git clean -fd`.
 * Ignored files are kept. This is the only place the engine deletes uncommitted work, and it runs
 * only at a replan.
 */
export async function discardUncommitted(worktreePath: string): Promise<DiscardResult> {
  const reset = await git(worktreePath, ["reset", "--hard", "-q", "HEAD"]);
  if (!reset.ok) return { ok: false, error: `git reset failed: ${reset.output.trim()}` };
  const clean = await git(worktreePath, ["clean", "-fdq"]);
  if (!clean.ok) return { ok: false, error: `git clean failed: ${clean.output.trim()}` };
  return { ok: true };
}
