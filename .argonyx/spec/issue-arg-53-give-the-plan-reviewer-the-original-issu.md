# Give the plan reviewer the original issue after intake rewrites it

Issue: arg #53
project_id: the registered id of project alias `arg` (generated at registration, not written in this spec)
alias: arg

## Goal

After `update_issue` replaces the issue body, the plan reviewer receives the original issue as the named input `original_issue`, read from the engine's stored `original_issue` payload (referenced by `original_hash` in the `issue_body_updated` event). Comments from anyone other than the issue author reach neither intake's input nor a paused run's resume answers. The spec file `.argonyx/spec/issue-arg-53-give-the-plan-reviewer-the-original-issue.md` quotes the stage-3, stage-4 and stage-5 criteria it advances.

Stage criteria advanced (`docs/maturity-model/stage-3.md`, `stage-4.md`, `stage-5.md`):
- Stage 3, Evaluation: "Substantive quality checks, not window dressing". The reviewer checks the plan against the original text.
- Stage 4, Guardrails: "Adversarial review agents that challenge prior step outputs". The plan reviewer challenges the plan against the source request.
- Stage 5, Adversarial Review in Its Own Context: "Distinct context: never the producing agent's message history". The reviewer gets the original request and the plan, not the architect's history.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | Spec names recipients, label and stage criteria | write-spec, validate-change |
| AC2 | Reviewer prompt contains the original (packages/argonyx/test/plan/reviewer-original.test.ts) | write-failing-tests, store-original-for-reviewers |
| AC3 | Other-author comment does not reach the body (packages/argonyx/test/library/original-and-comments.test.ts) | write-failing-tests, filter-comments-by-author |
| AC4 | Issue.author asserted by the shared contract for both providers | write-failing-tests, filter-comments-by-author |
| AC5 | Resume answers come only from the issue author (manager.test.ts, resume-answers-author) | write-resume-author-test, filter-resume-answers-by-author, fix-resume-author-fallout |
| SC1 | Decide how the original reaches the reviewer | write-spec, store-original-for-reviewers |
| SC2 | Decide how non-author comments are handled in intake input | write-spec, filter-comments-by-author |
| SC3 | Only the issue author may answer a punch-out; unknown author means no answers | write-resume-author-test, filter-resume-answers-by-author |
| SC4 | Tests including the resume path, fixtures with an author parameter | write-failing-tests, write-resume-author-test, filter-comments-by-author, fix-resume-author-fallout |
| CN1 | Tests first and seen failing | write-failing-tests, write-resume-author-test, validate-change |
| CN2 | Test files for AC2 and AC3 named | write-failing-tests, validate-change |
| CN3 | Spec states the stage criteria | write-spec, validate-change |
| CN4 | manager.ts and file-fixture.ts in scope; validator depends on passing tests | filter-resume-answers-by-author, fix-resume-author-fallout, validate-change |
| CN5 | Coverage cites only kebab-case task ids | validate-change |

## Deferred work

none

## Design

- D1 (done): `InputPatch` and `RunInput` gain `original`, stored as payload `original_issue`; only plan reviewers receive `original_issue`.
- D2 (done): `Issue.author`; `buildRunInput` keeps only issue-author comments, none if the author is unknown.
- D3: the resume `answers` filter in `packages/argonyx/src/runs/manager.ts` requires a defined author equal to `issue.author`; unknown author means no answers (code change done).
- D4: the rule breaks two e2e tests whose human answers have no author (`test/library/e2e.test.ts`, `human.comment(key, text)`); they must post as the issue author. The unknown-author test in manager.test.ts must treat an absent `detail` as an empty list.

## Tasks

### write-spec, write-failing-tests, store-original-for-reviewers, filter-comments-by-author, write-resume-author-test
Completed; unchanged.

### filter-resume-answers-by-author
Confirm the manager.ts answers filter stays as changed. Acceptance: resume-answers-author approved case passes; tsc and biome clean on manager.ts; run-input.ts author filter unchanged. Scope: packages/argonyx/src/runs/manager.ts.

### fix-resume-author-fallout
Depends on filter-resume-answers-by-author. Post e2e human answers as the issue author; change only the unknown-author assertion in manager.test.ts. Acceptance: full unit suite 0 failing; both e2e pause tests and both resume-answers-author cases pass; tsc and biome clean; no other expectation weakened. Scope: packages/argonyx/test/library/e2e.test.ts, packages/argonyx/test/runs/manager.test.ts, packages/argonyx/test/support/providers/file-fixture.ts.

### validate-change
Read-only check of AC1 to AC5 and CN1 to CN5 after the tests pass.
