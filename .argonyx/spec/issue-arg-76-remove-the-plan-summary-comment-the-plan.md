# Remove plan comment, plan-approval pause and PR link comment

## Goal

A normal `issue-to-pr` run posts no plan summary comment and no `Pull request: <url>` comment, and never pauses for plan risk. The blocked-plan path (`ask-questions` posts numbered questions, then the run pauses at `plan-needs-input`) is unchanged. Anything a reviewer should look at goes in the pull request description (`buildPrBody`).

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | A normal run of the built-in `issue-to-pr` workflow posts no comment of kind `plan_summary` and none of kind `pull_request`. | t1, t2 |
| AC2 | A plan the architect rates `high` risk does not pause the run, and the run goes on to build. | t1 |
| AC3 | The built-in library has no `announce-plan` step, no `approve-plan` step and no `plan-approval` punch-out. | t1 |
| AC4 | A blocked plan still posts the architect's numbered questions and pauses at `plan-needs-input`. | t1 |
| AC5 | The `pull_request` comment kind is gone: a workflow that still uses it is refused by the existing `unsupported_kind` failure when the action runs. The validation-time check is carried as follow-up `pr-validate`. | t2 |
| AC6 | Recovery of a run after a crash never opens a second pull request and never posts a duplicate comment. | t2, t4 |
| AC7 | The docs no longer mention the removed steps, punch-out or comment kind. | t3 |
| SC1 | `issue-to-pr` workflow (existing, built-in): remove the `announce-plan` step, the `approve-plan` step and the `plan-approval` punch-out, and remove the `post_comment: pull_request` action from `deliver`. | t1 |
| SC2 | `pull_request` comment kind (existing, `packages/argonyx/src/actions/comments.ts`): remove it from the comment action, its key and its tests. | t2 |
| SC3 | Docs (existing): update `docs/library.md` and `docs/actions.md` so they no longer describe the removed steps, the punch-out or the comment kind. | t3 |
| SC4 | Pull request description (`buildPrBody`): the plan summary and tasks stay there (unchanged, checked by t4). Showing the plan's risk is carried as follow-up `pr-risk`. | t4 |
| CN1 | Engine behaviour stays deterministic; only removals, no new logic. | t1, t2, t4 |
| CN2 | Every external write still goes through an intent row. | t2, t4 |
| CN3 | Operators' config-folder workflow copies are not rewritten; the spec states the outcome. | t1, t4 |
| CN4 | Name the exact maturity-model criteria and confirm no tested-punch-out criterion is weakened. | t1, t4 |

## Deferred work

none

## Design

Repository findings:

- `packages/argonyx/library/workflows/issue-to-pr/workflow.yaml` has `announce-plan` (`post_comment: plan_summary`), `approve-plan` (`if risk == 'high'`, `punch_out: plan-approval`), `post_comment: pull_request` in `deliver`, and the `plan-approval` entry in `punch_outs`. All four are deleted. `ask-questions`, `plan-questions` and `plan-needs-input` are untouched.
- `packages/argonyx/src/actions/comments.ts` lists `pull_request` in `WORKFLOW_COMMENT_KINDS`, builds it with key `comment:pull_request`, and has a `case "pull_request"`. These are deleted. With the kind out of the list, the existing guard returns `unsupported_kind`, so no branching is added. `plan_summary`, `follow_ups`, `intake_questions` and `failure` stay.
- `buildPrBody` already carries the plan summary and tasks and is not edited.
- Intent rows and the `argonyx-run:` marker lookup are not touched; the existing recovery tests must pass unchanged.

Follow-ups (not part of this change): `pr-risk` shows the plan's risk in the pull request description; `pr-validate` adds a validation-time check for unsupported comment kinds.

CN3 outcome (operator copies): copies are never rewritten. A copy that still has the `approve-plan` step and declares `plan-approval` in its own `punch_outs` keeps loading and working, because validation only requires a named punch-out to be declared in the same file. A copy that names `plan-approval` in a step but no longer declares it fails definition validation with the existing finding `punch-out "plan-approval" is not declared in punch_outs` (`definitions/validate.ts`). A copy that still uses `post_comment: pull_request` loads, and the action fails at run time with `unsupported_kind`. Tests cover the first two cases.

Stage criteria (`docs/maturity-model/`):

