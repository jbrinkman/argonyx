# vibe-arg-15: Delivery actions

Status: draft for owner review
Issue: #16
Epic: mvp
Depends on: vibe-arg-13, vibe-arg-14
Read first: `.argonyx/spec/README.md`

## 1. Goal

Implement the engine actions that touch the outside world: set and clear markers, post comments, commit and push the run branch, open the pull request through the `CodeHost`, and create follow-up issues from the plan. Every action is idempotent through intent rows, so a crash or a re-run never duplicates a comment, a push, a PR, or a marker write. After this spec, a workflow can end by delivering a PR for the issue, and spec 16 can ship the default `issue-to-pr` workflow.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | All tracker writes are engine actions. The planner and agents never write to the tracker, never edit the issue body, and never run `gh` or `git push`. Every action is recorded as an intent. |
| D2 | Refinement is a comment posted by the engine (plan summary, assumptions, open questions). A planner or builder never edits the issue body. The single exception is the `update_issue` action, run after the intake step standardizes a human-written issue: the original text is always posted as a comment first, and the new body must pass the issue standard. Decided with the owner (Kairon did the same). There is no approval step before the update by default; a project can add a punch-out after it in a forked workflow. |
| D3 | A plan's `follow_ups` are created as new issues without the trigger marker, so a human decides whether to admit each one. They are full issue bodies in the Argonyx issue standard, validated by the `issue_body` guard, within a per-run limit (`follow_up_limit`, default 5). |
| D4 | `create_issues` creates a batch in order and replaces each `#{key}` placeholder in a `Dependencies:` line with the real number of the earlier follow-up before validating the body in final mode. A placeholder naming no earlier follow-up in the batch is rejected. |
| D5 | Delivery is: push the branch (only when the code host requires it), look for an existing PR for the branch, open one only if none exists, against the default branch, with a body built from stored artifacts, then set `done` and clear `running`. Closing keywords are `CodeHost` details. |
| D6 | The PR title is a valid Conventional Commit, because the project's PRs are squash-merged with the PR title as the commit message and CI checks it. |
| D7 | Argonyx stores no credentials. `git push` uses the user's own git credential setup; no token is read, passed on a command line, or logged. Pushes never force. |
| D8 | Action keys are canonical so the manager (spec 13) and workflow actions never duplicate a write: `marker:set:<marker>`, `marker:clear:<marker>`, `comment:<kind>[:<detail>]` (for `plan_summary` the detail is a content hash, for `pause` it is the punch-out name and step id; see the comment table), `push`, `pr`, `follow_up:<planStepId>:<key>`. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `set_marker` and `clear_marker` actions | `marker-comment-actions` |
| R2 | `post_comment` action with kinds `plan_summary`, `pull_request`, `follow_ups`, `intake_questions`, `original_issue`, `pause`, `failure`, `text` | `marker-comment-actions` |
| R3 | `commit_and_push` with a probe against the remote and no force | `commit-and-push` |
| R4 | `open_pull_request` with Conventional Commit title, body from stored artifacts, closing reference, existing-PR probe | `open-pr` |
| R5 | `create_issues` with ordered creation, placeholder resolution, validation, limit, labels, and no trigger | `create-issues` |
| R5b | `update_issue`: preserve the original, validate, update the body through `IssueSource.updateBody`, and patch the run input; comment kinds `original_issue` and `intake_questions` | `update-issue` |
| R6 | `createActionRegistry` wiring into the engine and the known action names for the definition validator | `registry` |
| R7 | End-to-end delivery against the file provider and a local bare remote | `e2e` |

## 4. Deferred work

none. Non-goals: editing issue bodies, auto-admitting follow-ups, force pushes, merging PRs, draft PR options, reviewer assignment, GitHub Projects operations.

## 5. Design

**Location.** `packages/argonyx/src/actions/{registry.ts,markers.ts,comments.ts,push.ts,pull-request.ts,create-issues.ts,pr-body.ts,keys.ts}`. Each action has the shape from spec 09: `{ name, run(ctx, deps, args): Promise<{ ok: boolean; detail?: unknown }> }`. Actions are called by the engine's `actions` step with arguments from the workflow, for example `- set_marker: { marker: done }`.

**Keys (`keys.ts`).** Functions returning the canonical action keys in D8.

