# Restore the worktree when an agent step resumes after a scope failure

## Goal

When an agent step's scope guard fails and the step pauses at a punch-out, approving the pause restores the worktree to its state before the step's first attempt. The step then runs from a clean baseline with a full fresh attempt budget. This is the resume-in-place case AGENTS.md allows. A person should not have to clean the worktree for the system to be correct.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | After a scope failure and a punch-out approval, the worktree equals its pre-step state before the next attempt starts. | engine-restore |
| AC2 | A no-edit retry after that approval does not commit the earlier out-of-scope file. | engine-restore |
| AC3 | A pause that did not come from a scope failure resumes with no restore, and human edits are left untouched. | engine-restore |
| AC4 | The new `Git` operation passes the shared contract on both `FakeGit` and `nodeGit`. | git-restore |
| SC1 | Agent step execution: on a pause after a scope-guard failure, approval restores the pre-first-attempt state, discarding the step's changes, then runs with a full fresh attempt budget. | engine-restore |
| SC2 | `resumeRun`: restore only for a pause that came from a scope failure. | engine-restore |
| SC3 | `Git` interface: new restore operation implemented in `node-git.ts`, reached through `Git`. | git-restore |
| SC4 | `FakeGit` supports the new operation. | git-restore |
| SC5 | Shared `Git` contract has a case for the new operation. | git-restore |
| CN1 | All git goes through the `Git` interface, injected. | git-restore, engine-restore, validate |
| CN2 | Expected outcomes are typed values, never thrown. | git-restore, engine-restore, validate |
| CN3 | No change to attempt or iteration limits. | engine-restore, validate |
| CN4 | Tests are written from the criteria first and seen failing. | git-restore, engine-restore |

## Deferred work

none

## Design

Repository facts. `WorktreeSnapshot` (`src/gates/snapshot.ts`) holds only the head and content hashes, so it cannot restore content. `worktreeFingerprint` (`src/plan/checkpoint.ts`) already builds a tree of HEAD plus all changes and new files in a temporary index (ignored files excluded) and writes it with `writeTree`. That tree is a restorable pre-step state. `pauseAt` (`src/engine/agent-step.ts`) stores `detail.resume` in the `paused` event. `rebuildFromStore` (`src/engine/resume.ts`) parses that detail, and `resumeRun` (`src/engine/interpreter.ts`) consumes it.

1. **Git op.** Add `restoreTree(cwd, tree): Promise<GitOutcome>` to `Git` (`src/git/types.ts`). `node-git.ts` runs one command, `read-tree --reset -u <tree>`, and stays a thin veneer. A refused restore returns `{ ok: false, error }`.
2. **Worktree.** Add `restore(worktreePath, tree): Promise<DiscardResult>` to `Worktree` and `gitWorktree` (`src/plan/worktree.ts`). It calls `git.clean` to remove untracked files, then `restoreTree`. Untracked files that existed before the step are in the tree and are recreated. Ignored files are kept. Either refusal returns `{ ok: false, error }`.
3. **Capture.** In `runAgentCore`, when the step's expanded guards include `scope`, take `deps.worktree.fingerprint` once at step start, before the first attempt. A failed fingerprint fails the step with a typed reason.
4. **Scope-failure tracking.** `applyGuards` (`src/engine/guards.ts`) reports which guard produced a `retry` or `punch_out`. `agent-step.ts` records that the `scope` guard failed in any attempt of this step run. When the step then pauses (`on_exhausted`, or a guard punch-out such as `pause_on_replan`), the captured tree goes into `detail.resume.restoreTree`. With no scope failure the field is absent.
5. **Resume.** `rebuildFromStore` returns `restoreTree` when present. `resumeRun`, on approval only, calls `deps.worktree.restore` before the walk and before `budget_granted`. A refused restore concludes the run as failed with a typed reason. Rejection never restores. The attempt budget is granted by the existing `budget_granted` path, unchanged.
6. **Limits.** No attempt or iteration limit value or logic changes.

Stage criteria: this advances the stage documents' requirement that a run is correct without manual worktree cleanup. The builder must confirm the exact criteria in `docs/maturity-model/` and name them in the PR.

## Tasks

### git-restore
Description: Write the contract case first and see it fail. The case seeds tracked edits, a new untracked file, and a pre-existing untracked file, then restores a tree. It asserts that the content equals the tree and that a bad tree is returned as `{ ok: false }`. Then add `restoreTree` to `Git`, `nodeGit`, and `FakeGit`. Add `Worktree.restore` and `gitWorktree.restore`, with a unit test over `FakeGit` that shows a refused restore returned as a value.
Acceptance criteria:
- `restoreTree` is on `Git`. The shared contract has a case that passes on `FakeGit` in the unit suite and on `nodeGit` in the integration suite.
- A refused restore on `FakeGit` and in `Worktree.restore` returns `{ ok: false, error }` and does not throw.
- `exec`, `execFile` and `spawn` of `git` appear only in `src/git/node-git.ts`.
Scope: packages/argonyx/src/git/**, packages/argonyx/src/plan/worktree.ts, packages/argonyx/test/**, packages/argonyx/test-integration/**

### engine-restore
Description: Dependency: git-restore. Write the engine tests first and see them fail for the stated reason. Test 1 seeds an out-of-scope file with `FakeGit`, exhausts attempts, approves, and asserts the file is gone before the retry (AC1). Test 2 shows a no-edit retry commits only in-scope paths (AC2). Test 3 shows a pause not caused by a scope failure resumes with no restore call and leaves human edits untouched (AC3). Test 4 shows a refused restore fails the run as a typed outcome. Then implement design items 3 to 5.
Acceptance criteria:
- Each of AC1, AC2 and AC3 has a named engine test that passes.
- A rejected resolution does not call restore.
- The diff changes no attempt or iteration limit value or logic, and the existing limit tests pass unchanged.
- A refused restore concludes the run as failed with a reason string. Nothing is thrown.
Scope: packages/argonyx/src/engine/**, packages/argonyx/test/**

### validate
Description: Dependencies: git-restore, engine-restore. Read-only check of the whole change against every requirement in the Scope Coverage table.
Acceptance criteria:
- Each requirement AC1 to AC4, SC1 to SC5 and CN1 to CN4 maps to code and a named test.
- No attempt or iteration limit changed.
- No `git` process spawn exists outside `src/git/node-git.ts`.
- No skipped tests, no hard-coded path separators, and no shell commands in the plan.
Scope: packages/argonyx/**
