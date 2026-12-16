import { redact } from "../db/redact.js";

/**
 * The shape of every comment Argonyx posts on an issue: a first line that says the kind, the
 * explanation and the next step in plain words, then a Details section with codes, step paths and
 * identifiers. Text is built here by code from typed fields and constants; no model writes it.
 */

export type CommentKind = "punch_out" | "failure" | "note";

export const COMMENT_HEADERS: Readonly<Record<CommentKind, string>> = {
  punch_out: "Argonyx paused this issue and needs you to act.",
  failure: "Argonyx run failed.",
  note: "Information from Argonyx, nothing to do.",
};

export const DETAILS_HEADING = "Details";

/** The next step for every failure: a failed run is retried by re-adding the trigger label. */
export const RETRY_NEXT =
  "Fix the problem above if it is still there, then re-add the trigger label to this issue to start a new run.";

export interface FailureExplanation {
  sentence: string;
  next: string;
}

/** Used for any reason code that has no entry in `FAILURE_REASONS`. */
export const GENERIC_FAILURE: Readonly<FailureExplanation> = {
  sentence: "Argonyx stopped the run because an unexpected problem occurred.",
  next: RETRY_NEXT,
};

/**
 * Each known failure reason, keyed by the code before any `:`, with a plain sentence for the
 * reader. A new reason code without an entry gets `GENERIC_FAILURE`, and a test requires an entry
 * for every reason code the source produces.
 */