**Markers and comments (`markers.ts`, `comments.ts`).** `set_marker` and `clear_marker` call `setMarkerIntent` and `clearMarkerIntent` (spec 13) with the issue key from the run. `post_comment` takes `{ kind, text? }` and builds the body by kind, always ending with the line `argonyx-run: <runId>/<actionKey>` and passing the text through the store's redaction first:

| Kind | Body |
|---|---|
| `plan_summary` | For a blocked plan result, the architect's summary and its numbered `questions` only. Otherwise the accepted plan's summary, a task list (id, agent, description), the assumptions and open questions from the plan summary or `questions`, the follow-up count, and the plan revision number. Action key `comment:plan_summary:<hash12>`, where `<hash12>` is the first 12 hex characters of the sha-256 of the comment text (without the run line), so a blocked-plan comment and the later accepted-plan comment are different intents while a repeat of the same text is not posted twice. |
| `pull_request` | A line with the PR URL. Key `comment:pull_request`. |
| `follow_ups` | The created follow-up issue keys and titles. Key `comment:follow_ups`. |
| `intake_questions` | The intake agent's summary and its numbered questions, introduced with: "The issue is missing information needed to standardize it. Answer each question in a comment (or add the details to the issue), then remove the needs-human label." Key `comment:intake_questions:<hash12>` (content hash, like `plan_summary`). |
| `original_issue` | Written only by `update_issue`: "Original issue text, preserved by Argonyx before standardizing the issue:" followed by the original body verbatim inside a fenced block whose fence is longer than any fence inside the body. Key `comment:original_issue`. |
| `pause` | Written by the run manager (spec 13) when a run pauses at a punch-out: "Paused at punch-out `<name>`: `<message>`", followed by the full limit notice text when the pause came from an exhausted limit. Key `comment:pause:<punchOut>:<stepId>`. |
| `failure` | The failure reason, the origin step path, and the run id; when the run ended because of a limit, the full limit notice text (spec 09) so the reader sees which limit, its value and source, and what to change. Key `comment:failure`. |
| `text` | The literal `text` argument. Key `comment:text:<stepId>:<index>`. |

The comment probe is `findComment(key, "argonyx-run: <runId>/<actionKey>")`.

**Commit and push (`push.ts`).** `commit_and_push`:

1. Require a clean worktree: if `git status --porcelain` is non-empty, fail with `uncommitted_changes` and the file list. Argonyx makes no commit here; every change must already have been committed by an accepted, checked step (tasks in spec 12, the plan step in spec 11, a `commit: true` agent step), so that every commit passed the project's hooks.
2. If `codeHost.requiresPush` is false, record the intent as done with the local head SHA and return.
3. Otherwise through `withIntent` (key `push`): probe with `git ls-remote origin refs/heads/<branch>`; if the remote SHA equals the local `HEAD`, the effect is done. Else `git push origin <branch>` (argument array, `GIT_TERMINAL_PROMPT=0` in the environment so it can never hang waiting for credentials, no `--force`). A non-zero exit is the action failure `push_failed` with the redacted, truncated git message; a remote branch that already exists at a different commit is the failure `branch_exists_diverged` and is never overwritten.

**Open pull request (`pull-request.ts`).** `open_pull_request` through `withIntent` (key `pr`): probe with `codeHost.findPullRequest(branch)`; when one exists the effect is done with its URL. Otherwise `codeHost.openPullRequest({ branch, base: await codeHost.defaultBranch(), title, body })`.

- **Title.** `<commit_type>: <subject>` where `commit_type` comes from the accepted plan's `commit_type` (default `chore`) and `subject` is the issue title, trimmed, with its first character lowercased when it is an uppercase letter and the second character is not an uppercase letter (so `Add export` becomes `add export`, `A new flag` becomes `a new flag`, and `API change` stays), no trailing period, and the whole title at most 72 characters (truncate at a word boundary).
- **Body (`pr-body.ts`).** Built only from stored artifacts: a `## Summary` with the plan summary; `## Tasks` listing each task and its final status; `## Acceptance` listing each coverage entry (requirement id, requirement text, and the tasks that deliver it); `## Validation` listing the final gate results (name, pass or fail, duration) from the store; then the code host's closing reference (`codeHost.closingReference(issueKey)`) on its own line, and the line `argonyx-run: <runId>/pr`. Text passes through redaction.
- The result detail carries the PR URL, which later steps and the `pull_request` comment use.

