# Plan for existing tests that assert behavior an issue changes

## Goal
The architect puts every existing test that asserts behavior the issue changes into the implementing task's `scope`, and names those tests in the spec's Design. The plan reviewer fails a plan where such a test sits outside every task scope. This prevents the issue #57 failure, where `implement-tier-check` omitted `packages/argonyx/test/config/validate-config-repo.test.ts` and burned 3 attempts.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A spec exists that chooses one approach for the architect, states whether the plan reviewer checks it, and states which stage criteria it advances. | write-decision-spec |
| AC2 | For an issue whose criterion changes behavior asserted by an existing test, the architect's plan lists that test file in the implementing task's `scope`. | update-architect, validate-change |
| AC3 | The architect's instructions tell it to look for such tests and to name them in the spec's Design section. | update-architect |
| SC1 | Architect agent definition: decide and spec how the architect finds existing tests that assert changed behavior and includes them in the implementing task's scope, with a line in Design naming them. | update-architect, write-decision-spec |
| SC2 | Plan reviewer: decide and spec whether it checks this too, with a concrete finding when a changed behavior has an asserting test outside every task scope. | update-validator, write-decision-spec |
| SC3 | Spec file in `.argonyx/spec/` (new) recording both decisions and the stage criteria advanced. | write-decision-spec |
| CN1 | The engine stays deterministic: guidance is in the agent definition; judgment reaches the engine only as the plan's structured fields. | update-architect, update-validator, validate-change |
| CN2 | Changing a built-in agent keeps the definition's hashes and its eval records consistent. | update-architect, update-validator, validate-change |

## Deferred work
none

## Design
- Decision 1 (architect): one approach, search-by-changed-symbol. After reading the issue, the architect lists each changed behavior (command, function, exit code, message, setting) and searches the test trees (`packages/*/test`, `packages/*/test-integration`) with its grep and find tools for those names and literals. Each test file that asserts the old behavior goes into the scope of the task that implements the change. The spec's Design gets one line naming those test files and why they change. Only existing tests that must change are added; no test suite is run (out of scope).
- Decision 2 (plan reviewer): yes, the validator's plan-review mode checks it. It searches the test tree for each behavior the issue changes and returns "fail" with a finding naming the test file, the changed behavior, and the task whose scope must include it, when an asserting test lies outside every task scope. It also fails a plan whose Design does not name such tests when they exist. This is prompt guidance only; `src/plan/rules.ts` is not changed.
- Determinism: both changes are text in `packages/argonyx/library/agents/architect/agent.md` and `.../validator/agent.md`. No engine code reads free text; the result reaches the engine only as `scope` and the validator's pass or fail verdict.
- Hashes and evals: editing the agent files changes their `content_hash`; nothing is hand-edited. An architect eval rubric and a case for the issue #57 scenario are added under `packages/argonyx/library/agents/architect/evals/` (excluded from `content_hash`, included in `status_hash`). Library tests assert the new instructions are present.
- Stage criteria: advances the plan-quality and first-attempt-success goals; the builder confirms against `docs/maturity-model/README.md` and the stage documents it lists, and names the specific criteria in the spec file. A conflict with a stage document is reported, not worked around.
- Related: issue #52 (builder asks for wider scope) is separate and untouched.

## Tasks

### update-architect
Description: First add tests in `packages/argonyx/test/library/` that assert the architect prompt tells it to search the test tree for tests asserting changed behavior, to include them in the implementing task's scope, and to name them in the spec's Design; see them fail. Then add that instruction to the Task section of `packages/argonyx/library/agents/architect/agent.md` (after step 2), without changing the spec heading list or the result schema. Add `evals/rubric.md` and one case under `evals/cases/` for the issue #57 scenario (a criterion changes `validate` exit code and five existing tests in `test/config/validate-config-repo.test.ts` assert exit 0), expecting that test path in the implementing task's scope and a Design line naming it.
Acceptance criteria:
- The architect prompt contains an instruction to search the test directories for tests asserting changed behavior, to add them to the implementing task's scope, and to name them in the spec's Design.
- The prompt's spec headings and the result schema are unchanged.
- A library test names AC2 and AC3 and passes; it failed before the prompt edit.
- The eval case states the expected test path in the task scope.
- `pnpm check` passes.
Scope: packages/argonyx/library/agents/architect/**, packages/argonyx/test/library/**

### update-validator
Description: Extend the plan-review bullet in `packages/argonyx/library/agents/validator/agent.md`: the validator searches the test tree for tests asserting each behavior the issue changes and returns "fail" with a finding naming the test file, the changed behavior and the task whose scope must include it when such a test is outside every task scope. Add a library test (written first, seen failing) asserting the instruction is present. Change-validation mode stays unchanged.
Acceptance criteria:
- The validator's plan-review text contains the check and the finding content (test file, behavior, task).
- Change-validation text is unchanged.
- A library test for this instruction passes; it failed before the edit.
- `pnpm check` passes.
Scope: packages/argonyx/library/agents/validator/agent.md, packages/argonyx/test/library/**
Dependencies: update-architect

### write-decision-spec
Description: Create `.argonyx/spec/issue-arg-69-plan-existing-tests-for-changed-behavior.md` following the spec layout of other `issue-arg-*` files: header pointing to the issue, Goal, Scope Coverage, Design with both decisions above, and the stage criteria advanced, taken from `docs/maturity-model/README.md` and the stage documents it lists.
Acceptance criteria:
- The file exists in `.argonyx/spec/` and states the architect approach (search the test tree by changed symbol, add to scope, name in Design).
- It states that the plan reviewer checks it, with the finding content.
- It names at least one specific stage criterion from the maturity documents.
Scope: .argonyx/spec/issue-arg-69-plan-existing-tests-for-changed-behavior.md
Dependencies: update-validator

### validate-change
Description: Read-only check of the whole change against AC1 to AC3, SC1 to SC3, CN1 and CN2.
Acceptance criteria:
- The architect prompt carries the instruction and AC2's eval case names the test path in scope.
- The validator prompt carries the plan-review check.
- The diff contains no change under `packages/argonyx/src` and no engine code reading free text.
- The spec file names both decisions and stage criteria; gates (`pnpm check`) passed.
Scope: packages/argonyx/**, .argonyx/spec/**
Dependencies: write-decision-spec
