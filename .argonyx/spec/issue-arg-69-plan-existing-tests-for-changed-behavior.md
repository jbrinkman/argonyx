# Plan for existing tests that assert behavior an issue changes

Issue: arg #69
project_id: the registered id of project alias `arg` (generated at registration, not written in this spec)
alias: arg

## Goal

The architect puts every existing test that asserts behavior the issue changes into the scope of the task that implements the change, and names those tests in the spec's Design. The plan reviewer fails a plan where such a test lies outside every task scope. This prevents the issue #57 failure: `implement-tier-check` omitted `packages/argonyx/test/config/validate-config-repo.test.ts`, its gate failed on five tests that asserted the old exit 0, and the task used all 3 attempts before a replan added the file.

Stage criteria advanced (`docs/maturity-model/README.md` and the stage documents it lists):
- Stage 3, Prompt Design, Load-Bearing Principle: "≥90% of instructions must be load-bearing, meaning each instruction serves at least one evaluation criterion". The new architect instruction serves the scope criterion (AC2 eval case) and the reviewer check serves the same criterion.
- Stage 3, Evaluation: "Substantive quality checks, not window dressing" and "Clear pass/fail thresholds or scoring rubrics". The architect gets an eval case for the issue #57 scenario with an expected test path, and `evals/rubric.md` states the pass condition.
- Stage 3, Iteration & Evolution: "Each iteration documents: baseline scores, hypothesis, change made, measured results". The issue #57 run (`1fa8b8ef`, task `implement-tier-check`, attempts 1 to 3) is the recorded baseline for this change.
- Stage 4, Guardrails: "Adversarial review agents that challenge prior step outputs". The plan reviewer challenges the architect's plan against the repository's tests before execution starts.
- Stage 4, Guardrails: "Guardrails sit **between** steps, not inside them". The check runs at plan review, between planning and execution.

Stage 5 is aspirational per the ruling in `docs/maturity-model/README.md` and is not a binding criterion for this change. No conflict with Stages 3 or 4 was found.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A spec exists that chooses one approach for the architect, states whether the plan reviewer checks it, and states which stage criteria it advances. | write-decision-spec |
| AC2 | For an issue whose criterion changes behavior asserted by an existing test, the architect's plan lists that test file in the implementing task's `scope`. | update-architect, validate-change |
| AC3 | The architect's instructions tell it to look for such tests and to name them in the spec's Design section. | update-architect, validate-change |
| SC1 | Architect agent definition: decide and spec how the architect finds existing tests that assert changed behavior and includes them in the implementing task's scope, with a line in Design naming them. | update-architect, write-decision-spec |
| SC2 | Plan reviewer: decide and spec whether it checks this too, with a concrete finding when a changed behavior has an asserting test outside every task scope. | update-validator, write-decision-spec |
| SC3 | Spec file in `.argonyx/spec/` (new) recording both decisions and the stage criteria advanced. | write-decision-spec |
| CN1 | The engine stays deterministic: guidance is in the agent definition; judgment reaches the engine only as the plan's structured fields. | update-architect, update-validator, validate-change |
| CN2 | Changing a built-in agent keeps the definition's hashes and its eval records consistent. | update-architect, update-validator, validate-change |

## Deferred work
none

## Design

Decision 1, architect: search by changed symbol. This is the approach chosen.
- After reading the issue, the architect lists each behavior the issue changes: a command, function, exit code, message, or setting.
- For each one it searches the test trees (`packages/*/test` and `packages/*/test-integration`) with grep and find for the name and its literal strings.
- Each existing test file that asserts the old behavior goes into the scope of the task that makes the change, not only into a task that runs the tests.
- The spec's Design names each such file with one line saying which behavior it asserts.
- Only tests that must change are added. The architect does not run the test suite during planning.
- Implemented in `packages/argonyx/library/agents/architect/agent.md`, Task step 2a.

Decision 2, plan reviewer: yes, it checks this.
- The validator's plan-review mode searches the test trees for each behavior the issue changes, using the same symbol and literal search.
- When an asserting test file lies outside every task scope, it returns `fail`. Its finding names the test file, the changed behavior, and the task whose scope must include it.
- It also fails a plan whose Design does not name such tests when they exist.
- This is prompt guidance only. The result reaches the engine only as `scope` and the validator's pass or fail verdict. `src/plan/rules.ts` is not changed.
- Implemented in the plan-review bullet of `packages/argonyx/library/agents/validator/agent.md`. The change-validation bullet is unchanged.

Determinism: both changes are text in agent definitions. No engine code reads free text.

Hashes and evals: editing the agent files changes their `content_hash`, and nothing is hand-edited. An architect eval rubric and a case for the issue #57 scenario are added under `packages/argonyx/library/agents/architect/evals/`. Evals are excluded from `content_hash` and included in `status_hash`. The case expects `packages/argonyx/test/config/validate-config-repo.test.ts` in the implementing task's scope and a Design line naming it. Library tests assert that the new instructions are present.

Related: issue #52 (builder asks for a wider scope) is separate and untouched.

## Tasks

### update-architect
Description: Add library tests first and see them fail. Add the search-by-changed-symbol instruction to the architect's Task section, add the rubric and the issue #57 eval case, and keep the spec headings and result schema unchanged.
Acceptance criteria:
- The architect prompt tells it to search the test directories for tests asserting changed behavior, add them to the implementing task's scope, and name them in the spec's Design.
- Spec headings and the result schema are unchanged.
- A library test names AC2 and AC3 and passes; it failed before the prompt edit.
- The eval case states the expected test path in the task scope.
- `pnpm check` passes.
Scope: packages/argonyx/library/agents/architect/**, packages/argonyx/test/library/**

### update-validator
Description: Extend the plan-review bullet of the validator with the existing-test check and its finding content. Add a library test first and see it fail. Change-validation mode is unchanged.
Acceptance criteria:
- The plan-review text contains the check and the finding content (test file, behavior, task).
- Change-validation text is unchanged.
- A library test for this instruction passes; it failed before the edit.
- `pnpm check` passes.
Scope: packages/argonyx/library/agents/validator/agent.md, packages/argonyx/test/library/**
Dependencies: update-architect

### write-decision-spec
Description: Write this spec file with the layout of other `issue-arg-*` specs, recording both decisions and the stage criteria advanced.
Acceptance criteria:
- The file exists in `.argonyx/spec/` and states the architect approach (search the test tree by changed symbol, add to scope, name in Design).
- It states that the plan reviewer checks it, with the finding content.
- It names at least one specific stage criterion from the maturity documents.
Scope: .argonyx/spec/issue-arg-69-plan-existing-tests-for-changed-behavior.md
Dependencies: update-validator

### validate-change
Description: Read-only check of the whole change against AC1 to AC3, SC1 to SC3, CN1 and CN2.
Acceptance criteria:
- The architect prompt carries the instruction, and the AC2 eval case names the test path in scope.
- The validator prompt carries the plan-review check.
- The diff contains no change under `packages/argonyx/src` and no engine code reading free text.
- The spec file names both decisions and the stage criteria; `pnpm check` passed.
Scope: packages/argonyx/**, .argonyx/spec/**
Dependencies: write-decision-spec
