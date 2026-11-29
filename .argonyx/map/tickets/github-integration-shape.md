# GitHub integration shape

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: Pi SDK capability check, Project model

## Question

How does Argonyx monitor GitHub and turn issues into PRs? Cover: polling versus webhooks for MVP, `gh` CLI versus Octokit, the label-driven issue state machine, planner behavior (refine an issue, create new issues), worktree isolation per issue, branch and PR creation, retries and idempotency across restarts, concurrency limits, and credential handling (references only). Kairon is a reference for ideas only; findings from the Kairon concepts ticket may inform this.

## Resolution

Closed. Decided live with the owner. The GitHub integration is the first implementation of a provider abstraction, not a GitHub-specific layer.

1. **Two interfaces.** `IssueSource` (list admitted work, fresh-read one issue, set and clear markers, post comment, create issue, preflight, marker-change events with optional `actor` and timestamp) and `CodeHost` (open PR, find existing PR for a branch, read default branch). Git operations (worktree, commit, push) stay plain `git` in the engine. The engine speaks only in abstract markers: `trigger`, `running`, `needs-human`, `failed`, `done`. Providers map them to their own mechanism. Provider-specific settings live in a typed provider block in project settings, which core code never reads.
2. **Implementations.** MVP: GitHub through `gh` only (the `gh` versus Octokit question is closed; Octokit would not test the abstraction). Second planned implementation: a local file-based provider (`IssueSource` and a local `CodeHost`), a real provider and not a test double. Jira is a later stress test of the contract and out of scope for this map. The interface is provisional until a second implementation passes shared contract tests, which the interface spec must define and name.
3. **File provider.** Issues are Markdown files with front matter in a provider-owned directory outside every repo and worktree (default `<user data dir>/argonyx/issues/<project_id>/`, path overridable in the provider block). The engine reaches them only through the interface. Agents get worktree-scoped file tools and never see the path. Markers and comments are written straight to the files. The local `CodeHost` leaves the branch in the checkout and writes a summary under `.argonyx/reviews/<issue>.md`. Caveat recorded: scoped tools are not a sandbox, and an agent with a general shell tool could read the path. The same applies to the SQLite DB. Real isolation is a Stage 4 guardrail.
4. **Credentials.** The default configuration needs none. Unauthenticated providers are preferred. Authenticated providers are allowed as extensions and never required. This amends Project model decision 4 (see below).
5. **GitHub label mapping.** One trigger label (name configurable per project, default `argonyx`), plus engine-set `argonyx:running`, `argonyx:needs-human`, `argonyx:failed`, `argonyx:done`. Labels are a projection. Run state, attempts, and terminal-pending live in SQLite. The engine re-reads the issue fresh before every spawn and skips on read failure.
6. **Polling.** Polling only, no webhooks (they need a public endpoint, a secret, and a daemon). One loop in the single process visits each available project. For GitHub, one `gh api graphql` call per project returns trigger-labelled issues and `needs-human` issues. Interval comes from project settings read from the default branch (default 60 seconds, with a floor). Rate limits or `gh` failures back off per project and mark it `unavailable` (Project model decision 16). `argonyx poll --now` is available.
7. **Planner writes.** The planner never writes to the tracker. Refinement is an engine-posted comment (plan summary, assumptions, open questions); blocking questions end in a `needs-human` punch-out. The issue body is never edited. The plan may carry `follow_ups`, validated by a built-in guard and created by a `create_issues` engine action without the trigger marker, with a per-run limit. All tracker writes are auditable engine actions. Auto-admission of follow-ups is a possible per-project opt-in later.
8. **Resume and reject.** At a punch-out the engine comments, sets `needs-human`, and the run is `paused`. Approve: the human removes `needs-human`; the next poll re-reads the issue and resumes after the punch-out, with comments since the pause passed as untrusted input. Reject: the human removes the trigger; the run ends `failed` with reason `rejected`. The actor and timestamp of each action are recorded. Known weak points for the Stage 4 bypass test: a forged or accidental marker removal by someone with write access, and a remove-and-re-add race between polls. An allowed-approvers list is a later addition.
9. **Terms.** Recovery (the process dies mid-run): same run, same worktree, budgets persisted, the interrupted attempt is free, `max_resumes` (default 3). Resume (human approves a punch-out): same run. New run (human re-adds the trigger after failure or rejection): a new run linked by `previous_run_id`, fresh budgets, new worktree (`-r2`), planning from scratch with the prior failure comment, later human comments, and prior artifacts readable by reference. Re-adding a trigger that is already present while a run is paused changes nothing. Approving a punch-out caused by an exhausted step grants that step one fresh attempt budget, recorded with actor and timestamp; `max_step_executions` still bounds the total, and exceeding it fails the run.
10. **Lifecycle.** One active run per issue, enforced by a partial unique index on runs in `running`, `paused`, or `interrupted`; a second admission is skipped. Branch `argonyx/<issue-key>-<slug>` from a fresh `origin/<default>` with no tracking. Worktree `<repo>/.argonyx/worktrees/<issue-key>-r<n>`, kept after failure until pruned. Step starts, results, attempts, loop iterations, and replans persist to SQLite. On startup, `running` runs become `interrupted`; if the worktree exists and the branch tip matches the last recorded SHA the run resumes at the start of the interrupted step, otherwise it goes to a `needs-human` punch-out and is never rebuilt silently.
11. **Idempotent external writes.** Each tracker or code-host write is an engine action with an intent row (`pending` then `done`) keyed by run and action. Recovery checks the provider (marker set, comment with run key present, `findPR` for the branch) before redoing a pending intent. Delivery: push, `findPR`, open the PR only if none exists, against the default branch, body from stored artifacts, then set `done` and clear `running`. Closing keywords are `CodeHost` details.
12. **Routing and admission.** Project settings hold an ordered `routes` list (match on markers or provider-neutral attributes, naming a workflow) plus a required default. First match wins and the matched rule is recorded on the run. A route naming a missing workflow fails the issue at admission with a comment and never falls back. Routing is fixed at admission. Admission is oldest-trigger-first within a project and round-robin across projects, subject to both caps; an issue blocked by a cap is picked up on a later poll and nothing is queued in the DB.
13. **Concurrency and worktrees.** Unchanged from Project model decisions 6 and 12.

