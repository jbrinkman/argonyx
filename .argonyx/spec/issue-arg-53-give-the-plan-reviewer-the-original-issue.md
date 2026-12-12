# Give the plan reviewer the original issue after intake rewrites it

Issue: arg #53
project_id: the registered id of project alias `arg` (generated at registration, not written in this spec)
alias: arg

## Goal

After `update_issue` replaces the issue body with the standardized rewrite, the plan reviewer can still compare the plan with the original request. The original text comes from the engine's own record, not from the tracker comment. Comments from people other than the issue author do not reach intake's input, so they cannot gain the authority of the original request.

Stage criteria advanced (`docs/maturity-model/stage-3.md`, `stage-4.md`, `stage-5.md`; quoted in full under "Stage criteria"):
- Stage 3, Evaluation: "Substantive quality checks, not window dressing". The reviewer checks the plan against the original text.
- Stage 4, Guardrails: "Adversarial review agents that challenge prior step outputs". The plan reviewer challenges the plan against the source request.
- Stage 5, Adversarial Review in Its Own Context: "Distinct context: never the producing agent's message history". The reviewer gets the original request and the plan, not the architect's history.

## Decisions

- **D1 (original issue)**: the reviewer receives the pre-rewrite body as a named input `original_issue`. The engine stores it in the existing `payloads` table and references it from the existing `issue_body_updated` run event. No migration and no new event kind.
- **D2 (comments)**: `buildRunInput` keeps only comments whose author equals the issue author. Other comments are excluded, not labeled. Comments with no author, and all comments when the issue author is unknown, are excluded too.
- **D3**: the stage criteria above are advanced by this change. Recipients, label, store and comment rule are fixed in D1 and D2.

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

PR-time deliverable (not a task): the PR description maps each criterion to a named test. `validate-change` checks that every criterion has a named test file or the spec file, so the mapping can be written.

## Deferred work

none

## Design

### Findings (verified against the code)

- `update_issue` (`packages/argonyx/src/actions/update-issue.ts`) returns `inputPatch: { body }` and appends an `issue_body_updated` event whose detail holds `body_hash` from `putPayload(artifact, "issue_body")`.
- `InputPatch` is `{ body?: string }` (`packages/argonyx/src/engine/registries.ts`). The interpreter only sets `ctx.input.body` and appends its own `issue_body_updated` event (`src/engine/interpreter.ts`).
- `buildRunInput` (`src/runs/run-input.ts`) drops every engine-authored comment via `isEngineComment`. `src/runs/manager.ts` also filters engine comments (around line 994); the builder checks that site under D2.
- The plan handler gives reviewers only `spec` and `plan` (`src/plan/handler.ts`).
- `engine/resume.ts` replays `issue_body_updated` events, so the same event carries the original on resume.
- The `issue_body_updated` kind is already allowed by the CHECK in `src/db/migrations/0001-init.sql`.

### D1. Original issue

