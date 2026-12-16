# End the qa loop early when only a plan or spec change can fix it

## Goal
When final validation fails and the `fix` builder changed nothing, the next failing `validate` ends the `qa` loop at the `qa-replan` punch-out, and the punch-out message says the plan or spec needs to change. Failures a builder can fix keep their rounds up to `max_iterations`. This advances the deterministic-engine and punch-out criteria: judgment stays in the agents and reaches the engine only as structured result fields.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | When a `fix` round changes no files and the next `validate` fails with the same findings, the run ends the loop and pauses at a punch-out that tells the reader the plan or spec needs to change, without running the remaining iterations. | engine-conditions, library-qa |
| AC2 | A qa failure that a builder can fix still gets its remaining rounds, up to `max_iterations`. | library-qa |
| AC3 | The validator's change validation instructions say when to return `replan` instead of `fail`, with the plan-or-spec-only case named. | library-qa |
| SC1 | `issue-to-pr` workflow (existing): make a qa failure that only a plan or spec change can fix end the loop at the `qa-replan` punch-out instead of repeating rounds. | engine-conditions, library-qa |
| SC2 | `validator` agent definition (existing): change validation instructions for when to return `replan`. | library-qa |
| SC3 | `builder` agent definition (existing): a structured "no change" result field on `fix`. | library-qa |
| SC4 | `docs/library.md` (existing): describe the behavior. | docs-update |
| CN1 | The engine routes only on structured result fields. No engine code compares finding text. | engine-conditions, library-qa, final-validation |
| CN2 | Tests are written from these criteria first and seen failing for the stated reason. | engine-conditions, library-qa, final-validation |

## Deferred work
none

## Design
Mechanism: both. The validator returns `replan` when every remaining finding concerns plan or spec text (existing `qa-needs-redesign` pauses at `qa-replan`). The `fix` builder result gets an optional boolean `no_change`, true when it changed no files. The workflow routes on it.

Conditions are a single `steps.<id>.result.<field> <op> <literal>` comparison (`packages/argonyx/src/definitions/conditions.ts`), evaluated in `src/engine/run-state.ts`. Two minimal engine extensions:
1. `if` accepts a string or a non-empty list of condition strings, all of which must hold.
2. Inside a loop body, a condition may reference a later step of the same loop; it reads that step's result from the previous iteration and is false when there is none.

The `if` type widens to `string | string[]`, so `packages/argonyx/test/library/consistency.test.ts` (which passes `s.if` to `parseCondition`) must be updated to handle the list form (via `conditionList`), or typecheck fails. This file is added to the engine-conditions scope.

Workflow `qa` loop: `validate`; `qa-needs-redesign` (unchanged); new `qa-stalled` with `if` [`steps.validate.result.status == 'fail'`, `steps.fix.result.no_change == true`] and `punch_out: qa-replan`; `fix`. `max_iterations` and `qa-failed` are untouched. The `qa-replan` message says the plan or spec needs to change.

Known limitation: a loop step skipped in one iteration keeps its earlier result, as earlier-step reads already do.

## Tasks

### engine-conditions
Test first, then implement list-form `if` (AND) and the loop later-step reference in definition validation, evaluator, and engine; update `test/library/consistency.test.ts` so it handles list-form `if`.
Acceptance criteria:
- Tests show a list `if` runs the step only when all items hold, and not when any item is false or has no result.
- Tests show a later-step reference inside the same loop is accepted, false on iteration 1, and reads the previous iteration's result afterwards.
- A later-step reference outside the loop body or to a step in another loop is still rejected (tested).
- Existing single-string `if` tests pass unchanged; the package typechecks including `test/library/consistency.test.ts`.
- No code compares finding text.
Scope: packages/argonyx/src/definitions/**, packages/argonyx/src/engine/**, packages/argonyx/test/definitions/**, packages/argonyx/test/engine/**, packages/argonyx/test/library/consistency.test.ts

### library-qa
Test first, then add `no_change` to the builder result schema and fix-mode instructions, update validator replan instructions, add `qa-stalled`, reword `qa-replan`.
Acceptance criteria:
- Engine test: validator fails twice with the same findings, builder returns `no_change: true`; loop ends after the second validation, `fix` ran once, run pauses at `qa-replan` (AC1).
- Engine test: validator fails then passes after a builder change; loop completes with no pause (AC2).
- Library test asserts the validator's change validation text names when to return `replan` instead of `fail`, including the plan-or-spec-only case (AC3).
- Library test asserts the builder schema declares `no_change` as boolean and the qa-replan message mentions plan or spec.
- Library consistency tests and definition validation pass; `max_iterations` and `qa-failed` unchanged.
Scope: packages/argonyx/library/workflows/issue-to-pr/**, packages/argonyx/library/agents/builder/**, packages/argonyx/library/agents/validator/**, packages/argonyx/test/library/**, packages/argonyx/test/engine/**

### docs-update
Describe the behavior in `docs/library.md`, `docs/definitions.md`, `docs/engine.md`.
Acceptance criteria:
- `docs/library.md` states a failing validation after a no-change fix round pauses at `qa-replan` without further rounds, and fixable failures still use up to 3 rounds.
- `docs/library.md` lists `no_change` in the builder result row and updates the `qa-replan` row.
- `docs/definitions.md` documents list-form `if` (all must hold) and the previous-iteration read of a later loop step.
Scope: docs/library.md, docs/definitions.md, docs/engine.md

### final-validation
Read-only check of the whole change.
Acceptance criteria:
- AC1 to AC3 each map to a named passing test.
- The diff shows detection by result fields only.
- The diff stays in each task's scope, `max_iterations` and `qa-failed` are unchanged, and the docs match the behavior.
Scope: packages/argonyx/**, docs/**