**MVP.** Both interfaces with the `gh` implementation, the file provider and local code host (needed for the contract tests and offline use), the label mapping, polling, routing, the run lifecycle, recovery, and intent rows. **Later.** Jira, Octokit, webhooks, allowed-approvers list, follow-up auto-admission, fairness and priority scheduling.

## Impact on other tickets

- **Project model (amendment):** a project's GitHub `owner/repo` becomes an issue-source block and a code-host block, each with a provider kind and typed settings. Decision 4 reads: Argonyx core stores no credentials; the `gh` provider delegates auth to `gh`; unauthenticated providers are preferred; a provider needing a secret stores a reference only and reopens this decision when it is built. Decision 7's default-branch read applies to settings and gates, not to issue content.
- **Observability and audit schema:** add `previous_run_id`, run states (`paused`, `interrupted`), matched route, intent rows, resume and reject events with actor, budget grants, `max_resumes`, and the issue body hash.
- **Workflow and agent definition format:** the plan schema gains an optional `follow_ups` list and a built-in guard for it; `actions` gains `create_issues`; punch-outs use the marker mechanism above.
- **Issue mirroring and Projects layout:** GitHub there is the public problem-space record, not the project's issue source. Decide whether it should use `IssueSource` or stay `gh`-specific.
- **MVP skeleton spec:** the interface spec names the `gh` and file implementations and the shared contract tests; each implementation gets its own spec (AGENTS.md rule).

## Amendment (from the Argonyx subagent capability ticket)

Crash recovery is simplified, because every write happens in a disposable worktree. This replaces the recovery parts of resolution items 9 and 10.

- **Terms.** There are two kinds of continuation, not three. Resume (a human approves a punch-out) continues the same run in the same worktree, as before. A crash is not resumed: the run ends and a new run starts.
- **Startup rule.** On startup, any run left `running` is closed with the terminal outcome `interrupted`, and its worktree and unpushed branch are removed. If its PR intent is already `done`, the run is closed as `success` instead.
- **Re-admission.** If the trigger marker is still on the issue, the next poll admits it as a new run linked by `previous_run_id`, planning from scratch in a fresh worktree with fresh budgets.
- **Crash-loop cap.** Consecutive `interrupted` runs per issue are capped by `max_consecutive_interruptions` in user settings (default 3). Beyond that, the engine sets `needs-human` with a comment. A human who removes `needs-human` and re-triggers starts a new run with a fresh count.
- **Removed.** Resuming an interrupted step, the branch-tip check, `resume_refused`, and `max_resumes`.
- **Kept.** Intent rows for external writes. The worktree is disposable, but a comment or PR already posted is not, so a new run must not duplicate it.
- **Tradeoff accepted.** A crash late in a long run repeats the spend. Per-run cost is recorded, and mid-run recovery can be revisited if crashes are common.

## Amendment (from the Issue mirroring and Projects layout ticket)

- **Admission honors `Dependencies:`.** The engine parses the strict `Dependencies:` line from the fresh read (grammar in the issue mirroring resolution). An issue with an open same-project dependency is skipped silently with a `blocked` event, and a bad reference fails the issue at admission with a comment. This adds a step to the admission order in item 12.
- **Polling settings.** Item 6's seconds-based interval and floor are replaced by `poll_interval_minutes` (integer, at least 1, default 1) and `poll_max_backoff_minutes` (integer, default 30). Waiting issues back off on a per-issue schedule that doubles up to the maximum and is stored in the DB. Project-level backoff uses the same doubling and maximum.
- **Interface.** `IssueSource` gains `getIssueState(ref)`, usable for batched reads of dependency states.
- **Grouping.** `epic:<name>` labels are provider-neutral attributes that routing rules may match on later. They are not engine markers.

**Correction (from spec review).** The default `poll_max_backoff_minutes` is 15, not 30, decided by the owner during spec review. Wherever this ticket says 30 for the maximum backoff or the worst-case wait, read 15.

## Amendment (from spec review)

Item 7's rule that the issue body is never edited has one exception, decided by the owner: when a human-written issue is not in the standard structure, a non-interactive intake step rewrites it into the standard structure and the engine replaces the issue body, as Kairon did. If details are missing, the run punches out with exactly what is missing and nothing is edited. The original text is always preserved in a comment before the body is replaced, the new body must pass the issue standard, and the change is recorded on the run with before and after hashes. Planners and builders still never edit the issue body, and the body hash recorded at admission remains that of the original text. `IssueSource` gains `updateBody`.

**Correction (from spec review).** `argonyx poll --now` is not in the MVP (owner decision). Wherever this ticket resets a backoff on `poll --now`, the reset happens only when the issue changes, and the longest extra wait is `poll_max_backoff_minutes` (default 15).