**Create issues (`create-issues.ts`).** `create_issues: { from: <plan step id> }`:

1. Load the accepted plan with `loadPlan` (spec 11); take `follow_ups`. None means success with nothing created.
2. Enforce `follow_up_limit`; exceeding it is the action failure `follow_up_limit_exceeded` (the plan rules should have caught it; this is the backstop).
3. For each follow-up in order, through `withIntent` (key `follow_up:<planStepId>:<key>`): replace each `#{k}` in the `Dependencies:` line with the real key of the follow-up `k` created earlier in this batch (a placeholder for a key not yet created, or not in the batch, fails the action `unresolved_placeholder`); run `validateIssueBody(body, { mode: "final" })` and fail with `invalid_follow_up` and the findings if it does not pass; call `issueSource.createIssue({ title, body, labels: [ "epic:<epic>" ] })` where `title` is the body's `# ` line without the marker, and no marker is set, so the issue is never admitted until a human adds the trigger. The intent's effect reference is the new issue key.
4. A probe cannot find an issue created before a crash (the interface has no search), so there is no `probe`; the intent `done` event is the only guard. After a crash the run is not resumed (it is closed `interrupted`), and the new run re-plans and may create its own follow-ups. This is a known source of duplicate follow-up issues and is documented.
5. The action returns the created keys; the step result records them for the `follow_ups` comment.

**Update issue (`update-issue.ts`).** `update_issue: { from: <intake step id> }` standardizes a human-written issue in place:

1. Read the standardized body from the step's stored `artifact`; a missing one is the failure `no_standardized_body`.
2. Re-run `validateIssueBody(body, { mode: "final" })` (spec 11); a failing body is the failure `invalid_standardized_body` with the findings. An identical body (same hash as the current one) is a success that changes nothing.
3. Through `withIntent` (key `comment:original_issue`): post the original issue text, which is `ctx.input.body` as read at admission, as an `original_issue` comment. This happens first, so a crash between the two writes loses nothing.
4. Through `withIntent` (key `issue_body:update`): probe with `getIssue` and compare the body hash to the new one; otherwise call `issueSource.updateBody(key, body)`, store the new body as a payload, and append the run event `issue_body_updated` with the before and after hashes.
5. Return `{ ok: true, detail: { beforeHash, afterHash }, inputPatch: { body } }` so the engine replaces the run input body for every later step (spec 09).

**Registry (`registry.ts`).** `createActionRegistry(deps)` returns an `ActionRegistry` holding `set_marker`, `clear_marker`, `post_comment`, `commit_and_push`, `open_pull_request`, `create_issues`, and `update_issue`, and exports `KNOWN_ACTIONS`, which a test asserts equals the action list in spec 04's `known-names.ts`. Spec 13's engine wiring switches from its interim registry to this one.

**Failure handling.** An action returning `ok: false` fails the step with its reason; the run ends `failed` with the origin step, and the workflow's `on_failure` actions run (`set_marker: failed`, `post_comment: { kind: failure }`) through the same canonical keys, so the manager's own failed-path writes (spec 13) are the same intents and not repeated.

## 6. Relevant Files

`packages/argonyx/src/actions/*`, `packages/argonyx/test/actions/**` (file provider and local code host fixtures, a temporary repository with a local bare `origin`), `docs/actions.md`.

## 7. Step-by-step breakdown

