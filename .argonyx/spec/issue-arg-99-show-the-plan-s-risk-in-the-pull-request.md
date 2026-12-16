Issue: arg-99
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Show the plan's risk in the pull request description

## Goal

The pull request description built by `buildPrBody` states the plan's risk level, so a reviewer sees the architect's rating without the plan-approval pause.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | The pull request description states the plan's risk level. | add-risk-to-pr-body, validate-change |
| SC1 | Add the plan's risk level to the pull request description. | add-risk-to-pr-body |

## Deferred work

none

## Design

- `packages/argonyx/src/actions/pr-body.ts`: `buildPrBody` already receives `input.plan` (type `Plan`, whose `risk` is "low" | "medium" | "high", `packages/argonyx/src/plan/schemas.ts:50`). Add a line `Risk: <level>` directly after the plan summary under `## Summary`, before `## Tasks`. No change to `PrBodyInput` or to the caller `packages/argonyx/src/actions/pull-request.ts`. The text still passes through `redact`.
- Existing test `packages/argonyx/test/actions/pull-request.test.ts` (body has Summary, Tasks, Acceptance, Validation and the closing line) asserts the other sections with `toContain` and line membership, so it stays valid and needs no change.
- New test `packages/argonyx/test/actions/pr-body.test.ts` calls `buildPrBody` directly with a plan for each of low, medium and high and asserts the risk text. Write it first and watch it fail.
- Out of scope: removing the `risk` field, reshaping other comments.

## Validation

```sh
```

Verify: a unit test on `buildPrBody` asserts the risk text for each of low, medium and high.

## Tasks

1. add-risk-to-pr-body (builder): write the unit test first, then add the risk line in `buildPrBody`. Acceptance: for each of low, medium and high the returned body contains `Risk: <level>`; other sections are unchanged. Scope: `packages/argonyx/src/actions/pr-body.ts`, `packages/argonyx/test/actions/pr-body.test.ts`.
2. validate-change (validator): read-only check of the change against AC1. Acceptance: the test covers all three levels; no other comment or schema changed.

```argonyx-plan
summary: Add a risk line to buildPrBody and test it for low, medium and high.
tasks:
  - id: add-risk-to-pr-body
    agent: builder
    description: "Write a unit test in pr-body.test.ts first that calls buildPrBody
      with plans of risk low, medium and high and asserts the body contains
      'Risk: <level>'. Then add that line after the plan summary under '##
      Summary' in buildPrBody."
    dependencies: []
    acceptance_criteria:
      - "For each of low, medium and high, buildPrBody output contains the line
        'Risk: <level>' with that level"
      - Other body sections are unchanged and the existing pull-request.test.ts
        assertions still hold
    scope:
      - packages/argonyx/src/actions/pr-body.ts
      - packages/argonyx/test/actions/pr-body.test.ts
  - id: validate-change
    agent: validator
    description: Read-only check of the change against AC1 and the out-of-scope limits.
    dependencies:
      - add-risk-to-pr-body
    acceptance_criteria:
      - A test asserts the risk text for each of the 3 levels
      - No schema change and no other comment changed
    scope:
      - packages/argonyx/src/actions/pr-body.ts
      - packages/argonyx/test/actions/pr-body.test.ts
coverage:
  - requirement_id: AC1
    requirement: The pull request description states the plan's risk level.
    tasks:
      - add-risk-to-pr-body
      - validate-change
  - requirement_id: SC1
    requirement: Add the plan's risk level to the pull request description.
    tasks:
      - add-risk-to-pr-body
```
