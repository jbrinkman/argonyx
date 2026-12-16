# End the qa loop early when only a plan or spec change can fix it

## Goal
When final validation fails and the `fix` builder changed nothing, the next failing `validate` ends the `qa` loop at the `qa-replan` punch-out, and the punch-out message says the plan or spec needs to change. Failures a builder can fix keep their rounds up to `max_iterations`. This advances the maturity-model punch-out and deterministic-engine criteria: judgment stays in the agents and reaches the engine only as structured result fields.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | When a `fix` round changes no files and the next `validate` fails with the same findings, the run ends the loop and pauses at a punch-out that tells the reader the plan or spec needs to change, without running the remaining iterations. | engine-conditions, library-qa |
| AC2 | A qa failure that a builder can fix still gets its remaining rounds, up to `max_iterations`. | library-qa |
| AC3 | The validator's change validation instructions say when to return `replan` instead of `fail`, with the plan-or-spec-only case named. | library-qa |
| SC1 | `issue-to-pr` workflow (existing): make a qa failure that only a plan or spec change can fix end the loop at the `qa-replan` punch-out instead of repeating rounds. | engine-conditions, library-qa |
| SC2 | `validator` agent definition (existing): change validation instructions for when to return `replan`. | library-qa |
| SC3 | `builder` agent definition (existing): as the spec's chosen mechanism requires (for example a structured "no change" result field on `fix`). | library-qa |
| SC4 | `docs/library.md` (existing): describe the behavior. | docs-update |
| CN1 | The engine routes only on structured result fields. No engine code compares finding text. | engine-conditions, library-qa, final-validation |
| CN2 | Tests are written from these criteria first and seen failing for the stated reason. | engine-conditions, library-qa, final-validation |

## Deferred work
none

## Design
Mechanism chosen: both. The validator returns `replan` when every remaining finding can only be fixed by changing the plan or spec (the existing `qa-needs-redesign` step pauses at `qa-replan`). The `fix` builder result also gets an optional boolean `no_change`, set true when it changed no files. The workflow routes on it.

Repository facts: conditions are a single `steps.<id>.result.<field> <op> <literal>` comparison (`packages/argonyx/src/definitions/conditions.ts`). They are evaluated over the run's results map (`src/engine/run-state.ts`, `evaluateIf`), and a missing result makes the condition false. Definition validation rejects a reference to a step that does not come earlier (`src/definitions/validate.ts`, `condition_later_step`). The qa loop needs "validate failed now AND the previous fix changed nothing", so two minimal engine extensions are needed:
1. `if` accepts a string or a list of condition strings, all of which must hold. Each item keeps the existing single-comparison form.
2. Inside a loop body, a condition may reference a later step of the same loop. It reads that step's result from the previous iteration, and is false when there is none.

Workflow `qa` loop: `validate`; `qa-needs-redesign` (unchanged); new `qa-stalled` with `if` listing `steps.validate.result.status == 'fail'` and `steps.fix.result.no_change == true`, and `punch_out: qa-replan`; `fix` (unchanged). `qa-stalled` sits before `fix`, so the loop ends after the second validation with no further builder run. A builder that changed files leaves `no_change` false or absent, so rounds continue. The `qa-replan` message is reworded to say the plan or spec needs to change. `max_iterations` and `qa-failed` are untouched. No engine code reads finding text.

Builder instructions: in fix mode, set `no_change: true` and explain in `artifact` when the findings need a plan or spec change (for example a file under `.argonyx/spec/`), and never edit the spec. Validator instructions: return `replan` when every remaining finding concerns plan or spec text, or the criteria cannot be met by any code change in scope; return `fail` only when a builder can fix it.

## Tasks

### engine-conditions
Description: Test first, then implement the two condition extensions (list-form `if` with AND, and a loop-body reference to a later step of the same loop reading the previous iteration's result) in definition validation, the condition evaluator, and the engine's `if` evaluation.
Acceptance criteria:
- Unit tests show a list `if` runs the step only when all items hold, and does not run it when any item is false or its step has no result.
- Unit tests show a later-step reference inside the same loop is accepted by definition validation, is false on iteration 1, and reads the previous iteration's result afterwards.
- A later-step reference outside the loop body, or to a step in another loop, is still rejected by definition validation (tested).
- The existing single-string `if` form and its tests pass unchanged.
- No code compares finding text; conditions read only result fields.
Scope: packages/argonyx/src/definitions/**, packages/argonyx/src/engine/**, packages/argonyx/test/definitions/**, packages/argonyx/test/engine/**

### library-qa
Description: Test first, then edit the library: add optional boolean `no_change` to the builder result schema and instructions, update the validator's change validation instructions, add the `qa-stalled` step and reword the `qa-replan` message in `issue-to-pr`.
Acceptance criteria:
- An engine test with scripted agents (validator fails twice with the same findings, builder returns `no_change: true`) asserts the loop ends after the second validation, `fix` ran once, and the run pauses at the `qa-replan` punch-out (AC1).
- An engine test with a validator that fails, then passes after a builder change, asserts the loop completes with no pause (AC2).
- A library test reads the validator definition and asserts its change validation text names when to return `replan` instead of `fail`, including the plan-or-spec-only case (AC3).
- A library test asserts the builder result schema declares `no_change` as a boolean and the qa-replan message mentions the plan or spec.
- The library consistency tests and definition validation pass for the changed workflow.
Scope: packages/argonyx/library/workflows/issue-to-pr/**, packages/argonyx/library/agents/builder/**, packages/argonyx/library/agents/validator/**, packages/argonyx/test/library/**, packages/argonyx/test/engine/**

### docs-update
Description: Describe the behavior: the qa loop row and the `qa-replan` punch-out row in `docs/library.md`, the builder `no_change` field, the list-form `if` and the loop later-step reference in `docs/definitions.md`, and the evaluation rule in `docs/engine.md` where conditions are described.
Acceptance criteria:
- `docs/library.md` states that a failing validation after a no-change fix round pauses at `qa-replan` without further rounds, and that fixable failures still use up to 3 rounds.
- `docs/library.md` lists `no_change` in the builder result row and updates the `qa-replan` row.
- `docs/definitions.md` documents the list-form `if` (all must hold) and the previous-iteration read of a later loop step.
Scope: docs/library.md, docs/definitions.md, docs/engine.md

### final-validation
Description: Read-only check of the whole change against every requirement and the project rules.
Acceptance criteria:
- Every criterion AC1 to AC3 maps to a named passing test.
- The diff shows detection by result fields only, with no finding-text comparison in engine code.
- The diff stays inside each task's scope, `max_iterations` and the `qa-failed` pause are unchanged, and the docs match the behavior.
Scope: packages/argonyx/**, docs/**
