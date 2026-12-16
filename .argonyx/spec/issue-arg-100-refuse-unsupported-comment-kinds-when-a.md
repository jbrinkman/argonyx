Issue: arg-100
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Refuse unsupported comment kinds when a workflow is validated

## Goal

A workflow naming a `post_comment` kind the comment action does not support (for example `pull_request`) fails definition validation with a finding that names the kind, instead of loading cleanly and failing at run time with `unsupported_kind`.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Validating a workflow that uses `post_comment: { kind: pull_request }` returns a finding naming the kind. | fix-comment-kind-validation, validate-change |
| SC1 | Add a validation finding for a `post_comment` kind that the comment action does not support. | fix-comment-kind-validation, validate-change |
| SC2 | Update `manager.test.ts` and `rig.ts` so the two `[run-end]` tests use a supported kind plus a marker argument to make the fake action throw. Their assertions (`engine_error` and the redacted message) stay unchanged. | fix-comment-kind-validation, validate-change |

## Deferred work

none

## Design

Existing behavior: `checkRetiredKind` in `packages/argonyx/src/definitions/validate.ts` is called for step `actions` and for `on_failure.actions`. It reports `retired_comment_kind` only for kinds in `RETIRED_COMMENT_KINDS` (`plan_summary`). The supported kinds are `WORKFLOW_COMMENT_KINDS` in `packages/argonyx/src/actions/comments.ts`: plan_questions, follow_ups, intake_questions, failure, text. That file imports from `validate.ts`, so importing back would be circular. Move the `WORKFLOW_COMMENT_KINDS` constant to `packages/argonyx/src/definitions/known-names.ts`, which `validate.ts` already imports. `comments.ts` imports it and re-exports it under the same name. The set of supported kinds does not change.

Validation change:
- At both call sites, add an error with code `unsupported_comment_kind` when `args.kind` is a string that is neither retired nor in the supported list.
- The message names the kind and lists the supported kinds.
- Retired kinds keep only their existing `retired_comment_kind` finding, because the existing tests expect exactly one finding mentioning `plan_summary`.
- A non-string or missing kind is not asked for by the issue, so leave it alone.

Existing tests that must change with the code:
- `packages/argonyx/test/runs/manager.test.ts`, test "[run-end] an engine exception finishes the run failed with engine_error and a redacted message": asserts `engine_error` and the redacted message. Its workflow changes to `post_comment: { kind: text, marker: explode }`. Assertions stay unchanged.
- `packages/argonyx/test/runs/manager.test.ts`, test "[run-end] when the engine error cannot be recorded, the run is abandoned...": asserts abandonment. Same workflow change, assertions unchanged.
- `packages/argonyx/test/runs/rig.ts`: the fake `post_comment` throws when `args.kind === "explode"`. Change it to throw when `args.marker === "explode"`.
- `packages/argonyx/test/runs/manager.test.ts`, `PLAN_FAILED_FLOW`: uses `post_comment: { kind: seed }` with the action overridden by the test. The new validation would reject it, so change `seed` to the supported kind `text`. This is a side effect of the validation, not a scope change.
- `packages/argonyx/test/definitions/validate.test.ts`: the existing `plan_summary` tests assert exactly one finding and must still pass. Add the AC1 test, one for `on_failure`, and one showing supported kinds produce no finding.
- `packages/argonyx/test/actions/markers-comments.test.ts` (kind `pull_request` at about line 233) calls the action directly, not through validation, so it is unaffected.
- `packages/argonyx/test/docs/removed-steps.test.ts` only scans docs for `kind: pull_request`, so it is unaffected.

The built-in workflow `packages/argonyx/library/workflows/issue-to-pr/workflow.yaml` uses only supported kinds (intake_questions, plan_questions, follow_ups, failure).

## Validation

```
pnpm check
```

A unit test on definition validation asserts the finding for `post_comment: { kind: pull_request }`.

## Tasks

### fix-comment-kind-validation (builder)

Write the failing validation tests first. Then add the `unsupported_comment_kind` finding as described in Design, move `WORKFLOW_COMMENT_KINDS` to `known-names.ts` and re-export it from `comments.ts`. Update `rig.ts` and the two `[run-end]` tests, and change the `seed` kind in `PLAN_FAILED_FLOW`.

