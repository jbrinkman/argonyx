# Delivery actions

Actions are the engine steps that touch the outside world: markers, comments, the branch push, the pull request, and follow-up issues. A workflow calls them from an `actions` step (or from `on_failure`), for example:

```yaml
- id: deliver
  actions:
    - commit_and_push: {}
    - open_pull_request: {}
    - set_marker: { marker: done }
    - clear_marker: { marker: running }
```

The workflow chooses which actions run and in what order. What each action does is engine code in `packages/argonyx/src/actions`, and a workflow cannot change it. Agents never write to the tracker, edit an issue body, run `gh`, or push.

Spec: `.argonyx/spec/vibe-arg-15-delivery-actions.md`.

## Idempotency and canonical keys

Every external write goes through an intent row (`withIntent`) keyed by the run and a canonical action key, so within one run a retry or a re-run never repeats a marker write, comment, push, or PR. The run manager and a workflow action that write the same thing use the same key, so they are one intent.

A run lost to a crash is closed `interrupted` and re-admitted as a new run with a new run id, and intents are per run. The replacement run therefore still avoids repeating a push, a pull request, or a marker, because those are probed at the provider (the remote branch, the pull request for the branch, the issue's markers). It can repeat a comment, because the comment probe looks for the `argonyx-run: <runId>/...` line of its own run, and it can repeat follow-up issues (see the known caveat under `create_issues`). A repeated comment is cosmetic and a human can delete it.

| Key | Written by |
|---|---|
| `marker:set:<marker>`, `marker:clear:<marker>` | `set_marker`, `clear_marker`, and the manager. `running` and `needs-human` carry the manager's pause/resume epoch (`marker:set:running:2`). |
| `comment:<kind>[:<detail>]` | `post_comment` and the manager (see below). |
| `push` | `commit_and_push` |
| `pr` | `open_pull_request` |
| `follow_up:<planStepId>:<key>` | `create_issues` |
| `issue_body:update` | `update_issue` |

Every comment ends with the line `argonyx-run: <runId>/<actionKey>` and passes through the redaction filter first. The comment probe looks for that line.

## Actions

Where an action reads a step it takes `from: <step id>`. For `plan_questions`, `create_issues` and `follow_ups` the default is the workflow's first `plan` step. `open_pull_request` takes `from` for the title step (default `pr-title`) and `plan` for the plan that builds the body (default the workflow's first `plan` step). For `update_issue` and `intake_questions` it is the step named `intake`.

An action that returns `ok: false` fails its step with the reason; the run ends `failed` and the workflow's `on_failure` actions run. The reason, with details, is in the step result.

### `set_marker`, `clear_marker`

`{ marker: trigger | running | needs-human | failed | done }`. An unknown marker is `invalid_marker`.

### `post_comment`

`{ kind, text? }`. A workflow may post these kinds:

| Kind | Body | Key |
|---|---|---|
| `plan_questions` | The blocked-plan questions, a punch-out: the architect's summary and numbered questions, then how to resume (answer in a comment, then remove `needs-human`). An accepted plan posts nothing; the pull request body is its record. | `comment:plan_questions:<hash12>` |
| `follow_ups` | The follow-up issues `create_issues` made. Does nothing when none were created. | `comment:follow_ups` |
| `intake_questions` | The intake agent's summary and numbered questions, with the instruction to answer and remove `needs-human`. | `comment:intake_questions:<hash12>` |
| `failure` | A plain explanation of the failure and how to re-add the trigger label, then the reason, origin step and run id under Details, and any limit notice. Only in `on_failure`. | `comment:failure` |
| `text` | The literal `text`. | `comment:text:<stepId>:<index>` |

`<hash12>` is the first 12 hex characters of the sha-256 of the comment text, so a repeat of the same text is not posted twice.

`plan_summary` was renamed to `plan_questions` with no alias. A workflow that still names `plan_summary` is refused at validation (`retired_comment_kind`) and, if it gets past validation, at run time (`unsupported_kind`), and the error names `plan_questions`.

A `text` comment in a step inside a `loop` is keyed per iteration: the key is `comment:text:<loop iteration path>/<stepId>:<index>`, so each pass posts its own comment while a retry of the same pass posts nothing new.

`original_issue` (written by `update_issue`) and `pause` (written by the run manager when a run pauses) are not available to a workflow; asking for them is `unsupported_kind`.

### `commit_and_push`

No arguments. It makes no commit: every change must already have been committed by an accepted, checked step, so every commit passed the project's hooks.

