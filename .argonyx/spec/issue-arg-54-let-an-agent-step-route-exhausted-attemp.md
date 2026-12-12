# Route exhausted agent-step attempts to a punch-out

Issue: #54 "Let an agent step route exhausted attempts to a punch-out instead of failing the run" (project alias `arg`).

## Goal

An agent step can name a punch-out in an optional `on_exhausted` key. When its attempts run out, the run pauses there instead of failing, and approval grants the step a fresh attempt budget. The built-in `issue-to-pr` workflow uses it on `standardize`.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | An agent step with `on_exhausted: <punch-out>` pauses at that punch-out when its attempts run out, instead of failing the run | schema-validation, engine-pause |
| AC2 | Approving that punch-out gives the step a fresh attempt budget | engine-pause |
| AC3 | An agent step without the key still fails the run as before, and a workflow naming an unknown punch-out is rejected at validation | schema-validation, engine-pause |
| AC4 | The built-in `issue-to-pr` workflow sets `on_exhausted` on at least its `standardize` step, naming an existing punch-out, with punch-out messages updated to match | builtin-workflow |
| AC5 | `docs/library.md` describes the new agent-step behavior instead of the current fail-the-run behavior | docs-update |
| SC1 | Agent step schema keys (`STEP_KEYS.agent`): accept an optional `on_exhausted: <punch-out>` key, and reject a workflow that names an unknown punch-out at validation | schema-validation |
| SC2 | Agent step execution and the interpreter: pause at the named punch-out when attempts run out, with the same fresh-budget-on-approval behavior as loops | engine-pause |
| SC3 | Built-in `issue-to-pr` workflow: use the key where a human can fix the cause (at least `standardize`), and update the punch-out messages | builtin-workflow |
| SC4 | `docs/library.md`: update to match the new behavior | docs-update |
| CN1 | Tests are written from these criteria first and seen failing for the stated reason | schema-validation, engine-pause, builtin-workflow, validate-change |

## Deferred work

none

## Design

Findings in the repository:
- `runAgentCore` in `packages/argonyx/src/engine/agent-step.ts` ends exhaustion (non-`once` path) with `failFlow("attempts_exhausted:<step>: ...")`. Its `punch_out` outcome already calls `pauseAt(...)`, which records a resume position keyed by the step path.
- Loops pause through `pauseAt`, and approval grants a fresh budget via the baseline mechanism in `src/engine/interpreter.ts`. A test confirms that approval of a pause raised at the step's own path grants fresh attempts.
- A loop returns a `stop` flow before it applies its own `on_exhausted`, so a paused agent step inside a loop propagates unchanged.
- `AgentStep` and `AgentStepSchema` in `src/definitions/schemas.ts` have no `onExhausted`. `checkOutcomeTarget` in `src/definitions/validate.ts` accepts `fail` or a declared punch-out. `reachedPunchOuts` in `src/definitions/workflow-security.ts` must count the new key.

Changes:
1. Schema: add optional `on_exhausted` to `AgentStepSchema` and `STEP_KEYS.agent`, optional `onExhausted` to `AgentStep`, and map it in `parseStep`. Validator: call `checkOutcomeTarget` for agent steps. Reachability: count it when not `fail`.
2. Engine: in the exhausted branch of `runAgentCore` (non-`once` path), when `onExhausted` is set and not `fail`, finish the step as exhausted, emit the `max_attempts` notice saying the run paused and approval grants a fresh budget, and return `pauseAt(...)`. Otherwise `failFlow` as before. Expected outcomes are returned, never thrown.
3. Workflow: set `on_exhausted: intake-failed` on `standardize`; rewrite the `intake-failed` message for the exhausted-attempts case.
4. Docs: replace the fail-the-run sentence in `docs/library.md` and describe `on_exhausted` on agent steps.

Stage criteria: no stage document changes; the engine stays deterministic and punch-outs remain the human recovery route.

## Tasks

### schema-validation
Description: Tests first, from AC1 and AC3. Then add `on_exhausted` to the agent schema, `STEP_KEYS.agent`, `AgentStep` and `parseStep`; validate with `checkOutcomeTarget`; count it in `reachedPunchOuts`.
Acceptance criteria:
- An agent step `on_exhausted` naming a declared punch-out passes validation.
- One naming an undeclared punch-out is rejected with the existing unknown-punch-out error.
- A punch-out named only by an agent `on_exhausted` is not reported unreachable.
- The new tests were seen failing before the change.
Scope: `packages/argonyx/src/definitions/**`, `packages/argonyx/test/definitions/**`

### engine-pause
Description: Tests first, from AC1, AC2 and AC3 (agent-step-exhausted-pauses, budget-grant, unchanged-failure). Then implement the pause in `runAgentCore`.
Acceptance criteria:
- With `on_exhausted: <punch-out>`, exhausted attempts leave the run paused at that punch-out, not failed.
- After approval the step runs a full fresh `max_attempts` before exhausting again.
- Without the key (or with `fail`), the run fails with `attempts_exhausted:<step>` as before.
- The same holds for an agent step inside a loop.
- The new tests were seen failing before the change.
Scope: `packages/argonyx/src/engine/**`, `packages/argonyx/test/engine/**`
Dependencies: schema-validation

