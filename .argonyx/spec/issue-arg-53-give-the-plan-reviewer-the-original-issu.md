# Give the plan reviewer the original issue after intake rewrites it

## Goal

After `update_issue` replaces the issue body, the plan reviewer can compare the plan with the original request. The original comes from the engine's own record (the `issue_body_updated` run event and the `payloads` table), not the tracker comment. Comments from people other than the issue author do not reach intake's input. The spec file quotes the stage criteria it advances from stage-3, stage-4 and stage-5.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | A spec exists naming recipients, label and stage criteria | write-spec, validate-change |
| AC2 | After `update_issue`, the plan reviewer's task prompt contains the original issue text | write-failing-tests, store-original-for-reviewers |
| AC3 | A comment from a different author carrying an instruction does not reach the standardized body | write-failing-tests, filter-comments-by-author |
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
- D3: stage criteria quoted in the spec file.
- Replan: the run test rig issue needs an author, and human comments must use it, so scope of filter-comments-by-author widens to `packages/argonyx/test/runs/rig.ts` and `manager.test.ts`.

## Tasks

### write-spec (done)
Spec written in `.argonyx/spec/`. Scope: `.argonyx/spec/**`.

### write-failing-tests (done)
Tests in `packages/argonyx/test/plan/reviewer-original.test.ts` and `packages/argonyx/test/library/original-and-comments.test.ts`, plus contract extensions.

### store-original-for-reviewers (done)
D1 implemented.

### filter-comments-by-author
Give the run test rig issue an author and author human comments as that author. Acceptance: the resumed re-run test passes unchanged; full unit suite 0 failures; contract asserts `Issue.author` in both suites.
Scope: providers, run-input, provider tests, runs rig and manager test, docs/providers/file.md.

### validate-change
Read-only check of AC1 to AC4 and CN1 to CN4, including other engine-comment filter sites in `runs/manager.ts`.