Acceptance criteria:
- Validating a workflow with `post_comment: { kind: pull_request }` returns exactly 1 error with code `unsupported_comment_kind` whose message contains `pull_request`.
- The same finding is returned for a kind in `on_failure.actions`.
- A workflow with kind `plan_summary` still returns exactly 1 error mentioning `plan_summary`, and it names `plan_questions`.
- Each of the 5 supported kinds produces no `unsupported_comment_kind` finding.
- Both `[run-end]` tests use `kind: text` with `marker: explode`, their assertions on `engine_error` and the redacted message are unchanged, and they pass.
- `pnpm check` passes.

Scope:
- packages/argonyx/src/definitions/validate.ts
- packages/argonyx/src/definitions/known-names.ts
- packages/argonyx/src/actions/comments.ts
- packages/argonyx/test/definitions/validate.test.ts
- packages/argonyx/test/runs/manager.test.ts
- packages/argonyx/test/runs/rig.ts

### validate-change (validator)

Read-only check of the whole change against the acceptance criteria.

Acceptance criteria:
- Every acceptance criterion of `fix-comment-kind-validation` is met.
- The set of supported comment kinds is unchanged.
- No files outside the builder scope were changed.

Scope:
- .argonyx/spec/issue-arg-100-refuse-unsupported-comment-kinds-when-a.md

```argonyx-plan
summary: One builder task adds the unsupported-kind validation finding and fixes
  the dependent tests; a validator then checks the whole change.
tasks:
  - id: fix-comment-kind-validation
    agent: builder
    description: "Add an unsupported_comment_kind validation error for post_comment
      kinds outside WORKFLOW_COMMENT_KINDS (skipping retired kinds, which keep
      their own finding), for both step actions and on_failure actions. Move
      WORKFLOW_COMMENT_KINDS to known-names.ts and re-export it from comments.ts
      to avoid a circular import. Update rig.ts so the fake post_comment throws
      on args.marker === 'explode'. Change the two [run-end] tests in
      manager.test.ts to use kind: text with marker: explode, and change the
      PLAN_FAILED_FLOW seed kind to text. Write the validation unit tests
      first."
    dependencies: []
    acceptance_criteria:
      - Validating a workflow with post_comment kind pull_request returns
        exactly 1 error with code unsupported_comment_kind whose message
        contains pull_request
      - The same finding is returned for a kind in on_failure.actions
      - A plan_summary workflow still returns exactly 1 error mentioning
        plan_summary and naming plan_questions
      - Each of the 5 supported kinds produces no unsupported_comment_kind
        finding
      - Both [run-end] tests use kind text with marker explode, keep unchanged
        assertions on engine_error and the redacted message, and pass
      - pnpm check passes
    scope:
      - packages/argonyx/src/definitions/validate.ts
      - packages/argonyx/src/definitions/known-names.ts
      - packages/argonyx/src/actions/comments.ts
      - packages/argonyx/test/definitions/validate.test.ts
      - packages/argonyx/test/runs/manager.test.ts
      - packages/argonyx/test/runs/rig.ts
  - id: validate-change
    agent: validator
    description: Read-only verification of the whole change against the spec and
      acceptance criteria.
    dependencies:
      - fix-comment-kind-validation
    acceptance_criteria:
      - Every acceptance criterion of fix-comment-kind-validation is met
      - The set of supported comment kinds is unchanged
      - No files outside the builder scope were changed
    scope:
      - .argonyx/spec/issue-arg-100-refuse-unsupported-comment-kinds-when-a.md
coverage:
  - requirement_id: AC1
    requirement: "Validating a workflow that uses `post_comment: { kind:
      pull_request }` returns a finding naming the kind."
    tasks:
      - fix-comment-kind-validation
      - validate-change
  - requirement_id: SC1
    requirement: Add a validation finding for a `post_comment` kind that the comment
      action does not support.
    tasks:
      - fix-comment-kind-validation
      - validate-change
  - requirement_id: SC2
    requirement: Update `manager.test.ts` and `rig.ts` so the two `[run-end]` tests
      use a supported kind plus a marker argument to make the fake action throw.
      Their assertions (`engine_error` and the redacted message) stay unchanged.
    tasks:
      - fix-comment-kind-validation
      - validate-change
```