export const FAILURE_REASONS: Readonly<Record<string, FailureExplanation>> = {
  action_failed: {
    sentence: "A step in the workflow failed while it was running an action.",
    next: RETRY_NEXT,
  },
  active_run_exists: {
    sentence: "Another run is already working on this issue.",
    next: RETRY_NEXT,
  },
  agent_requested_replan: {
    sentence:
      "The planning agent asked for the plan to be revised, and the revision did not finish.",
    next: RETRY_NEXT,
  },
  alias_taken: {
    sentence: "The project alias is already used by another project.",
    next: RETRY_NEXT,
  },
  attempts_exhausted: {
    sentence: "A step failed on every attempt it was allowed, so the run stopped.",
    next: RETRY_NEXT,
  },
  bad_dependency: {
    sentence: "The issue's Dependencies line is not valid, so Argonyx could not start it.",
    next: RETRY_NEXT,
  },
  bad_reference: {
    sentence: "A dependency on this issue refers to an issue that Argonyx cannot read.",
    next: RETRY_NEXT,
  },
  branch_exists: {
    sentence: "The branch for this run already exists, so Argonyx could not create it.",
    next: RETRY_NEXT,
  },
  cancelled: {
    sentence: "The run was stopped before this step finished.",
    next: RETRY_NEXT,
  },
  branch_exists_diverged: {
    sentence:
      "The branch for this run already exists on the remote with different commits, so Argonyx did not overwrite it.",
    next: RETRY_NEXT,
  },
  commit_failed: {
    sentence: "Argonyx could not commit the agent's changes.",
    next: RETRY_NEXT,
  },
  crash_loop: {
    sentence: "This issue's runs were interrupted too many times in a row.",
    next: RETRY_NEXT,
  },
  definitions_invalid: {
    sentence: "The workflow or agent definitions are not valid, so the run could not start.",
    next: RETRY_NEXT,
  },
  diagnostic_failed: {
    sentence: "The diagnostic step of the plan failed.",
    next: RETRY_NEXT,
  },
  diagnostic_modified_worktree: {
    sentence: "The diagnostic step changed the worktree, which it must not do.",
    next: RETRY_NEXT,
  },
  discard_failed: {
    sentence: "Argonyx could not discard the earlier plan's work.",
    next: RETRY_NEXT,
  },
  empty_text: {
    sentence: "A comment step had no text to post.",
    next: RETRY_NEXT,
  },
  engine_error: {
    sentence: "Argonyx hit an unexpected internal error.",
    next: RETRY_NEXT,
  },
  failure_loop: {
    sentence:
      "This issue's earlier runs failed, and Argonyx could not confirm the failed marker on the issue.",
    next: RETRY_NEXT,
  },
  follow_up_limit_exceeded: {
    sentence: "The plan proposed more follow-up issues than the limit allows.",
    next: RETRY_NEXT,
  },
  gates_verify: {
    sentence: "The project's gates were not run for the final check.",
    next: RETRY_NEXT,
  },
  git_failed: {
    sentence: "A git command needed to set up the worktree failed.",
    next: RETRY_NEXT,
  },
  guard_failed: {
    sentence: "A check on a step's result did not pass.",
    next: RETRY_NEXT,
  },
  invalid_condition: {
    sentence: "A step's condition could not be evaluated.",
    next: RETRY_NEXT,
  },
  invalid_follow_up: {
    sentence: "A proposed follow-up issue was not valid.",
    next: RETRY_NEXT,
  },
  invalid_marker: {
    sentence: "A status label Argonyx was asked to set on the issue is not valid.",
    next: RETRY_NEXT,
  },
  invalid_message: {
    sentence: "The commit message the agent wrote is not valid.",
    next: RETRY_NEXT,
  },
  invalid_standardized_body: {
    sentence: "The rewritten issue body did not follow the standard structure.",
    next: RETRY_NEXT,
  },
  issue_body_already_updated: {
    sentence: "The issue body had already been rewritten by an earlier attempt.",
    next: RETRY_NEXT,
  },
  issue_body_changed: {
    sentence: "The issue body changed while the run was working, so Argonyx did not overwrite it.",
    next: RETRY_NEXT,
  },
  issue_missing: {
    sentence: "Argonyx could not find the issue.",
    next: RETRY_NEXT,
  },
  loop_exhausted: {
    sentence: "A step retried as many times as its limit allows.",
    next: RETRY_NEXT,
  },
  missing_workflow: {
    sentence: "The workflow for this issue does not exist.",
    next: RETRY_NEXT,
  },
  multiple_lines: {
    sentence: "The issue's Dependencies line appears more than once.",
    next: RETRY_NEXT,
  },
  no_attempt: {
    sentence: "A plan task made no attempt.",
    next: RETRY_NEXT,
  },
  no_capacity: {
    sentence: "Argonyx has no free run slot for this project.",
    next: RETRY_NEXT,
  },
  no_failure_info: {
    sentence: "Argonyx could not find the details of the failure to report.",
    next: RETRY_NEXT,
  },
  no_gates_configured: {
    sentence: "The project has no final gates configured, so the work could not be checked.",
    next: RETRY_NEXT,
  },
  no_head: {
    sentence: "Argonyx could not find the commit to push.",
    next: RETRY_NEXT,
  },
  no_message: {
    sentence: "The agent did not give a commit message.",
    next: RETRY_NEXT,
  },
  no_plan: {
    sentence: "The plan for this run was not found.",
    next: RETRY_NEXT,
  },
  no_plan_step: {
    sentence: "The workflow has no plan step to read.",
    next: RETRY_NEXT,
  },
  no_questions: {
    sentence: "The step had no questions to post.",
    next: RETRY_NEXT,
  },
  no_result: {
    sentence: "The agent returned no result.",
    next: RETRY_NEXT,
  },
  no_snapshot_before: {
    sentence: "Argonyx has no record of the worktree from before the step.",
    next: RETRY_NEXT,
  },
  no_standardized_body: {
    sentence: "No rewritten issue body was produced to write to the issue.",
    next: RETRY_NEXT,
  },
  not_paused: {
    sentence: "The run is not paused, so the answer could not be applied.",
    next: RETRY_NEXT,
  },
  path_exists: {
    sentence: "The worktree path for this run already exists.",
    next: RETRY_NEXT,
  },
  plan_rounds_exhausted: {
    sentence: "The planning agent used all its rounds without an accepted plan.",
    next: RETRY_NEXT,
  },
  process_lost: {
    sentence: "The Argonyx process stopped while the run was active.",
    next: RETRY_NEXT,
  },
  project_exists: {
    sentence: "A project with this identity is already registered.",
    next: RETRY_NEXT,
  },
  provider_unavailable: {
    sentence: "Argonyx could not reach the issue tracker or the code host.",
    next: RETRY_NEXT,
  },
  push_failed: {
    sentence: "Argonyx could not push the branch to the remote.",
    next: RETRY_NEXT,
  },
  replan: {
    sentence: "The plan needs to be revised.",
    next: RETRY_NEXT,
  },
  rejected: {
    sentence: "A person declined the work at a pause, so the run ended.",
    next: RETRY_NEXT,
  },
  replans_exhausted: {
    sentence: "The plan was revised as many times as allowed and still did not succeed.",
    next: RETRY_NEXT,
  },
  restore_failed: {
    sentence: "Argonyx could not restore the worktree to its state before the step.",
    next: RETRY_NEXT,
  },
  resume_position_invalid: {
    sentence: "Argonyx could not resume the run at the step where it had paused.",
    next: RETRY_NEXT,
  },
  review_modified_worktree: {
    sentence: "The review step changed the worktree, which it must not do.",
    next: RETRY_NEXT,
  },
  review_replan: {
    sentence: "The review asked for the plan to be revised.",
    next: RETRY_NEXT,
  },
  reviewer_requested_replan: {
    sentence: "The reviewer asked for the plan to be revised.",
    next: RETRY_NEXT,
  },
  scope_baseline_failed: {
    sentence: "Argonyx could not record the worktree's starting state for a step.",
    next: RETRY_NEXT,
  },
  setup_failed: {
    sentence: "A setup command for the run failed before any agent ran.",
    next: RETRY_NEXT,
  },
  shutdown: {
    sentence: "Argonyx was shut down while the run was active.",
    next: RETRY_NEXT,
  },
  spec_cleanup_failed: {
    sentence: "Argonyx could not clean up the spec file of an accepted plan.",
    next: RETRY_NEXT,
  },
  step_cap_exceeded: {
    sentence: "The run took more steps than its limit allows.",
    next: RETRY_NEXT,
  },
  uncommitted_changes: {
    sentence: "The worktree has changes that were not committed, so they could not be pushed.",
    next: RETRY_NEXT,
  },
  undeclared_punch_out: {
    sentence: "A step tried to pause for input that it does not declare.",
    next: RETRY_NEXT,
  },
  unknown_action: {
    sentence: "The workflow names an action that Argonyx does not have.",
    next: RETRY_NEXT,
  },
  unknown_agent: {
    sentence: "The workflow or a plan names an agent that does not exist.",
    next: RETRY_NEXT,
  },
  unknown_check: {
    sentence: "The workflow names a check that does not exist.",
    next: RETRY_NEXT,
  },
  unknown_guard: {
    sentence: "The workflow names a guard that does not exist.",
    next: RETRY_NEXT,
  },
  unknown_run: {
    sentence: "Argonyx could not find the run.",
    next: RETRY_NEXT,
  },
  unknown_skill: {
    sentence: "An agent names a skill that does not exist.",
    next: RETRY_NEXT,
  },
  unresolved_input: {
    sentence: "A step needs an input that an earlier step did not produce.",
    next: RETRY_NEXT,
  },
  unresolved_placeholder: {
    sentence: "The issue still has a placeholder that was not filled in.",
    next: RETRY_NEXT,
  },
  unsupported_kind: {
    sentence: "A comment step names a comment kind that Argonyx does not support.",
    next: RETRY_NEXT,
  },
  unsupported_outcome: {
    sentence: "A plan task returned an outcome that Argonyx does not handle.",
    next: RETRY_NEXT,
  },
  unsupported_pause_in_plan: {
    sentence: "A plan step tried to pause, which a plan cannot do.",
    next: RETRY_NEXT,
  },
  unsupported_step_kind: {
    sentence: "The workflow has a step kind that Argonyx does not support.",
    next: RETRY_NEXT,
  },
  worktree_failed: {
    sentence: "Argonyx could not create the worktree for this run.",
    next: RETRY_NEXT,
  },
  worktree_missing: {
    sentence: "The worktree for this paused run is missing.",
    next: RETRY_NEXT,
  },
};

