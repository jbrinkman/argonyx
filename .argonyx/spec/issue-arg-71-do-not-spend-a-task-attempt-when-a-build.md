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
- `commitAccepted` (`packages/argonyx/src/gates/commit.ts`) already returns `reason: "no_message"` before any add or commit, and `invalid_message` for a message that fails `validateCommitMessage`. It is unchanged. The engine-facing `CommitResult` failure variant (`packages/argonyx/src/engine/types.ts`, line 18) carries only `feedback`. Add an optional `reason` field of the same string union to it. `src/guards/engine-deps.ts` already forwards the richer value, so no change is needed there.
- In `src/engine/agent-step.ts` (around line 346), when `deps.commitAccepted` fails with reason `no_message` and no correction has yet run in this attempt, make exactly one correction call through `deps.runAgent`, inside the same attempt (same step row, same recording hooks, same model, prompt and signal). The correction spec has read-only tools (read, grep, find, ls), so the worktree cannot change. Its `resultSchema` requires `commit_message`. Its task text says the work is complete and asks only for the Conventional Commit message. Guards are not re-run. Then call `commitAccepted` again with the returned message.
- Outcomes:
  - A valid message commits and the attempt succeeds. No attempt is consumed.
  - A correction that returns no message, or a status other than `completed`, makes the attempt retry with "set commit_message in your result" (AC2).
  - An invalid message, on the first call or after the correction, retries with the validator findings as before (AC3). An invalid first message triggers no correction.
  - An aborted signal cancels the step.
  - A `commit_failed` result is unchanged.
  - The engine never supplies a message (CN1).
- A result schema cannot know whether files changed (a `blocked` or `replan` result changes none), so `commit_message` stays optional in the builder and documenter schemas. Their instructions are rewritten to say it is required whenever the worktree has changes, that a missing one triggers one correction request, and that omitting it again fails the attempt.
- Tests go in `packages/argonyx/test/gates/` so the `gates` filter in the Verify lines finds them. They use `FakeGit` and a fake `runAgent`, and run no real git.

## Tasks
### engine-change
Add the optional `reason` to the engine `CommitResult` failure variant. Implement the single correction run and re-commit in `agent-step.ts`. Write the tests first, from the acceptance criteria.
Acceptance criteria:
- A test named for AC1 shows that a result with changes and no message causes exactly one extra `runAgent` call. That call has tools limited to read, grep, find and ls, and a schema requiring `commit_message`. The step then commits and completes with the attempt count unchanged.
- A test named for AC2 shows that a correction returning no message, or a non-completed status, retries the attempt with the exact feedback "set commit_message in your result".
- A test named for AC3 shows that an invalid message retries with the validator findings and makes 0 correction calls.
- A test shows that no commit is made unless the agent supplied a message (CN1).
- Tests use `FakeGit` and no real git (CN2).

Scope: `packages/argonyx/src/engine/agent-step.ts`, `packages/argonyx/src/engine/types.ts`, `packages/argonyx/test/gates/**`, `packages/argonyx/test/engine/agent-step.test.ts`

### agent-definitions
In the builder and documenter definitions, keep `commit_message` optional in the schema. Reword the instructions to say it is required whenever files changed, that a missing one triggers one correction request, and that omitting it again fails the attempt. Make the schema comments and the instructions consistent.
Acceptance criteria:
- `builder/agent.md` and `documenter/agent.md` each state the same rule: required when the worktree has changes, optional for `blocked` and `replan` results.
- Each file mentions the single correction request and the failed attempt when the message is still missing.
- No other part of either file changes.

Dependencies: engine-change
Scope: `packages/argonyx/library/agents/builder/agent.md`, `packages/argonyx/library/agents/documenter/agent.md`

### validate-change
Read-only check of the whole change against the acceptance criteria.
Acceptance criteria:
- AC1 to AC3 and CN1 each have a named test, and the tests pass as written.
- No test spawns git, and the diff contains no engine-written commit message.
- `validateCommitMessage` and `commitAccepted` behavior are unchanged.
- The agent definitions match the design.

Dependencies: engine-change, agent-definitions
Scope: `packages/argonyx/**`