1. A worktree with uncommitted changes fails with `uncommitted_changes` and the file list.
2. When the code host does not require a push (the local provider), the intent is recorded `done` with the head SHA and nothing is pushed.
3. Otherwise it asks the remote (`git ls-remote`). A remote branch already at `HEAD` is done. A remote branch at any other commit fails with `branch_exists_diverged` and is never overwritten. Otherwise `git push origin <branch>` runs, never with `--force`, and with `GIT_TERMINAL_PROMPT=0` so it cannot wait for credentials. A refused push is `push_failed` with the redacted, truncated git message.

Argonyx stores no credentials. The push uses your own git credential setup; no token is read, passed on a command line, or logged.

### `open_pull_request`

`{ from?, plan? }`. `from` names the step that returns the title (default `pr-title`); `plan` names the plan step whose plan builds the body (default the workflow's first `plan` step). It looks for an existing PR for the branch and opens one only when there is none, against the default branch.

- **Title:** written by the `pr-title` step (the `validator` agent, in PR title mode) from the issue text and the paths changed by the whole PR, and from nothing else. The step's `title` result is read from the `from` step (default `pr-title`). A title that is a Conventional Commit header (type `feat`, `fix`, `refactor`, `docs`, `test`, `perf`, `build`, `ci`, or `chore`, optional scope and `!`, non-blank subject) of at most 72 characters is used as is, because PRs are squash-merged with the title as the commit message. A missing or invalid title falls back to `chore: <subject>` (a non-string `title` never gets this far: the validator's result schema rejects it, the step retries, and it fails only when its attempts run out), where the subject is the issue title, trimmed, with the first letter lowercased unless the second character is also uppercase (`Add export` → `add export`, `API change` stays), no trailing period, cut at a word boundary so the title is at most 72 characters. The fallback does not fail the action. The plan's `commit_type` and the run's commit messages do not affect the title.
- **Body:** built only from stored artifacts: `## Summary` (the plan summary), `## Tasks` (each task and whether `execute_plan` completed it), `## Acceptance` (each coverage entry and the tasks that deliver it), `## Validation` (the latest recorded result of each gate: name, pass or fail, duration), then the code host's closing reference on its own line and `argonyx-run: <runId>/pr`. The whole text is redacted. Agent chat never reaches it.

The result detail is `{ url }`.

### `create_issues`

`{ from? }`. Creates the plan's `follow_ups` as new issues, in order, labelled `epic:<epic>` and with **no trigger marker**, so nothing is admitted until a human adds the trigger.

- A `#{key}` placeholder on the `Dependencies:` line becomes the real number of the earlier follow-up `key`. A placeholder for a later or absent key fails with `unresolved_placeholder`.
- Each body must pass the issue standard in final mode, and each follow-up needs a non-empty epic (the plan rules already require it), or the action fails with `invalid_follow_up` and the findings. Nothing is created for that entry; entries before it stay created.
- More follow-ups than `follow_up_limit` across the whole run (those already created by any plan step plus this batch's remaining ones) fails with `follow_up_limit_exceeded` and a `follow_up_limit` limit notice. A retry of a batch that is already created stays within the limit.

**Known caveat: duplicate follow-ups.** The issue source has no search, so an issue created just before a crash cannot be found again. A run lost to a crash is closed `interrupted` and re-planned as a new run, and that run may create its own follow-ups. A human sees and closes any duplicate. This is accepted for the MVP.

### `update_issue`

`{ from? }`. Standardizes a human-written issue in place, after the intake step. It reads the standardized body from the step's `artifact` (`no_standardized_body` when absent) and re-checks it in final mode (`invalid_standardized_body`). A body equal to the current one changes nothing. Otherwise it posts the original text as an `original_issue` comment first (in a fence longer than any fence inside the text), then replaces the body, records an `issue_body_updated` run event with the before and after hashes, and replaces the run's input body for every later step. A crash between the two writes loses nothing. If a person edited the issue after the run was admitted, the action stops with `issue_body_changed` before writing anything, so their edit is never overwritten. A run updates the body once: a second call with a different artifact fails with `issue_body_already_updated`, and a repeat with the same artifact changes nothing.

## Failure handling

An action returning `ok: false` fails the step; the run ends `failed` with the origin step and the workflow's `on_failure` actions run (`set_marker: failed`, `post_comment: { kind: failure }`). They use the same canonical keys as the manager's own failed-path writes, so those writes happen once.
