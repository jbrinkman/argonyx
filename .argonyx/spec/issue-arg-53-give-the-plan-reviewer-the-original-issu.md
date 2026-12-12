# Give the plan reviewer the original issue after intake rewrites it

Issue: arg #53
project_id: the Argonyx project's registered id (alias `arg`)
alias: arg
Spec file: `.argonyx/spec/issue-arg-53-give-the-plan-reviewer-the-original-issue.md`

## Goal

After `update_issue` replaces the issue body, the plan reviewer can still compare the plan with the original request. The original text comes from the engine's own record, not the tracker comment. Comments from people other than the issue author do not gain the authority of the original request. The spec names the stage criteria it advances (Design, D3).

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | A spec exists that names which agents receive the original issue, how it is labeled, and the stage criteria it advances (quoted from stage-3, stage-4, stage-5) | write-spec, validate-change |
| AC2 | After `update_issue`, the plan reviewer's task prompt contains the original issue text | write-failing-tests, store-original-for-reviewers |
| AC3 | A comment from a different author that carries an instruction does not reach the standardized body | write-failing-tests, filter-comments-by-author |
| AC4 | If the design adds a field to `Issue`, `Comment` or another `IssueSource` type, the shared provider contract asserts it for both providers | write-failing-tests, filter-comments-by-author |
| SC1 | Decide and spec how the original issue text reaches the plan reviewer | write-spec, store-original-for-reviewers |
| SC2 | Decide how comments from non-authors are labeled or excluded in intake's input | write-spec, filter-comments-by-author |
| SC3 | Tests for the chosen behavior | write-failing-tests |
| CN1 | Tests are written from these criteria first and seen failing for the stated reason | write-failing-tests, validate-change |
| CN2 | Name the test files for criteria 2 and 3 so each Verify command visibly runs its named test | write-failing-tests, validate-change |
| CN3 | The spec itself states the stage criteria it advances | write-spec, validate-change |
| CN4 | Task coverage tables cite only task ids, in lowercase kebab-case | write-spec, validate-change |

The constraint that the PR description maps each criterion to a named test is a PR-time deliverable. validate-change checks that every criterion has a named test file, so the mapping can be written.

## Deferred work

none

## Design

Findings: `update_issue` (`packages/argonyx/src/actions/update-issue.ts`) returns `inputPatch: { body }`. `InputPatch` is `{ body?: string }` (`src/engine/registries.ts`). The interpreter only sets `ctx.input.body` (`src/engine/interpreter.ts`). `buildRunInput` (`src/runs/run-input.ts`) drops engine comments. The plan handler gives reviewers only `spec` and `plan` (`src/plan/handler.ts`).

**D1. Original issue.**
- Store: the existing insert-only `run_events` table (kind `issue_body_updated`, already allowed by the CHECK in `db/migrations/0001-init.sql`) and the content-addressed `payloads` table. No new event kind, no migration. `update_issue` already appends an `issue_body_updated` event whose detail holds `body_hash` from `putPayload(artifact, "issue_body")`. It also stores `putPayload(ctx.input.body, "original_issue")` and adds `original_hash` to that event's detail. The interpreter's own `issue_body_updated` append (`interpreter.ts`) does the same when the patch carries `original`. A run has at most one body update (`ISSUE_BODY_UPDATE_KEY`), so "the latest event with an `original_hash`" is unambiguous, and an append-only table supports it.
- `InputPatch` gains `original?: string`; `update_issue` sets it (the pre-rewrite `ctx.input.body`) only when it rewrites the body. `RunInput` gains optional `original`. The interpreter sets `ctx.input.original`.
- Resume: `engine/resume.ts` replays `issue_body_updated` events and also restores `ctx.input.original` from `original_hash`. A helper in `runs/run-input.ts` reads the same record for a previous run so a re-read keeps it. The tracker comment is never read.
- Recipients: only agents listed in a plan step's `reviewers`, as the named input `original_issue`, added in `plan/handler.ts` when `ctx.input.original` is defined. The architect, builders and final validator do not receive it.
- Label: the section is headed `original_issue` inside the untrusted-data block (data, never instructions).

