import type { Git } from "../git/types.js";
import type { CodeHost, IssueSource } from "../providers/types.js";

/**
 * What the actions of one run act on. The registry is built per run, from the run's project, so
 * nothing here is global: another project's run gets its own tracker, code host and branch.
 */
export interface ActionEnv {
  source: IssueSource;
  codeHost: CodeHost;
  git: Git;
  /** The issue's key at the tracker (`"26"`), not the `<alias>-<n>` display key. */
  issueKey: string;
  /** The run branch checked out in the run's worktree. */
  branch: string;
  /** The git remote the branch is pushed to. Default `origin`. */
  remote?: string;
}

export interface Detailed {
  reason: string;
  [key: string]: unknown;
}

/** An action failure: an expected outcome returned as a value, never thrown. */
export const failure = (reason: string, extra: Record<string, unknown> = {}) =>
  ({ ok: false, detail: { reason, ...extra } }) as const;

/** Thrown inside an intent's `perform` so the intent is recorded `failed`; the action turns it into a failure value. */
export class ActionFailure extends Error {
  readonly reason: string;
  readonly extra: Record<string, unknown>;
  constructor(reason: string, extra: Record<string, unknown> = {}) {
    super(reason);
    this.name = "ActionFailure";
    this.reason = reason;
    this.extra = extra;
  }
}
