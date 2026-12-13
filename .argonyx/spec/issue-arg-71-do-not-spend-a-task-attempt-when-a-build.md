# Recover a missing commit_message without spending an attempt

## Goal
When an otherwise accepted attempt has changed files but no `commit_message`, the engine asks the agent once for the message inside the same attempt. The attempt is consumed only if the correction still yields no valid message. The message always comes from the agent as a structured result field. The engine never writes one.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A result that reports changed files and has no `commit_message` does not consume an attempt, and the agent is asked for the message. | engine-change |
| AC2 | If the agent still returns no valid message after the correction, the attempt fails with the feedback "set commit_message in your result", the same as today. | engine-change |
| AC3 | An invalid message (one that fails `validateCommitMessage`) behaves as before. | engine-change |
| SC1 | `commitAccepted` and its handling in the agent step (`packages/argonyx/src/gates/commit.ts`, `packages/argonyx/src/engine/agent-step.ts`): decide and spec how a missing `commit_message` on an otherwise accepted attempt is recovered without consuming the attempt. | engine-change |
| SC2 | Builder agent definition (`packages/argonyx/library/agents/builder/agent.md`): make the schema and instructions agree on when `commit_message` is required. | agent-definitions |
| SC3 | Documenter agent definition (`packages/argonyx/library/agents/documenter/agent.md`): make the schema and instructions agree on when `commit_message` is required. | agent-definitions |
| CN1 | No commit is made without a message from the agent. Reason: the engine is deterministic and judgment reaches it only as structured result fields (AGENTS.md). | engine-change, validate-change |
| CN2 | Tests use `FakeGit` and the injected process runner, and run no real git. Reason: unit tests must be hermetic (AGENTS.md). | engine-change, validate-change |

## Deferred work
none

## Design
- `commitAccepted` is unchanged. The engine `CommitResult` failure variant gains an optional `reason`.
- In `agent-step.ts`, a `no_message` failure triggers one read-only correction call through `runAgent` in the same attempt. It requires `commit_message` in its schema, guards are not re-run, and `commitAccepted` is called again with the returned message.
- A missing message or non-completed correction retries with "set commit_message in your result". An invalid message retries with the validator findings and makes no correction. The engine never supplies a message.
- `commit_message` stays optional in the builder and documenter schemas. Their instructions state the rule.
- Engine-change and agent-definitions are already completed. The remaining work is validation. The validator has read-only tools and cannot run tests, so it judges by reading the code and the tests. The builder reported the engine-change test run (150 tests passing in the gates and engine filters). That run is the evidence of passing.

## Tasks
### engine-change (completed)
Optional `reason` on `CommitResult`, one correction call in `agent-step.ts`, tests in `packages/argonyx/test/gates/commit-correction.test.ts`.
Acceptance criteria: as previously stated, for AC1 to AC3, CN1 and CN2.
Scope: `packages/argonyx/src/engine/agent-step.ts`, `packages/argonyx/src/engine/types.ts`, `packages/argonyx/test/gates/**`, `packages/argonyx/test/engine/agent-step.test.ts`

### agent-definitions (completed)
Instructions in the builder and documenter definitions state the rule.
Scope: `packages/argonyx/library/agents/builder/agent.md`, `packages/argonyx/library/agents/documenter/agent.md`

### validate-change
Read-only review by reading files. Do not require test-run output.
Acceptance criteria:
- Named tests exist for AC1, AC2, AC3 and CN1, and by reading them their assertions match the criteria.
- By reading, no test spawns git, and no code path writes a commit message in the engine.
- `commitAccepted` and `validateCommitMessage` are unchanged.
- The builder and documenter definitions match the design.
Dependencies: engine-change, agent-definitions
Scope: `packages/argonyx/**`
