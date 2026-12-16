# Runs

The `RunManager` (`packages/argonyx/src/runs/`) is everything between "this issue is admitted" and "this run is finished". The watcher decides what to admit; the manager claims the issue, builds the worktree, runs the engine, and projects state onto the tracker.

## Naming

| Thing | Name |
|---|---|
| Branch, first run of an issue | `argonyx/<alias>-<n>-<slug>` |
| Branch, later runs | `argonyx/<alias>-<n>-<slug>-r<seq>` |
| Worktree | `<repo>/.argonyx/worktrees/<alias>-<n>-r<seq>` |
| Spec file | `issue-<alias>-<n>-<slug>.md` |

The slug is the issue title in lowercase ASCII kebab-case, at most 40 characters, `issue` when empty. The branch is created from a fresh `origin/<default>` with no tracking (a failed fetch is a warning and the local branch is used). `.argonyx/worktrees/` is added once to `.git/info/exclude`. Argonyx never touches your working copy.

## Starting a run

1. Take a concurrency slot (see Caps). No slot returns `no_capacity` and creates nothing.
2. Create the run row with its provenance: workflow, route rule, body hash, profile snapshot hash, settings hash (the user and project settings text as the watcher loaded it, stored as a payload), base commit SHA, branch, and worktree path. The row claims the issue's single active-run slot; a second start returns `active_run_exists`.
3. Create the worktree, set `running`, and clear stale `failed`, `done`, and `needs-human` markers.
4. Check definitions: the project's overrides, the user library and the built-ins were loaded from the config folder when the watcher started, and every run of that watcher uses the same set. Any validation error against the active profile finishes the run `failed` (`definitions_invalid`) with every error in one comment. The content hash of every definition the run uses is recorded.
5. Run the project's `setup` commands once, in order, from the project settings loaded at start. A failure finishes the run `failed` (`setup_failed`) with the failing command and the redacted output tail; the worktree is kept. Setup does not run again on resume.
6. Run the engine.

## Markers

The labels are a projection of SQLite state, not the source of truth.

