Issue: arg-99
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Show the plan's risk in the pull request description

## Goal

The pull request description built by `buildPrBody` states the plan's risk level, so a reviewer sees the architect's rating without the plan-approval pause.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | The pull request description states the plan's risk level. | add-risk-to-pr-body, pass-risk-from-plan-step, validate-change |
| SC1 | Add the plan's risk level to the pull request description. | add-risk-to-pr-body, pass-risk-from-plan-step |

## Deferred work

none

## Design

- The `Plan` type has no `risk` (`PlanSchema` in `packages/argonyx/src/plan/schemas.ts` has only summary, tasks, coverage, follow_ups). The risk lives on the architect envelope, and `packages/argonyx/src/plan/handler.ts:491` stores it as `risk` in the plan step's result. So `buildPrBody` receives risk as a separate input. The `risk` field and the schema stay unchanged.
- `packages/argonyx/src/actions/pr-body.ts`: add `risk?: "low" | "medium" | "high"` to `PrBodyInput` (optional, so a missing stored value renders nothing). When set, emit the line `Risk: <level>` right after the plan summary under `## Summary`, before `## Tasks`. The text still passes through `redact`. With `exactOptionalPropertyTypes`, the caller must omit the key rather than pass `undefined`.
- `packages/argonyx/src/actions/pull-request.ts` (`openPullRequestAction`): read `storedResult(deps.store, ctx.runId, stepId)?.risk` for the plan step already resolved as `stepId`. If it is exactly "low", "medium" or "high", pass it to `buildPrBody`. Otherwise omit it.
- Existing test `packages/argonyx/test/actions/pull-request.test.ts`: the body test (line 190) asserts sections with `toContain` and line membership, so it stays valid. Lines 113-140 assert which plan step the body reads, which is unchanged. Add one test there, with a stored plan step result carrying `risk`, asserting the opened PR body contains the risk line.
- New test `packages/argonyx/test/actions/pr-body.test.ts` calls `buildPrBody` directly for each of low, medium and high and asserts `Risk: <level>`. Write it first and watch it fail.
- Out of scope: removing the `risk` field, reshaping other comments.

## Validation

```sh
```

Verify: a unit test on `buildPrBody` asserts the risk text for each of low, medium and high.

## Tasks

1. add-risk-to-pr-body (builder): write the `pr-body.test.ts` test first, then add the optional `risk` input and the `Risk: <level>` line. Scope: `packages/argonyx/src/actions/pr-body.ts`, `packages/argonyx/test/actions/pr-body.test.ts`.
2. pass-risk-from-plan-step (builder, after 1): read the stored plan-step risk in `pull-request.ts`, check it is one of the 3 levels, and pass it to `buildPrBody`. Add the caller test in `pull-request.test.ts`. Scope: `packages/argonyx/src/actions/pull-request.ts`, `packages/argonyx/test/actions/pull-request.test.ts`.
3. validate-change (validator, after 2): read-only check against AC1 and the out-of-scope limits.

```argonyx-plan
summary: Add an optional risk input to buildPrBody that renders a Risk line, and
  pass the stored plan-step risk from the pull-request action.
tasks:
  - id: add-risk-to-pr-body
    agent: builder
    description: "Write a unit test in pr-body.test.ts first that calls buildPrBody
      with risk low, medium and high and asserts the body contains 'Risk:
      <level>'. Then add an optional risk ('low'|'medium'|'high') to PrBodyInput
      and emit 'Risk: <level>' after the plan summary under '## Summary' when
      set."
    dependencies: []
    acceptance_criteria:
      - "For each of low, medium and high, buildPrBody output contains the line
        'Risk: <level>' with that level"
      - When risk is not given, the body has no 'Risk:' line and other sections
        are unchanged
    scope:
      - packages/argonyx/src/actions/pr-body.ts
      - packages/argonyx/test/actions/pr-body.test.ts
  - id: pass-risk-from-plan-step
    agent: builder
    description: In openPullRequestAction, read the risk from the stored result of
      the resolved plan step (storedResult on stepId). If it is exactly low,
      medium or high, pass it to buildPrBody; otherwise omit the key. Add a test
      in pull-request.test.ts with a stored plan step result carrying risk,
      asserting the opened PR body contains the risk line.
    dependencies:
      - add-risk-to-pr-body
    acceptance_criteria:
      - "A PR opened after a plan step stored risk 'high' has a body containing
        'Risk: high'"
      - A stored risk outside low, medium, high produces no 'Risk:' line
      - Existing pull-request.test.ts assertions still hold
    scope:
      - packages/argonyx/src/actions/pull-request.ts
      - packages/argonyx/test/actions/pull-request.test.ts
  - id: validate-change
    agent: validator
    description: Read-only check of the change against AC1 and the out-of-scope limits.
    dependencies:
      - pass-risk-from-plan-step
    acceptance_criteria:
      - A test asserts the risk text for each of the 3 levels
      - PlanSchema and the risk field are unchanged and no other comment changed
    scope:
      - packages/argonyx/src/actions/pr-body.ts
      - packages/argonyx/src/actions/pull-request.ts
      - packages/argonyx/test/actions/pr-body.test.ts
      - packages/argonyx/test/actions/pull-request.test.ts
coverage:
  - requirement_id: AC1
    requirement: The pull request description states the plan's risk level.
    tasks:
      - add-risk-to-pr-body
      - pass-risk-from-plan-step
      - validate-change
  - requirement_id: SC1
    requirement: Add the plan's risk level to the pull request description.
    tasks:
      - add-risk-to-pr-body
      - pass-risk-from-plan-step
```