- **Store.** `update_issue` stores the pre-rewrite body with `putPayload(original, "original_issue")` and adds `original_hash` to the `issue_body_updated` event detail next to `body_hash`. The interpreter does the same when the patch carries `original`. The event table is insert-only and a run has at most one body update (`ISSUE_BODY_UPDATE_KEY`), so the latest event with an `original_hash` is unambiguous.
- **Patch.** `InputPatch` gains `original?: string`. `update_issue` sets it (the pre-rewrite `ctx.input.body`) only when it rewrites the body. `RunInput` gains an optional `original`. The interpreter sets `ctx.input.original`.
- **Resume and previous runs.** `engine/resume.ts` restores `ctx.input.original` from `original_hash`. A helper in `runs/run-input.ts` reads the same record for a previous run, so a re-read keeps the original. The tracker comment is never read. The existing comment on the issue (see #32 for the format) is not posted again.
- **Recipients.** Only agents listed in a plan step's `reviewers` receive the named input `original_issue`. `plan/handler.ts` adds it when `ctx.input.original` is defined. The architect, builders and final validator do not receive it.
- **Label.** The section is headed `original_issue` and sits inside the untrusted-data block, so it is data, never instructions.

### D2. Comments

- `Issue` gains optional `author` (`packages/argonyx/src/providers/types.ts`).
- **GitHub.** The `GET_ISSUE` query (`src/providers/github/queries.ts`) selects `author { login }` on the issue. `src/providers/github/source.ts` sets `author`, and omits it when the login is empty, as it does for comments.
- **File provider.** `ParsedIssue` (`src/providers/file/format.ts`) gains optional `author`, read from a front-matter `author` string key. A file without the key has an unknown author. `serializeIssueFile` keeps the key (unknown keys already survive). `src/providers/file/source.ts` maps it to `Issue.author`. `docs/providers/file.md` documents the key and the effect of omitting it.
- **Rule.** `buildRunInput` keeps only comments whose author equals the issue author. Other comments, comments with no author, and all comments when the issue author is unknown are excluded. The rule is deterministic engine code. It does not change how intake rewrites the issue.
- **Contract.** `packages/argonyx/test/support/providers/issue-source-contract.ts` seeds its fixture issue with an author in both suites (front-matter `author` for the file provider, the GitHub fake's issue author for GitHub) and asserts `Issue.author` equals it.

### Stage criteria (quoted from the current docs)

- `docs/maturity-model/stage-3.md`, section 2 (Evaluation): "Substantive quality checks, not window dressing".
- `docs/maturity-model/stage-4.md`, section 2 (Guardrails): "Adversarial review agents that challenge prior step outputs".
- `docs/maturity-model/stage-5.md`, section 3 (Adversarial Review in Its Own Context): "Distinct context: never the producing agent's message history".

## Relevant Files

- `packages/argonyx/src/actions/update-issue.ts`
- `packages/argonyx/src/engine/registries.ts`, `src/engine/interpreter.ts`, `src/engine/resume.ts`
- `packages/argonyx/src/runs/run-input.ts`, `src/runs/manager.ts`, `src/runs/projection.ts`
- `packages/argonyx/src/plan/handler.ts`
- `packages/argonyx/src/providers/types.ts`, `src/providers/github/queries.ts`, `src/providers/github/source.ts`, `src/providers/file/format.ts`, `src/providers/file/source.ts`
- `packages/argonyx/src/db/migrations/0001-init.sql` (read only; no migration)
- `docs/providers/file.md`
- `packages/argonyx/library/workflows/issue-to-pr/workflow.yaml` (read only)

## Step-by-step breakdown

1. **write-spec** (this file). Header, decisions, coverage, D1 to D3, stage quotes, plan block.
2. **write-failing-tests**. Write the tests from AC2 to AC4 and watch each fail for the stated reason, before any implementation:
   - `packages/argonyx/test/plan/reviewer-original.test.ts`, test "reviewer sees original": after `update_issue`, the reviewer's task prompt contains the original body, and the architect's prompt does not.
   - `packages/argonyx/test/library/original-and-comments.test.ts`, test "injected comment": through `buildRunInput` and the intake input, a comment by another author carrying an instruction is absent, a comment by the issue author is kept, and all comments are absent when the issue author is unknown.
   - Extend `test/actions/update-issue.test.ts` (returns `original`; event detail has `original_hash`), `test/runs/run-input.test.ts` (stored-record helper), and the resume tests (original restored).
   - Add an `author` assertion to `test/support/providers/issue-source-contract.ts`, with fixtures that set the issue author in both providers, and a file-format test for the front-matter `author` key.
   - Tests use `FakeGit` and fakes only. No real git, network or credentials.
3. **store-original-for-reviewers**. Implement D1. Depends on 2.
4. **filter-comments-by-author**. Implement D2. Depends on 2 and 3, because both edit `run-input.ts`.
5. **validate-change**. Read-only check of the whole change against AC1 to AC4 and CN1 to CN4. Depends on 1, 3 and 4.

## Plan

```argonyx-plan
tasks:
  - id: write-spec
    agent: documenter
    description: Write this spec from the design, including the D1 and D2 corrections and the stage quotes.
    dependencies: []
    acceptance_criteria:
      - The file exists in .argonyx/spec/ and names plan reviewers as the only recipients, the original_issue label, the run_events/payloads store and the comment rule.
      - The file quotes at least one criterion each from stage-3.md, stage-4.md and stage-5.md, matching those files.
      - The file has the Issue:, project_id and alias header fields and a plan block.
    scope:
      - .argonyx/spec/**
  - id: write-failing-tests
    agent: tester
    description: Write tests from AC2, AC3 and AC4 first and watch each fail for the stated reason.
    dependencies: [write-spec]
    acceptance_criteria:
      - Running the plan filter executes "reviewer sees original" from packages/argonyx/test/plan/ and it fails before implementation because the prompt lacks the original text.
      - Running the library filter executes "injected comment" from packages/argonyx/test/library/ and it fails before implementation because the comment is kept.
      - The contract assertion fails in both provider suites before implementation because author is unset.
      - Tests use FakeGit and fakes only; no real git, network or credentials.
    scope:
      - packages/argonyx/test/**
  - id: store-original-for-reviewers
    agent: builder
    description: Implement D1: store the original as original_issue, reference it as original_hash on the issue_body_updated event, restore it on resume and for previous runs, and give it only to plan reviewers.
    dependencies: [write-failing-tests]
    acceptance_criteria:
      - "reviewer sees original" passes.
      - The original is stored via putPayload(..., "original_issue") and referenced as original_hash in the issue_body_updated run event, with no migration and no new event kind, and read back from that record on resume and for a previous run.
      - The architect prompt has no original_issue section.
      - Existing engine, runs and plan tests still pass.
    scope:
      - packages/argonyx/src/engine/**
      - packages/argonyx/src/actions/update-issue.ts
      - packages/argonyx/src/runs/**
      - packages/argonyx/src/plan/handler.ts
  - id: filter-comments-by-author
    agent: builder
    description: Implement D2: Issue.author on both providers, the file provider front-matter key, the docs page, and the author rule in buildRunInput.
    dependencies: [write-failing-tests, store-original-for-reviewers]
    acceptance_criteria:
      - "injected comment" passes; an issue-author comment is kept.
      - GET_ISSUE selects the issue author login and the GitHub provider sets Issue.author; the file provider reads the front-matter author key and sets Issue.author, leaving it unset when the key is absent.
      - docs/providers/file.md documents the author key and that a file without it excludes all comments from run input.
      - The shared contract asserts Issue.author in both provider suites.
      - All comments are excluded when the issue author is unknown.
    scope:
      - packages/argonyx/src/providers/**
      - packages/argonyx/src/runs/run-input.ts
      - packages/argonyx/test/providers/**
      - docs/providers/file.md
  - id: validate-change
    agent: validator
    description: Read-only check of the whole change against AC1 to AC4 and CN1 to CN4.
    dependencies: [write-spec, store-original-for-reviewers, filter-comments-by-author]
    acceptance_criteria:
      - Each criterion maps to a named test with its file path, or to the spec file, so the PR description can list them.
      - The spec quotes stage-3, stage-4 and stage-5 criteria correctly.
      - No file changed outside the task scopes.
    scope:
      - .argonyx/spec/**
      - packages/argonyx/**
      - docs/providers/**
```

## Validation

From the repo root:

- `pnpm --filter @argonyx/argonyx test plan` runs "reviewer sees original" (AC2).
- `pnpm --filter @argonyx/argonyx test library` runs "injected comment" (AC3).
- `pnpm check` is the gate. The provider contract runs in both provider suites (AC4).
- `pnpm test:integration` is not part of the gate. The real `nodeGit` is not changed by this spec.

## Stage criteria

Quoted from the current docs. The validator re-checks these against the files.

- Stage 3, section 2 (Evaluation): "Substantive quality checks, not window dressing".
- Stage 4, section 2 (Guardrails): "Adversarial review agents that challenge prior step outputs".
- Stage 5, section 3 (Adversarial Review in Its Own Context): "Distinct context: never the producing agent's message history".

## Risks

- A front-matter `author` key that a person forgets to write excludes every comment from intake. This is intended; `docs/providers/file.md` says so.
- The GitHub author comes from `author { login }`. A deleted account may have no login; such issues are treated as author-unknown and every comment is excluded.
- The original text is stored in `payloads` and may hold sensitive content. The existing redaction filter applies to logs and transcripts; this spec adds no new output path.
- The truncated-name draft `issue-arg-53-give-the-plan-reviewer-the-original-issu.md` sits beside this file and duplicates it. The owner should remove the draft.
