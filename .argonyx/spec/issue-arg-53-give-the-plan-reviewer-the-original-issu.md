# Give the plan reviewer the original issue after intake rewrites it

## Goal

After `update_issue` replaces the issue body, the plan reviewer receives the original issue as the named input `original_issue`, read from the engine's stored `original_issue` payload (referenced by `original_hash` in the `issue_body_updated` event). Comments from anyone other than the issue author reach neither intake's input nor a paused run's resume answers. The spec file `.argonyx/spec/issue-arg-53-give-the-plan-reviewer-the-original-issue.md` quotes the stage-3, stage-4 and stage-5 criteria it advances.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | Spec names recipients, label and stage criteria | write-spec, validate-change |
| AC2 | Reviewer prompt contains the original (test: packages/argonyx/test/plan/reviewer-original.test.ts) | write-failing-tests, store-original-for-reviewers |
| AC3 | Other-author comment does not reach the body (test: packages/argonyx/test/library/original-and-comments.test.ts) | write-failing-tests, filter-comments-by-author |
| AC4 | `Issue.author` asserted by the shared contract for both providers | write-failing-tests, filter-comments-by-author |
| AC5 | Resume answers come only from the issue author (test: packages/argonyx/test/runs/manager.test.ts, resume-answers-author) | write-resume-author-test, filter-resume-answers-by-author |
| SC1 | Decide how the original reaches the reviewer | write-spec, store-original-for-reviewers |
| SC2 | Decide how non-author comments are handled in intake input | write-spec, filter-comments-by-author |
| SC3 | Only the issue author may answer a punch-out; unknown author means no answers | write-resume-author-test, filter-resume-answers-by-author |
| SC4 | Tests for the chosen behavior including resume, fixtures with an author parameter | write-failing-tests, write-resume-author-test, filter-comments-by-author |
| CN1 | Tests first and seen failing | write-failing-tests, write-resume-author-test, validate-change |
| CN2 | Test files for AC2 and AC3 named | write-failing-tests, validate-change |
| CN3 | Spec states the stage criteria | write-spec, validate-change |
| CN4 | manager.ts and file-fixture.ts in scope; validator depends on passing tests | write-resume-author-test, filter-resume-answers-by-author, validate-change |
| CN5 | Coverage cites only kebab-case task ids | validate-change |

## Deferred work

none

## Design

- D1 (done): `InputPatch` and `RunInput` gain `original`, stored as payload `original_issue`; only plan reviewers receive `original_issue`.
- D2 (done): `Issue.author`; `buildRunInput` keeps only issue-author comments, none if the author is unknown.
- D3: in the resume path of `packages/argonyx/src/runs/manager.ts` (the `answers` filter, line 994, currently `!isEngineComment(c.body) && fresh(c)`), also require a defined comment author equal to `issue.author`. If `issue.author` is undefined, answers is empty.

## Tasks

### write-spec, write-failing-tests, store-original-for-reviewers, filter-comments-by-author (done)
Completed; unchanged.

### write-resume-author-test
Add test "resume-answers-author" in packages/argonyx/test/runs/manager.test.ts: pause a run, add fresh comments from rig.author and from another author, resume, assert only the issue author's comment reaches the engine as an answer. Add a case with an unknown issue author: no answers.
Acceptance: fails before the manager change because the other author's comment is passed; fakes only.
Scope: packages/argonyx/test/runs/**, packages/argonyx/test/support/providers/**.

### filter-resume-answers-by-author
Change the answers filter in runs/manager.ts to require a defined author equal to issue.author.
Acceptance: resume-answers-author passes; 0 failing unit tests; tsc and biome clean; buildRunInput unchanged.
Scope: packages/argonyx/src/runs/manager.ts.

### validate-change
Read-only check of AC1 to AC5 and CN1 to CN5 after the tests pass.
Scope: whole change.
