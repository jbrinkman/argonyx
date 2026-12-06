import { DEFAULT_GATE_TIMEOUT_SECONDS } from "../config/project-settings.js";
import { redact } from "../db/redact.js";
import { validateCommitMessage } from "./commit-message.js";
import { gateEnv } from "./env.js";
import { type ProcessResult, runProcess } from "./process.js";
import { OUTPUT_TAIL_CHARS } from "./runner.js";

export type CommitResult =
  | { ok: true; sha?: string; skipped?: boolean }
  | { ok: false; reason: "no_message" | "invalid_message" | "commit_failed"; feedback: string };

export interface CommitOptions {
  timeoutSeconds?: number;
  env?: Record<string, string | undefined>;
  killGraceMs?: number;
}

/** The arguments of the commit, exported so a test can assert what is and is not passed. */
export const COMMIT_ARGS: readonly string[] = [
  "-c",
  "user.name=Argonyx",
  "-c",
  "user.email=argonyx@users.noreply.local",
  "-c",
  "commit.gpgsign=false",
  "commit",
  "-F",
  "-",
];

const tail = (text: string) =>
  redact(text.length > OUTPUT_TAIL_CHARS ? text.slice(text.length - OUTPUT_TAIL_CHARS) : text);

/**
 * Commits the worktree as the agent's message says, running the project's git hooks (never
 * `--no-verify`). A hook that rejects the commit comes back as feedback and the changes stay staged.
 */
export async function commitAccepted(
  worktreePath: string,
  message: string | undefined,
  options: CommitOptions = {},
): Promise<CommitResult> {
  const env = gateEnv(options.env);
  const git = (
    args: readonly string[],
    input?: string,
    timeoutSeconds?: number,
  ): Promise<ProcessResult> =>
    runProcess({
      file: "git",
      args,
      cwd: worktreePath,
      env,
      timeoutMs: (timeoutSeconds ?? DEFAULT_GATE_TIMEOUT_SECONDS) * 1000,
      ...(input !== undefined ? { input } : {}),
      ...(options.killGraceMs !== undefined ? { killGraceMs: options.killGraceMs } : {}),
    });

  const status = await git(["status", "--porcelain"], undefined, 60);
  if (status.exitCode !== 0) {
    return { ok: false, reason: "commit_failed", feedback: tail(status.output) };
  }
  if (status.output.trim() === "") return { ok: true, skipped: true };

  if (message === undefined || message.trim() === "") {
    return { ok: false, reason: "no_message", feedback: "set commit_message in your result" };
  }
  const checked = validateCommitMessage(message);
  if (!checked.ok) {
    return { ok: false, reason: "invalid_message", feedback: checked.findings.join("; ") };
  }

  const add = await git(["add", "-A"]);
  if (add.exitCode !== 0) return { ok: false, reason: "commit_failed", feedback: tail(add.output) };
  const commit = await git(COMMIT_ARGS, message, options.timeoutSeconds);
  if (commit.exitCode !== 0 || commit.timedOut) {
    const note = commit.timedOut
      ? `the commit timed out after ${options.timeoutSeconds ?? DEFAULT_GATE_TIMEOUT_SECONDS} seconds\n`
      : "";
    return { ok: false, reason: "commit_failed", feedback: note + tail(commit.output) };
  }
  const sha = await git(["rev-parse", "HEAD"], undefined, 60);
  return { ok: true, ...(sha.exitCode === 0 ? { sha: sha.output.trim() } : {}) };
}
