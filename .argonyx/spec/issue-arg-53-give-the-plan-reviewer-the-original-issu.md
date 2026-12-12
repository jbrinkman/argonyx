# Give the plan reviewer the original issue after intake rewrites it

## Goal

After `update_issue` replaces the issue body, the plan reviewer can compare the plan with the original request. The original comes from the engine's own record (the `issue_body_updated` run event and the `payloads` table), not the tracker comment. Comments from people other than the issue author do not reach intake's input. The spec file `.argonyx/spec/issue-arg-53-give-the-plan-reviewer-the-original-issue.md` quotes the stage criteria it advances from stage-3, stage-4 and stage-5.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | A spec exists naming recipients, label and stage criteria | write-spec, validate-change |
| AC2 | After `update_issue`, the plan reviewer's task prompt contains the original issue text (test: packages/argonyx/test/plan/reviewer-original.test.ts) | write-failing-tests, store-original-for-reviewers |
| AC3 | A comment from a different author carrying an instruction does not reach the standardized body (test: packages/argonyx/test/library/original-and-comments.test.ts) | write-failing-tests, filter-comments-by-author |
| AC4 | A new `Issue` field (`author`) is asserted by the shared provider contract for both providers | write-failing-tests, filter-comments-by-author |
| SC1 | Decide and spec how the original reaches the plan reviewer | write-spec, store-original-for-reviewers |
| SC2 | Decide how non-author comments are labeled or excluded | write-spec, filter-comments-by-author |
| SC3 | Tests for the chosen behavior | write-failing-tests, filter-comments-by-author |
| CN1 | Tests written first and seen failing | write-failing-tests, validate-change |
| CN2 | Name the test files for AC2 and AC3 | write-failing-tests, validate-change |
| CN3 | Spec states the stage criteria itself | write-spec, validate-change |
| CN4 | Coverage tables cite only lowercase kebab-case task ids | write-spec, validate-change |

## Deferred work

none

## Design

- D1: `InputPatch` and `RunInput` gain `original`. `update_issue` stores it with `putPayload(..., "original_issue")` and records `original_hash` in the `issue_body_updated` event. Resume and previous-run reads use that record. Only plan reviewers receive it, as the named input `original_issue`.
- D2: `Issue` gains optional `author`. `buildRunInput` keeps only comments by the issue author; all comments are excluded when the author is unknown.
- D3: stage criteria are quoted in the spec file.
- Replan: the file fixture's `human.comment` writes no author, so it gains an optional author parameter (contract type, file fixture, memory fixture). filter-comments-by-author scope widens to `packages/argonyx/test/support/providers/**`.

## Tasks

### write-spec (done)
Spec file written in `.argonyx/spec/`. Scope: `.argonyx/spec/**`.

### write-failing-tests (done)
Red tests written first. Scope: `packages/argonyx/test/**`.

### store-original-for-reviewers (done)
D1 implemented. Scope: engine, update-issue, runs, plan handler.

### filter-comments-by-author
Finish D2: add an optional author parameter to `human.comment` in the contract fixture type, the file fixture (writes ' · author' in the comment header, which the file provider parses) and the memory fixture; manager.test.ts passes the rig's issue author for human comments.
Acceptance: 'a resumed re-run keeps the previous-run filter' passes with its expectation unchanged; the injected-comment tests in test/library/original-and-comments.test.ts pass; the full unit suite has 0 failures; the contract asserts `Issue.author` in both suites.
Scope: providers, run-input, provider tests, support/providers, runs rig and manager test, docs/providers/file.md.

### validate-change
Read-only check of AC1 to AC4 and CN1 to CN4, including other engine-comment filter sites in `runs/manager.ts`.
Scope: spec, packages/argonyx, docs/providers.
