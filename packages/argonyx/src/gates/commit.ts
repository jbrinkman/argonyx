import { DEFAULT_GATE_TIMEOUT_SECONDS } from "../config/project-settings.js";
import type { Git } from "../git/types.js";
import { validateCommitMessage } from "./commit-message.js";
import { redactedTail } from "./tail.js";

export type CommitResult =
  | { ok: true; sha?: string; skipped?: boolean }
  | { ok: false; reason: "no_message" | "invalid_message" | "commit_failed"; feedback: string };

export interface CommitOptions {
  timeoutSeconds?: number;
  env?: Record<string, string | undefined>;
  killGraceMs?: number;
}

/**
 * Commits the worktree as the agent's message says, running the project's git hooks (never
 * `--no-verify`). A hook that rejects the commit comes back as feedback and the changes stay staged.
 */
export async function commitAccepted(
  git: Git,
  worktreePath: string,
  message: string | undefined,
  options: CommitOptions = {},
): Promise<CommitResult> {
  let changed: string[];
  try {
    changed = await git.statusPaths(worktreePath);
  } catch (error) {
    return { ok: false, reason: "commit_failed", feedback: redactedTail(errorMessage(error)) };
  }
  if (changed.length === 0) return { ok: true, skipped: true };

  if (message === undefined || message.trim() === "") {
    return { ok: false, reason: "no_message", feedback: "set commit_message in your result" };
  }
  const checked = validateCommitMessage(message);
  if (!checked.ok) {
    return { ok: false, reason: "invalid_message", feedback: checked.findings.join("; ") };
  }

  const add = await git.addAll(worktreePath);
  if (!add.ok) return { ok: false, reason: "commit_failed", feedback: redactedTail(add.error) };
  const timeoutSeconds = options.timeoutSeconds ?? DEFAULT_GATE_TIMEOUT_SECONDS;
  const commit = await git.commit(worktreePath, {
    message,
    timeoutMs: timeoutSeconds * 1000,
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.killGraceMs !== undefined ? { killGraceMs: options.killGraceMs } : {}),
  });
  if (!commit.ok) {
    const note = commit.timedOut ? `the commit timed out after ${timeoutSeconds} seconds\n` : "";
    return { ok: false, reason: "commit_failed", feedback: note + redactedTail(commit.output) };
  }
  const sha = await git.resolveCommit(worktreePath, "HEAD");
  return { ok: true, ...(sha !== undefined ? { sha } : {}) };
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
