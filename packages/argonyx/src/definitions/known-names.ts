/**
 * The MVP name sets (spec 04 section 5, "Known names"). Specs 10, 11, and 15 build the
 * registries after this spec; each adds a test that its registry resolves exactly the names
 * listed here for its kind.
 */

export const KNOWN_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "edit",
  "write",
  "bash",
]);

export const KNOWN_GUARDS: ReadonlySet<string> = new Set([
  "schema",
  "scope",
  "no_binaries",
  "pr_changes",
  "issue_body",
  "gates.after_each_task",
  "gates.final",
]);

/** `gates_run:<name>`, `gates_verify:<name>` and `pause_on_replan:<punch-out>` are also known guards. */
export const KNOWN_GUARD_PREFIXES: readonly string[] = [
  "gates_run:",
  "gates_verify:",
  "pause_on_replan:",
];

export const KNOWN_CHECKS: ReadonlySet<string> = new Set(["issue_standard"]);

/** The `status` values each check declares, so a later `if` can reference `steps.<id>.result.status`. */
export const CHECK_STATUS_VALUES: Readonly<Record<string, readonly string[]>> = {
  issue_standard: ["conforming", "nonconforming"],
};

export const KNOWN_ACTIONS: ReadonlySet<string> = new Set([
  "set_marker",
  "clear_marker",
  "post_comment",
  "commit_and_push",
  "open_pull_request",
  "create_issues",
  "update_issue",
]);

/**
 * The kinds a workflow may post. `original_issue` is written only by `update_issue` and `pause`
 * only by the run manager, so a workflow cannot post either. `plan_summary` was renamed to
 * `plan_questions` and is refused (see `RETIRED_COMMENT_KINDS` in definitions/validate.ts).
 */
export const WORKFLOW_COMMENT_KINDS = [
  "plan_questions",
  "follow_ups",
  "intake_questions",
  "failure",
  "text",
] as const;