| State | Markers |
|---|---|
| Running | `running` |
| Paused at a punch-out | `needs-human` plus one comment; `running` cleared |
| Success | `running` cleared; the workflow's actions set `done` |
| Failed | `running` and `needs-human` cleared; `failed` set (by the workflow's `on_failure` actions or, if they did not, by the manager) with a comment |
| Cancelled | `running` and `needs-human` cleared; the trigger is left alone |

When a run fails with `provider_unavailable` and an earlier run in its `previous_run_id` chain failed with `provider_unavailable`, leaving its `failed` marker unconfirmed, and that earlier run attempted its failure comment, the new run does not post a failure comment. One outage therefore yields one failure comment. The run still records its own state.

Every external write goes through an intent row (`withIntent`) keyed by run and action key, so a crash never duplicates a marker or comment. Each comment ends with `argonyx-run: <runId>/<actionKey>`, which is how recovery finds it. A marker the manager toggles more than once in a run (`running` and `needs-human` across a pause and resume) carries an epoch suffix, the number of pauses and resumes so far, so an earlier `done` intent does not hide a later write.

## Comments

Every comment Argonyx posts on an issue has the same shape, and its first line says which of three kinds it is. Every comment's first line starts with `[AI] `, so a reader can see that the logged-in user did not write it. The prefix is always on and is not configurable.

1. The first line: `[AI] ` followed by the kind header.
2. A plain explanation of why the comment was posted.
3. The next step: what the reader must do, or that nothing is needed.
4. A `Details` section with codes, step paths and identifiers (when there are any).
5. The trailer line, last. A comment a run posts ends with `argonyx-run: <runId>/<actionKey>`. An admission notice, posted before any run exists, ends with `argonyx-admission: <reason>:<key>` (see [the watcher](watcher.md)). Recovery and the watcher find their own comments by these lines, so their format does not change.

Text is built by code from typed fields and constants. No model writes it, and every section passes through the redaction filter.

| Kind (first line) | Meaning | What the reader does |
|---|---|---|
| `[AI] ` **Argonyx paused this issue and needs you to act.** (punch-out) | The run paused at a punch-out and set `needs-human`. The explanation says what it needs. | Do what the next step says, then remove `needs-human` to resume. |
| `[AI] ` **Argonyx run failed.** (failure) | The run ended `failed`. Argonyx stopped it and will not continue it. | Fix the problem the explanation names if it is still there, then re-add the trigger label to start a new run. |
| `[AI] ` **Information from Argonyx, nothing to do.** (note) | Argonyx is reporting something the reader could not see otherwise. | Nothing, unless the text itself asks for something. |

The kinds, by comment:

- **Punch-out.** The blocked-plan questions (`plan_questions`, from the `ask-questions` step of `issue-to-pr`): the architect's summary and numbered questions, then how to resume (answer in a comment on the issue, then remove `needs-human`). The intake questions (`intake_questions`) have the same shape. The pause comment itself: the punch-out's plain message as the next step, with `Punch-out: <name>` and `Step: <id>` under Details. The admission notices for a crash loop or a repeated failure also pause the issue.
- **Failure.** The failure comment from `post_comment: { kind: failure }` and the manager's own failure comments: the worktree, marker, setup, definition and engine failures, and the workflow's `failure` comment. The explanation comes from a table of known reason codes (`FAILURE_REASONS` in `comment-shape.ts`). A reason code with no entry gets a generic explanation and the same retry step, so no failure comment is left without one. Details hold the run id, the reason code, the origin step, any error text, and any limit notice. Failure comments never say how to resume a punch-out; they say to re-add the trigger label. The bad-dependency and missing-workflow admission notices are failure notices too.
- **Note.** The original-issue comment (the issue did not follow the standard structure, Argonyx rewrote it, the body now holds the rewrite, and the quoted text below is the original), the follow-up issues created from the plan (`follow_ups`), and a workflow `text` comment. An accepted plan posts no comment; the pull request body is its record.

A `plan_summary` comment no longer exists. It was renamed to `plan_questions`, and a workflow that still names the old kind is refused. See [actions](actions.md).

## Caps

A global cap and a per-project cap (user settings `concurrency.global` and `concurrency.per_project`; a project may lower its cap but never raise it above the global one). A paused run holds no slot. A cap wait is logged and recorded as a limit event, never posted on the issue. The `no_capacity` result names the cap, its running count and value, and the setting.

## Resume versus new run

- **Resume**: a human approves a punch-out. The same run and worktree continue (with the definitions this watcher loaded at start). A rejection ends the run `failed` with reason `rejected`.
  - **Body**: the resumed run uses the issue body fetched at resume, so an edit made during the pause is used. It does not use the standardized body stored before the pause. That body is the one the run wrote to the issue unless someone has edited it since. Intake does not run again.
  - **Comments**: the resumed run uses the issue comments fetched at resume that the run started with (those from before the pause, filtered as at start), plus the human's approval comments: the comments the issue author posted after the pause, which are passed to the engine as answers.
- **New run**: the trigger is re-added after a failure or rejection, or the watcher re-admits an interrupted run. It plans from scratch in a fresh worktree (`-r<seq>`) with fresh budgets and carries `previous_run_id`.

## Cancel, shutdown, sweep, prune

- `cancel` aborts the run; it ends `cancelled`. A paused run is cancelled directly.
- `shutdown(graceMs)` aborts every active run, waits up to the grace period, then closes any still running as `interrupted` (reason `shutdown`) and removes its worktree and unpushed branch.
- The startup **sweep** closes any run left `running` with no owner: `success` when its `pr` intent is `done`, else `interrupted` (reason `process_lost`), removing its worktree and unpushed branch and clearing `running`. It also deletes stale `active_runs` rows and removes worktrees of unknown or successful runs. Failed and cancelled worktrees are kept for inspection.
- `argonyx prune [--project <id>] [--dry-run] [--include-failed]` removes finished runs' worktrees. Failed and cancelled ones go only with `--include-failed` or when older than 7 days.

A successful run's worktree is removed after delivery; its branch stays. A pushed branch is never deleted.

## Model runtime

One `ModelRuntime` per process comes from Pi's standard files only: `auth.json`, `models.json`, and `models-store.json` in Pi's agent directory (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). No Pi extension, skill, prompt, context, or settings file is read, and the network is not used. Argonyx never reads, logs, or stores a credential value. The user's `provider_extensions` are passed as explicit extensions to every agent session.
