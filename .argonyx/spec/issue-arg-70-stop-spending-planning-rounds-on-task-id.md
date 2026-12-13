# Stop spending planning rounds on task id format and the coverage table

## Goal
Remove two avoidable planning rejections: task ids that do not match the plan schema pattern, and a Scope Coverage table that disagrees with `plan.coverage`. The architect is told the id format up front, and the engine renders the table from `plan.coverage`, so the table can never cause a rejection.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | The architect's instructions state the task id pattern and give an example id. | architect-id-format |
| AC2 | A plan whose `coverage` is valid is never rejected because of the Scope Coverage table. | render-coverage-table |
| AC3 | A plan with an invalid `coverage` (a missing requirement id, a repeated id, or an unknown task) is still rejected with a finding that names the id. | render-coverage-table |
| AC4 | The spec file written from an accepted plan contains a Scope Coverage table with one row per `coverage` entry. | render-coverage-table |
| SC1 | Architect agent instructions: state the task id format, with an example. | architect-id-format |
| SC2 | Scope Coverage table handling in the plan module: decide and spec how the table stops being a second copy the model must keep in step. | render-coverage-table |
| SC3 | Plan `coverage` validation: keep it as it is (every requirement id exactly once, known task ids). | render-coverage-table, validate-change |
| CN1 | Tests are written from these criteria first and seen failing for the stated reason. | render-coverage-table, architect-id-format |
| CN2 | Changing a built-in agent keeps the definition's hashes consistent. | architect-id-format, validate-change |

## Deferred work
none

## Design
Decision: the engine renders the table from `plan.coverage` (the recommended option). A lenient comparison would leave the model maintaining a second copy, so it is rejected.

- Add a pure function in `packages/argonyx/src/plan/` (in `spec-file.ts` or a new module exported from `index.ts`). It takes the spec artifact and `plan.coverage` and returns the spec with the `## Scope Coverage` section body replaced by a table with columns `#`, `Requirement`, `Delivered by`. It writes one row per coverage entry, in coverage order. Pipes in the requirement text are escaped, newlines become spaces, and the task ids are joined by `, `.
- If the artifact has no `## Scope Coverage` heading, the function inserts the section before `## Deferred work`, otherwise before `## Design`, otherwise at the end. Other sections stay unchanged.
- Apply it once, where an `ok` envelope is accepted or validated (`handler.ts`: `accept` writes `envelope.artifact` and records `specText`). The rules, the reviewer, the written file and the stored plan revision must all see the same rendered text. The builder finds the point that precedes the rules and the reviewer.
- Remove `tableMatchesCoverageRule` and its entry in `runPlanRules` (`rules.ts`), plus helpers only it used (`tableRows`, `splitRow`). `sectionText` stays because `deferredNoneRule` uses it. The `table_matches_coverage` tests in `test/plan/rules.test.ts` are replaced by tests of the new behavior.
- `coverageFindings` in `coverage.ts` is unchanged. It still rejects a missing id, a repeated id and an unknown task, and names the id.
- The architect's `agent.md` states that task ids match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, gives an example such as `add-render-step` and a counter-example such as `T1`, and says the engine renders the Scope Coverage table from `plan.coverage`. The `## Scope Coverage` heading stays in the required heading list.
- Definition hashes are computed from the files at runtime (`src/definitions/hash.ts`), so editing `agent.md` stays consistent as long as `pnpm check` passes.

Stage criteria: advances the deterministic-engine principle, because the engine produces the derived artifact instead of relying on model consistency.

## Tasks

### render-coverage-table (builder)
Write tests first from AC2, AC3 and AC4 and see them fail for the stated reason. Then implement the render function, apply it where the envelope is accepted, and remove `tableMatchesCoverageRule`, its list entry and its obsolete tests. Tests: (AC2) a valid plan whose artifact table is wrong, missing, or has an extra or duplicate row gives no table finding. (AC3) coverage with a missing id, a repeated id and an unknown task each still fails with a finding naming the id. (AC4) the spec file written by `accept` has one table row per coverage entry, including a requirement containing a pipe.
Acceptance criteria:
- A test for each of AC2, AC3 and AC4 exists, its name cites the criterion, and it was seen failing before the implementation.
- `tableMatchesCoverageRule` and `table_matches_coverage` no longer appear in `packages/argonyx/src`.
- The written spec has exactly as many rows under `## Scope Coverage` as `plan.coverage` has entries.
- The unit tests under `packages/argonyx/test/plan` pass.
Scope: packages/argonyx/src/plan/**, packages/argonyx/test/plan/**

### architect-id-format (builder)
Edit the architect instructions to state the task id pattern with an example and a counter-example, and to say the engine renders the Scope Coverage table. Do not change the front matter result schema. Write first a named test for AC1 that reads the built-in architect definition and asserts the pattern and an id matching it are present.
Acceptance criteria:
- `packages/argonyx/library/agents/architect/agent.md` contains the pattern `^[a-z][a-z0-9]*(-[a-z0-9]+)*$` and at least one example id that matches it.
- A named test for AC1 exists and failed before the edit.
- `pnpm check` passes with the edited built-in.
Scope: packages/argonyx/library/agents/architect/**, packages/argonyx/test/**

### validate-change (validator)
Read-only review of the whole change against the issue's criteria and constraints.
Acceptance criteria:
- Each of AC1 to AC4, SC1 to SC3, CN1 and CN2 is confirmed against the code and tests, or a finding names the gap.
- `coverage.ts` has no behavior change, and no test is skipped.
Scope: packages/argonyx/**