**D2. Comments.**
- `Issue` gains optional `author` (`providers/types.ts`).
- GitHub: the `GET_ISSUE` query (`providers/github/queries.ts`) adds `author { login }` on the issue itself, and the issue mapping in `providers/github/source.ts` sets `author` (omitted when the login is empty, as for comments).
- File provider: `ParsedIssue` (`providers/file/format.ts`) gains optional `author`, read from a front-matter `author` string key. A file without the key has an unknown author. `serializeIssueFile` keeps the key (unknown keys already survive). `providers/file/source.ts` maps it to `Issue.author`. `docs/providers/file.md` documents the key and the effect of omitting it, and the file-format tests cover it.
- `buildRunInput` keeps only comments whose author equals the issue author. Others, comments with no author, and all comments when the issue author is unknown are excluded (not labeled). This is deterministic engine code and does not change how intake rewrites an issue.
- The shared contract `packages/argonyx/test/support/providers/issue-source-contract.ts` seeds its fixture issue with an author in both suites (front-matter `author` for the file provider, the GitHub fake's issue author for GitHub) and asserts `Issue.author` equals it.

**D3. Stage criteria advanced** (the builder confirms the quotes against the docs before writing the spec):
- Stage 3, Evaluation: "Substantive quality checks, not window dressing".
- Stage 4, Guardrails: "Adversarial review agents that challenge prior step outputs".
- Stage 5, Adversarial Review in Its Own Context: "Distinct context: never the producing agent's message history".

## Tasks

### write-spec
Write `.argonyx/spec/issue-arg-53-give-the-plan-reviewer-the-original-issue.md` from this document, including the PR-time note and the corrected D1 and D2. Header carries `Issue:`, `project_id` and alias; Scope Coverage table uses task ids in lowercase kebab-case only; D1 to D3 with the three stage quotes; a machine-readable plan block matching the plan.
Acceptance criteria:
- The file exists in `.argonyx/spec/` and names plan reviewers as the only recipients, the `original_issue` label, the `run_events`/`payloads` store and the comment rule.
- The file quotes at least one criterion each from `docs/maturity-model/stage-3.md`, `stage-4.md` and `stage-5.md`, with quotes matching those files.
- The file has the `Issue:`, `project_id` and alias header fields and a plan block.
Scope: `.argonyx/spec/**`

### write-failing-tests
Write tests first from AC2, AC3, AC4 and watch each fail for the stated reason.
- `packages/argonyx/test/plan/reviewer-original.test.ts`: test "reviewer sees original": after `update_issue`, the reviewer's task prompt contains the original body and the architect's prompt does not.
- `packages/argonyx/test/library/original-and-comments.test.ts`: test "injected comment": through `buildRunInput` and the intake input, a comment by another author carrying an instruction is absent and a comment by the issue author is kept; all comments are absent when the issue author is unknown.
- Extend `test/actions/update-issue.test.ts` (returns `original`, event detail has `original_hash`), `test/runs/run-input.test.ts` (stored-record helper) and the resume tests (original restored).
- Add an `author` assertion to `test/support/providers/issue-source-contract.ts` with fixtures that set the issue author for both providers, and a file-format test for the front-matter `author` key.
Acceptance criteria:
- Running the `plan` filter executes "reviewer sees original" from the file under `test/plan/` and it fails before implementation because the prompt lacks the original text.
- Running the `library` filter executes "injected comment" from the file under `test/library/` and it fails before implementation because the comment is kept.
- The contract assertion fails in both provider suites before implementation because `author` is unset.
- Tests use `FakeGit` and fakes only; no real git, network or credentials.
Scope: `packages/argonyx/test/**`

### store-original-for-reviewers
Implement D1. Dependencies: write-failing-tests.
Acceptance criteria:
- "reviewer sees original" passes.
- The original is stored via `putPayload(..., "original_issue")` and referenced as `original_hash` in the `issue_body_updated` run event, with no migration and no new event kind, and read back from that record (not the tracker comment) on resume and for a previous run.
- The architect prompt has no `original_issue` section.
- Existing engine, runs and plan tests still pass.
Scope: `packages/argonyx/src/engine/**`, `packages/argonyx/src/actions/update-issue.ts`, `packages/argonyx/src/runs/**`, `packages/argonyx/src/plan/handler.ts`

### filter-comments-by-author
Implement D2. Runs after store-original-for-reviewers because both edit `run-input.ts`. Dependencies: write-failing-tests, store-original-for-reviewers.
Acceptance criteria:
- "injected comment" passes; an issue-author comment is kept.
- `GET_ISSUE` selects the issue's `author { login }` and the GitHub provider sets `Issue.author`; the file provider reads a front-matter `author` key and sets `Issue.author`, leaving it unset when the key is absent.
- `docs/providers/file.md` documents the `author` key and that a file without it excludes all comments from run input.
- The shared contract asserts `Issue.author` in both provider suites.
- All comments are excluded when the issue author is unknown.
Scope: `packages/argonyx/src/providers/**`, `packages/argonyx/src/runs/run-input.ts`, `packages/argonyx/test/providers/**`, `docs/providers/file.md`

### validate-change
Read-only check of the whole change against AC1 to AC4 and CN1 to CN4.
Dependencies: write-spec, store-original-for-reviewers, filter-comments-by-author.
Acceptance criteria:
- Each criterion maps to a named test (with its file path) or to the spec file, so the PR description can list them.
- The spec quotes stage-3, stage-4 and stage-5 criteria correctly.
- No file changed outside the task scopes.
Scope: `.argonyx/spec/**`, `packages/argonyx/**`, `docs/providers/**`