- `stage-4.md` section 3, Punch-Out Evidence: "Explicit human decision points where the workflow must stop for sign-off", "Actively tested: someone attempted to bypass and was blocked", "Clear separation of fail workflow vs punch to human", and "Punch-out points that exist on paper but were never tested do NOT qualify". Tested punch-outs that remain: `plan-needs-input` (existing blocked-architect integration test plus the new built-in-workflow test), `qa-replan`, and the rejected punch-out e2e test (`test/library/e2e.test.ts`). Removing `plan-approval` leaves these satisfying the criteria.
- `stage-5.md` line 62, "Punch-outs honored at the coordinator boundary (no auto-approve)": remaining punch-outs are still honored; no approval step remains to bypass.
- `stage-4.md` section 2, Guardrails ("must be automated"): plan risk review moves into the automated pull request review, which advances automation.

## Tasks

### t1: Remove the plan steps from the built-in workflow and update library tests
Description: In `workflow.yaml`, delete `announce-plan`, `approve-plan`, `post_comment: pull_request` from `deliver`, and the `plan-approval` punch-out. In `test/library/e2e.test.ts`, change the high-risk test to expect success, no `needs-human` marker and no `announce-plan` step, and drop the assertion that relied on the plan comment. In `test/library/consistency.test.ts`, assert none of the three ids exists. Add new tests, without editing existing ones, that: (a) load the built-in workflow with a blocked plan and assert `ask-questions` posts the numbered questions and the run pauses at `plan-needs-input`; (b) load a copy that keeps `plan-approval` declared and assert it loads; (c) load a copy that names `plan-approval` without declaring it and assert a finding naming the punch-out.
Acceptance criteria:
- The loaded built-in workflow has no step or punch-out with id `announce-plan`, `approve-plan` or `plan-approval`.
- A `high` risk plan run reaches success with no `needs-human` marker.
- The built-in blocked-plan test asserts the numbered questions comment and the pause at `plan-needs-input`.
- The copy tests assert the outcomes in the CN3 design paragraph.
- `[integration] a blocked architect routes the workflow to its punch-out` is unchanged.
Scope: `packages/argonyx/library/workflows/issue-to-pr/**`, `packages/argonyx/test/library/**`

### t2: Remove the pull_request comment kind and update action tests
Description: In `src/actions/comments.ts`, delete `pull_request` from `WORKFLOW_COMMENT_KINDS`, its builder and its switch case, adding no code. In `test/actions/markers-comments.test.ts`, delete the `pull_request` test and add a test that `post_comment` with kind `pull_request` returns `unsupported_kind`. In `test/actions/delivery.e2e.test.ts`, remove the `pull_request` comment from the workflow and expected posts, and assert the posted comments contain no plan summary and no `Pull request:` text.
Acceptance criteria:
- `comment:pull_request` and `Pull request:` do not appear in `packages/argonyx/src`.
- A registry test asserts a `pull_request` comment action returns `unsupported_kind`.
- The delivery e2e test asserts no `Pull request:` and no plan summary comment.
- Existing intent-row recovery tests and the `plan_summary` comment test are unchanged and pass.
- The diff under `packages/argonyx/src` has only deletions.
Scope: `packages/argonyx/src/actions/comments.ts`, `packages/argonyx/test/actions/**`

### t3: Update docs and add a docs check test
Description: In `docs/library.md`, remove the `announce-plan` row, the `approve-plan` row and the `plan-approval` punch-out row. In `docs/actions.md`, remove `post_comment: { kind: pull_request }` from the example and the `pull_request` kind row. Add a test that reads `docs/` and asserts none of `announce-plan`, `approve-plan`, `plan-approval` or the `pull_request` comment row appears. Build paths with `node:path`.
Acceptance criteria:
- A test over `docs/` finds zero matches for `announce-plan`, `approve-plan`, `plan-approval` and the `pull_request` comment kind row.
- `open_pull_request` references in the docs are kept.
Scope: `docs/library.md`, `docs/actions.md`, `packages/argonyx/test/docs/**`

### t4: Validate the whole change
Description: Read-only review of the full change against every requirement. Check that `src` changes are deletions only, `buildPrBody` is unchanged, the intent-row and `plan_summary` tests are unchanged, the spec's stage-criteria and CN3 statements match the tests, and no hard-coded path separators were added.
Acceptance criteria:
- Each AC, SC and CN has a named test or file change that satisfies it.
- No new branching or routing code in `packages/argonyx/src`.
- The result is a pass, or a list of findings with file paths.
Scope: `packages/argonyx/**`, `docs/**`