/** The plain explanation for a reason. `known` is false when the code has no table entry. */
export function explainFailure(reason: string): FailureExplanation & { known: boolean } {
  const code = reason.split(":")[0]?.trim() ?? "";
  if (Object.hasOwn(FAILURE_REASONS, code)) {
    const entry = FAILURE_REASONS[code];
    if (entry) return { known: true, ...entry };
  }
  return { known: false, ...GENERIC_FAILURE };
}

export interface ComposeInput {
  kind: CommentKind;
  explanation: string;
  next: string;
  details?: readonly string[];
}

/**
 * The comment body without its trailer: header, explanation, next step, then the Details section
 * when there are details. Redacted, because it is posted to a tracker.
 */
export function composeComment(input: ComposeInput): string {
  const lines = [COMMENT_HEADERS[input.kind], "", input.explanation, "", input.next];
  if (input.details !== undefined && input.details.length > 0) {
    lines.push("", DETAILS_HEADING, ...input.details);
  }
  return redact(lines.join("\n"));
}

export interface FailureInput {
  runId: string;
  reason: string;
  origin?: string;
  detail?: string;
  notices?: readonly string[];
}

/** A failure comment: the plain sentence and the retry step first, codes and identifiers after. */
export function failureComment(input: FailureInput): string {
  const explained = explainFailure(input.reason);
  const details = [
    `Run: ${input.runId}`,
    `Reason: ${input.reason}`,
    ...(input.origin !== undefined ? [`Origin step: ${input.origin}`] : []),
    ...(input.detail !== undefined ? [`Error: ${input.detail}`] : []),
    ...(input.notices ?? []),
  ];
  return composeComment({
    kind: "failure",
    explanation: explained.sentence,
    next: explained.next,
    details,
  });
}
