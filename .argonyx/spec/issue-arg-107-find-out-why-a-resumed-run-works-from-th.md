# Make a resumed run use the issue body fetched at resume

## Goal
A person who edits an issue while its run is paused gets a run that plans and validates against the edited body after the resume.

## Scope Coverage
| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | The cause is identified in a comment on this issue, naming the code that supplies the body to a resumed run. | write-failing-tests |
| AC2 | After a run pauses, the issue body is edited, and the run is approved, the run input and the first agent prompt after the resume carry the edited body. | write-failing-tests, fix-body-replay |
| AC3 | `docs/runs.md` states which issue body a resumed run uses. | document-resume-body |
| SC1 | `resume` in `packages/argonyx/src/runs/manager.ts` (existing): determine which issue body a resumed run's agents receive, and why it was the old one in the run above. | write-failing-tests |
| SC2 | `buildRunInput` in `packages/argonyx/src/runs/run-input.ts` (existing): same determination; if it is a defect, make the resumed run's input carry the issue's body as fetched at the resume. | write-failing-tests, fix-body-replay |
| SC3 | `docs/runs.md` (existing): state which body and comments a resumed run uses. | document-resume-body |
| CN1 | No new network or provider calls beyond the existing issue fetch on resume. Reason: stated by the requester. | fix-body-replay, validate-change |
| CN2 | Tests are written from these criteria first and seen failing for the stated reason (AGENTS.md test-driven development). Reason: repository rule. | write-failing-tests, validate-change |

## Deferred work
none

## Design
Findings:
- `resume` in `packages/argonyx/src/runs/manager.ts` fetches the issue (getIssue, about line 910) and calls `buildRunInput` (about line 1045). `buildRunInput` in `packages/argonyx/src/runs/run-input.ts` sets `body: issue.body`, so it passes the live body through. Neither is the cause.
- The cause is in the engine. In `packages/argonyx/src/engine/resume.ts`, the loop that replays the human-visible input in event order runs `r.ctx.input.body = body` (line 99) for every stored `issue_body_updated` event. That overwrites the body fetched at resume with the standardized body that intake and update-issue stored before the pause. This is why run `8d4deb2e` used the old wording.
- Plan revisions and step artifacts from before the pause are earlier outputs of the run and are not changed.

Fix: stop assigning `ctx.input.body` from `issue_body_updated` events in that loop. The update-issue action already wrote the standardized body to the tracker, so the body fetched at resume equals it unless a person edited it. Keep replaying `original` (line 102) and the approval comments. No provider call is added. `manager.ts` and `run-input.ts` change only if the tests show a need.

Comments: a resumed run gets the comments fetched at resume (filtered as `buildRunInput` does) plus the approval comments replayed from `approved` events. Which comments count as answers is not changed.

AC1 is delivered by putting the cause, with the file and line references above, in the PR description for posting on the issue.

The builder reads `docs/maturity-model/` first and reports any conflict.

## Tasks
### write-failing-tests
Write the tests first and see them fail for the stated reason. Add an engine test under `packages/argonyx/test/engine/`: a run rewrites its body through update-issue, pauses, and resumes with a context whose input body is newer. Assert the first agent task after the resume contains the newer body. Add a manager-level unit test with the file provider, `FakeGit` and `fakeCommands()`: the run pauses, the body is edited, the run is approved, and both the engine input and the captured first agent task carry the edited body. Name AC2 in each test name. Put the cause, with file and line references, in the PR description (AC1).
Acceptance criteria:
- The tests exist and each test name contains AC2.
- Before the fix they fail because the body seen is the stored standardized body, not the edited one.
Scope: `packages/argonyx/test/**`

### fix-body-replay
Depends on write-failing-tests. In `packages/argonyx/src/engine/resume.ts`, stop replaying the body from `issue_body_updated` events. Keep replaying `original` and the approval comments. Update any existing test that asserted the old replay. Add no provider call.
Acceptance criteria:
- The new AC2 tests pass.
- `ctx.input.body` is no longer assigned from `issue_body_updated` in `resume.ts`, and the diff adds no provider or network call.
- The existing unit suite passes.
Scope: `packages/argonyx/src/engine/resume.ts`, `packages/argonyx/src/runs/manager.ts`, `packages/argonyx/src/runs/run-input.ts`, `packages/argonyx/test/**`

### document-resume-body
Depends on fix-body-replay. In the "Resume versus new run" section of `docs/runs.md`, state that a resumed run uses the issue body fetched at resume, so an edit made during the pause is used. State that it does not use the standardized body stored before the pause, and that intake does not run again. State that comments are the ones fetched at resume plus the human's approval comments.
Acceptance criteria:
- `docs/runs.md` has a statement that a resumed run uses the body fetched at resume.
- The statement also says which comments a resumed run uses.
Scope: `docs/runs.md`

### validate-change
Depends on document-resume-body. Verify the whole change against the plan and requirements: tests name AC2 and exercise a body edit during a pause, the fix removes the body replay, no provider call was added, the docs statement exists, and no unrelated code changed.
Acceptance criteria:
- Each requirement id (AC1 to AC3, SC1 to SC3, CN1, CN2) is confirmed met or reported as a finding.
- The report lists any added provider call (expected: none).
Scope: `packages/argonyx/**`, `docs/**`
