# Tell the architect the exact spec file name

## Goal
The architect receives the engine's spec file path (`.argonyx/spec/<ctx.specFileName>`) as a prompt input. A plan whose task scope or artifact names any other `.argonyx/spec/` file is rejected with a returned finding. A planning run then produces one spec file.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | The architect's task prompt contains the engine's spec file path. | prompt-input |
| AC2 | A plan whose task scope or artifact names another `.argonyx/spec/` file is rejected with typed feedback. | spec-file-rule |
| AC3 | A planning run produces one spec file for one issue. | handler-one-spec |
| SC1 | Architect task prompt inputs in `runPlanRound`: give the architect the exact spec file path. | prompt-input |
| SC2 | Plan rules: add a rule that rejects a task or artifact naming a different file under `.argonyx/spec/`. | spec-file-rule |
| SC3 | Tests for the prompt and the rule in `packages/argonyx/test/plan/`. | prompt-input, spec-file-rule |
| SC4 | Handler test using `FakeGit` in `packages/argonyx/test/plan/handler.test.ts`. | handler-one-spec |
| CN1 | Tests are written from the criteria first and seen failing. | prompt-input, spec-file-rule, handler-one-spec |
| CN2 | Expected outcomes are returned as typed values, never thrown. | spec-file-rule |

## Deferred work
none

## Design
- `runPlanRound` (`packages/argonyx/src/plan/handler.ts`) pushes an input `spec_file_path` with value `.argonyx/spec/${ctx.specFileName}` (forward slashes). It is not in `TRUSTED_INPUTS`, so it is wrapped like other inputs. `replan.ts` calls the same function, so replans get it too.
- `packages/argonyx/library/agents/architect/agent.md` gets a line telling the architect to use that exact path in the spec and tasks.
- `PlanRuleContext` in `rules.ts` gains a required `specFileName: string`. New exported `specFileRule(plan, artifact, specFileName)` returns findings prefixed `spec_file:`. It scans each task scope entry and the artifact for `.argonyx/spec/` followed by a path token (ending at whitespace, backtick, quote, `)`, `|` or `,`) after normalising backslashes. Any token other than `specFileName` gives one finding per distinct token, naming the offender and the expected path. It returns findings and never throws. `runPlanRules` appends it. Callers in `handler.ts` (line ~305) and `replan.ts` (line ~91) pass `ctx.specFileName`.
- Existing `runPlanRules` test calls (`test/plan/rules.test.ts`) pass the new field. Slug derivation is unchanged.

## Tasks

### prompt-input
Write the test first in `packages/argonyx/test/plan/`: a planning round gives the architect a prompt containing `.argonyx/spec/` plus the context's spec file name. Watch it fail because the input is missing. Then add the input and the architect prompt line.
- Acceptance: the test asserts the prompt contains `.argonyx/spec/issue-arg-1-x.md` (harness spec file name); it fails before the change and passes after; `architect/agent.md` mentions `spec_file_path`.
- Scope: `packages/argonyx/src/plan/handler.ts`, `packages/argonyx/library/agents/architect/agent.md`, `packages/argonyx/test/plan/**`.

### spec-file-rule
Write tests first in `test/plan/rules.test.ts`, then implement `specFileRule`, extend `PlanRuleContext`, wire it in `runPlanRules`, pass `ctx.specFileName` from `handler.ts` and `replan.ts`, and update existing test calls.
- Acceptance: tests show (a) a task scope naming another `.argonyx/spec/` file gives a finding starting `spec_file:`; (b) an artifact naming another spec file gives a finding; (c) the engine's own path in scope and artifact gives zero spec_file findings; (d) the call returns an array and does not throw. Tests fail before and pass after.
- Scope: `packages/argonyx/src/plan/rules.ts`, `packages/argonyx/src/plan/handler.ts`, `packages/argonyx/src/plan/replan.ts`, `packages/argonyx/test/plan/rules.test.ts`.

### handler-one-spec
Write a handler test with `FakeGit` in `test/plan/handler.test.ts`: an architect envelope naming a different spec file is rejected and the engine's file is the only one under `.argonyx/spec/`; an envelope naming the engine's file is accepted and yields exactly one spec file. Test first, seen failing.
- Acceptance: the test passes with a listing of `.argonyx/spec/` containing exactly one file, `ctx.specFileName`; it uses `FakeGit`, no real git.
- Scope: `packages/argonyx/test/plan/handler.test.ts`.

### validate-change
Read-only check of the whole change against AC1-AC3, CN1 and CN2.
- Acceptance: each criterion maps to a named test; the rule returns findings and never throws; no files outside the task scopes changed; slug derivation untouched.
- Scope: `packages/argonyx/**`.