### builtin-workflow
Description: Test first (built-in library passes definition validation and `standardize` carries `on_exhausted` naming a declared punch-out). Then set `on_exhausted: intake-failed` on `standardize` and update the punch-out messages.
Acceptance criteria:
- `standardize` in `workflow.yaml` has `on_exhausted` naming a punch-out declared in the workflow.
- The built-in workflow passes definition validation.
- The `intake-failed` message describes exhausted attempts and the human fix.
- The new test was seen failing before the change.
Scope: `packages/argonyx/library/workflows/issue-to-pr/**`, `packages/argonyx/test/**`
Dependencies: schema-validation, engine-pause

### docs-update
Description: Update `docs/library.md` to describe `on_exhausted` on agent steps and the `standardize` behavior.
Acceptance criteria:
- `docs/library.md` no longer says an exhausted agent step fails the run.
- It describes `on_exhausted` on agent steps, pausing at the punch-out, and a fresh budget on approval.
Scope: `docs/library.md`
Dependencies: builtin-workflow

### validate-change
Description: Read-only validation of the whole change against every requirement, including that tests were written first (CN1).
Acceptance criteria:
- Each of AC1 to AC5 and CN1 maps to a named test or file change.
- No change falls outside the issue scope, and no attempt or iteration limit changed.
- AGENTS.md conventions are followed (no thrown expected outcomes, node:path for paths, no skipped tests).
Scope: `packages/argonyx/**`, `docs/**`
Dependencies: schema-validation, engine-pause, builtin-workflow, docs-update

## Machine-readable plan

```argonyx-plan
tasks:
  - id: schema-validation
    agent: builder
    description: Write tests first, then add on_exhausted to the agent step schema, STEP_KEYS.agent, AgentStep and parseStep; validate it with checkOutcomeTarget; count it in reachedPunchOuts.
    dependencies: []
    acceptance_criteria:
      - An agent step on_exhausted naming a declared punch-out passes validation (AC1)
      - One naming an undeclared punch-out is rejected with the existing unknown-punch-out error (AC3)
      - A punch-out named only by an agent on_exhausted is not reported unreachable
    scope:
      - packages/argonyx/src/definitions
      - packages/argonyx/test/definitions
  - id: engine-pause
    agent: builder
    description: Write tests first, then pause at the on_exhausted punch-out in runAgentCore when attempts run out, with a fresh budget on approval.
    dependencies:
      - schema-validation
    acceptance_criteria:
      - With on_exhausted, exhausted attempts leave the run paused at that punch-out, not failed (AC1)
      - After approval the step runs a full fresh max_attempts before exhausting again (AC2)
      - Without the key, or with fail, the run fails with attempts_exhausted:<step> as before (AC3)
      - The same holds for an agent step inside a loop
    scope:
      - packages/argonyx/src/engine
      - packages/argonyx/test/engine
  - id: builtin-workflow
    agent: builder
    description: Write the test first, then set on_exhausted intake-failed on standardize and update the punch-out messages.
    dependencies:
      - schema-validation
      - engine-pause
    acceptance_criteria:
      - standardize has on_exhausted naming a punch-out declared in the workflow, and the built-in workflow passes definition validation (AC4)
      - The intake-failed message describes both causes and the human fix (AC4)
    scope:
      - packages/argonyx/library/workflows/issue-to-pr
      - packages/argonyx/test
  - id: docs-update
    agent: documenter
    description: Update docs/library.md to describe on_exhausted on agent steps and the standardize behavior.
    dependencies:
      - builtin-workflow
    acceptance_criteria:
      - docs/library.md no longer says an exhausted agent step fails the run (AC5)
      - It describes on_exhausted, the pause at the punch-out, and a fresh budget on approval (AC5)
    scope:
      - docs/library.md
  - id: validate-change
    agent: validator
    description: Read-only validation of the whole change against every requirement, including that tests were written first (CN1).
    dependencies:
      - schema-validation
      - engine-pause
      - builtin-workflow
      - docs-update
    acceptance_criteria:
      - Each of AC1 to AC5 and CN1 maps to a named test or file change
      - No change falls outside the issue scope, and no attempt or iteration limit changed
    scope:
      - packages/argonyx
      - docs
```

## Validation

Run from the repository root:

```
pnpm --filter @argonyx/argonyx test engine
pnpm --filter @argonyx/argonyx test definitions
pnpm --filter @argonyx/argonyx test library
pnpm build
pnpm check
```

The `engine` and `definitions` runs cover AC1 to AC3. The `library` run covers the built-in `issue-to-pr` workflow (AC4) and its consistency checks. `pnpm check` runs the format check, lint, typecheck and unit tests, and `docs/library.md` (AC5) is checked by review against the Design section. The integration suite is not part of this change.
