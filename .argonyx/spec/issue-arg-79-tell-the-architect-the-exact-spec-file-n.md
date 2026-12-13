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
- `runPlanRound` (`packages/argonyx/src/plan/handler.ts`) pushes an input `spec_file_path` with value `.argonyx/spec/${ctx.specFileName}` (forward slashes). `replan.ts` calls the same function, so replans get it too. This part is already in the worktree from the earlier attempt, with an architect `agent.md` line and a handler test. The builder verifies it and does not redo it.
- `PlanRuleContext` in `rules.ts` gains a required `specFileName: string`. New exported `specFileRule(plan, artifact, specFileName)` returns findings prefixed `spec_file:`. It scans each task scope entry and the artifact for `.argonyx/spec/` followed by a path token (ending at whitespace, backtick, quote, `)`, `|` or `,`) after normalising backslashes. Any token other than `specFileName` gives one finding per distinct token, naming the offender and the expected path. It returns findings and never throws. `runPlanRules` appends it. The callers in `handler.ts` and `replan.ts` pass `ctx.specFileName`.
- Existing `runPlanRules` test calls pass the new field. Slug derivation is unchanged.

## Tasks

### prompt-input
Verify the existing work: the `spec_file_path` input in `runPlanRound`, the `architect/agent.md` line, and the handler test asserting the prompt contains the path. Change nothing else. Do not touch `rules.ts` or `replan.ts`.
- Acceptance: a test asserts the prompt contains `.argonyx/spec/` plus the context's spec file name; `architect/agent.md` mentions `spec_file_path`.
- Scope: `packages/argonyx/src/plan/handler.ts`, `packages/argonyx/library/agents/architect/agent.md`, `packages/argonyx/test/plan/**`.

### spec-file-rule
Write tests first in `test/plan/rules.test.ts` and watch them fail. Then implement `specFileRule`, extend `PlanRuleContext`, wire it into `runPlanRules`, pass `ctx.specFileName` from `handler.ts` and `replan.ts`, and update existing test calls.
- Acceptance: (a) a task scope naming another `.argonyx/spec/` file gives a finding starting `spec_file:`; (b) an artifact naming another spec file gives a finding; (c) the engine's own path in scope and artifact gives zero spec_file findings; (d) the call returns an array and does not throw.
- Scope: `packages/argonyx/src/plan/rules.ts`, `packages/argonyx/src/plan/handler.ts`, `packages/argonyx/src/plan/replan.ts`, `packages/argonyx/test/plan/**`.

### handler-one-spec
Write a handler test with `FakeGit`: an envelope naming a different spec file is rejected, and one naming the engine's file is accepted and leaves exactly one file under `.argonyx/spec/`. Watch it fail first.
- Acceptance: after an accepted run, `.argonyx/spec/` holds exactly one file, `ctx.specFileName`; the test uses `FakeGit` and no real git.
- Scope: `packages/argonyx/test/plan/handler.test.ts`.

### validate-change
Read-only check of the whole change against AC1-AC3, CN1 and CN2.
- Acceptance: each criterion maps to a named test; the rule returns findings and never throws; slug derivation is untouched.
- Scope: `packages/argonyx/**`.
