# Plan for existing tests that assert behavior an issue changes

## Goal
The architect puts every existing test that asserts behavior the issue changes into the implementing task's scope and names it in the spec's Design. The plan reviewer fails a plan where such a test lies outside every task scope.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A spec exists that chooses one approach for the architect, states whether the plan reviewer checks it, and states which stage criteria it advances. | write-decision-spec, validate-change |
| AC2 | For an issue whose criterion changes behavior asserted by an existing test, the architect's plan lists that test file in the implementing task's `scope`. | update-architect, validate-change |
| AC3 | The architect's instructions tell it to look for such tests and to name them in the spec's Design section. | update-architect, validate-change |
| SC1 | Architect agent definition: decide and spec how the architect finds existing tests that assert behavior the issue changes and includes them in the implementing task's scope, with a line in the spec's Design naming them. | update-architect, write-decision-spec |
| SC2 | Plan reviewer: decide and spec whether it checks this too, with a concrete finding when a changed behavior has an asserting test outside every task scope. | update-validator, write-decision-spec |
| SC3 | Spec file in `.argonyx/spec/` (new) recording both decisions and the stage criteria advanced. | write-decision-spec, validate-change |
| CN1 | The engine stays deterministic: this guidance is in the agent definition, and judgment reaches the engine only as the plan's structured fields. | update-architect, update-validator, validate-change |
| CN2 | Changing a built-in agent keeps the definition's hashes and its eval records consistent. | update-architect, update-validator, validate-change |

## Deferred work
none

## Design
- update-architect, update-validator and write-decision-spec are complete; their builders reported that pnpm check passed.
- Decision 1 (architect): search the test trees by changed symbol, add asserting tests to the implementing task's scope, and name them in Design.
- Decision 2 (plan reviewer): the validator's plan-review mode checks the same thing and fails with a finding naming the test file, behavior and task.
- The remaining task is a read-only validation of readable content only. The validator has no command tool, so it does not run pnpm check; the gate runs outside the validator.
- Library definitions store no hashes, so hashes are computed from files and nothing is hand-edited.

## Tasks

### update-architect (complete)
Description: Library tests plus a new instruction in the architect agent.md, an eval rubric, and an eval case for the issue #57 scenario.
Acceptance criteria:
- The architect prompt instructs searching test directories, adding found tests to the implementing task's scope, and naming them in Design.
- Spec headings and result schema are unchanged.
- The eval case states the expected test path in the task scope.
Scope: packages/argonyx/library/agents/architect/**, packages/argonyx/test/library/**

### update-validator (complete)
Description: Extend the validator's plan-review text with the check and the finding content.
Acceptance criteria:
- Plan-review text contains the check and finding content (test file, behavior, task).
- Change-validation text is unchanged.
Scope: packages/argonyx/library/agents/validator/agent.md, packages/argonyx/test/library/**

### write-decision-spec (complete)
Description: Spec file recording both decisions and the stage criteria advanced.
Acceptance criteria:
- The file exists in .argonyx/spec/ and states both decisions and at least one stage criterion.
Scope: .argonyx/spec/issue-arg-69-plan-existing-tests-for-changed-behavior.md

### validate-change
Description: Read-only check of the change against AC1 to AC3, SC1 to SC3, CN1 and CN2, using file contents only. Do not run commands.
Acceptance criteria:
- The architect agent.md instructs searching test directories, adding found tests to the implementing task's scope, and naming them in Design; its spec headings are unchanged.
- The architect eval case names packages/argonyx/test/config/validate-config-repo.test.ts as expected in the task scope.
- The validator agent.md plan-review text carries the check and finding content (test file, behavior, task).
- The spec file names both decisions and at least one stage criterion.
- Library tests architect-existing-tests.test.ts and validator-existing-tests.test.ts exist and one names AC2 and AC3.
- No file under packages/argonyx/src was edited and no library or test file contains a hand-written hash value.
Scope: packages/argonyx/**, .argonyx/spec/**