1. Implement keys and the marker and comment actions.
2. Implement `commit_and_push` with the bare-remote fixture.
3. Implement the PR body builder and `open_pull_request`.
4. Implement `create_issues`.
5. Implement the registry and wire it into the manager.
6. Write end-to-end delivery tests and `docs/actions.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: marker-comment-actions
    agent: builder
    description: Implement keys, set_marker, clear_marker, and post_comment with every comment kind and the argonyx-run line.
    dependencies: []
    acceptance_criteria:
      - Running an action twice with the same canonical key writes once
      - Every comment ends with the argonyx-run line and is redacted
      - The plan_summary comment lists tasks, follow-up count, and revision number from stored artifacts
      - A manager-written failed marker and a workflow set_marker failed are one intent
    scope:
      - packages/argonyx/src/actions
      - packages/argonyx/test/actions
  - id: commit-and-push
    agent: builder
    description: Implement commit_and_push with the clean-worktree precondition, the requiresPush branch, the ls-remote probe, no force, and the diverged-branch failure.
    dependencies: [marker-comment-actions]
    acceptance_criteria:
      - A worktree with uncommitted changes fails with uncommitted_changes and the file list and no commit is made; a clean worktree proceeds
      - A push whose remote already equals HEAD performs no push
      - A remote branch at a different commit fails with branch_exists_diverged and is not overwritten
      - GIT_TERMINAL_PROMPT=0 is set and no token or credential appears in any argument or log
      - With requiresPush false no push is attempted and the intent is recorded done
    scope:
      - packages/argonyx/src/actions/push.ts
      - packages/argonyx/test/actions
  - id: open-pr
    agent: builder
    description: Implement the PR body builder and open_pull_request with the Conventional Commit title, existing-PR probe, and closing reference.
    dependencies: [commit-and-push]
    acceptance_criteria:
      - The title matches the Conventional Commit pattern with lowercased subject rules, at most 72 characters, for fixtures including acronyms and long titles
      - An existing PR for the branch is reused and no second PR is opened
      - The body contains Summary, Tasks, Acceptance, and Validation sections from stored artifacts and the closing reference on its own line
    scope:
      - packages/argonyx/src/actions/pull-request.ts
      - packages/argonyx/src/actions/pr-body.ts
      - packages/argonyx/test/actions
  - id: update-issue
    agent: builder
    description: Implement update_issue with the original-text comment, final-mode validation, updateBody through intents, the issue_body_updated run event, and the inputPatch, plus the intake_questions and original_issue comment kinds.
    dependencies: [marker-comment-actions]
    acceptance_criteria:
      - The original body is posted as a comment before the body is replaced, and a failure between the two writes leaves the original intact
      - A standardized body that fails final-mode validation is rejected and the issue is not changed
      - Running the action twice updates once and posts one original-issue comment
      - The returned inputPatch replaces the run input body, and the run records issue_body_updated with before and after hashes
      - The original-issue comment fence is longer than any fence inside the body so the text renders verbatim
    scope:
      - packages/argonyx/src/actions
      - packages/argonyx/test/actions
  - id: create-issues
    agent: builder
    description: Implement create_issues with ordered creation, placeholder resolution, final-mode validation, the limit, epic labels, and no trigger marker.
    dependencies: [marker-comment-actions]
    acceptance_criteria:
      - A placeholder naming an earlier follow-up becomes its real key; one naming a later or absent key fails the action
      - An invalid body fails with the findings and creates nothing for that entry
      - Created issues carry the epic label and no marker, so the watcher does not admit them
      - A second call for the same plan step does not create an issue twice
      - More follow-ups than follow_up_limit fails the action with a follow_up_limit notice (spec 09)
    scope:
      - packages/argonyx/src/actions/create-issues.ts
      - packages/argonyx/test/actions
  - id: registry-and-wiring
    agent: builder
    description: Implement createActionRegistry and KNOWN_ACTIONS and switch the manager's engine wiring to it.
    dependencies: [open-pr, create-issues, update-issue]
    acceptance_criteria:
      - Spec 04's validator accepts exactly the KNOWN_ACTIONS names and rejects others
      - The manager builds engine deps with this registry
    scope:
      - packages/argonyx/src/actions/registry.ts
      - packages/argonyx/src/runs/engine-wiring.ts
      - packages/argonyx/test/actions
  - id: e2e-and-docs
    agent: documenter
    description: Write end-to-end delivery tests with the file provider and a local bare remote and write docs/actions.md.
    dependencies: [registry-and-wiring]
    acceptance_criteria:
      - A scripted run ends with a pushed branch, an opened review record or PR, the done marker, and a plan summary comment, and a repeat of the delivery actions changes nothing
      - docs/actions.md lists the actions, arguments, canonical keys, and the duplicate follow-up caveat
    scope:
      - packages/argonyx/test
      - docs/actions.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [e2e-and-docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26 on all three operating systems
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
```

## 10. Stage criteria

Advances none (enabling work).

## 11. Risks and notes

- Duplicate follow-up issues after an interrupted run are possible and accepted for the MVP; follow-ups are created unadmitted, so a human sees and closes any duplicate.
- The PR body is built from stored artifacts only, never from raw agent chat, so an agent cannot inject text into a PR beyond the plan and validation data it already produced.
