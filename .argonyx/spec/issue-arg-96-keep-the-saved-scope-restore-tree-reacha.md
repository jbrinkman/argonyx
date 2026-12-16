# Keep the saved scope-restore tree reachable until its pause resolves

## Goal
A scope-failure pause stores `restoreTree`, a tree hash that no Git ref points to, so `git gc` can prune it during a long pause and approval then fails with `restore_failed`. After this change the tree is pinned under a per-run ref while the pause lasts. The ref is deleted when the pause is approved or rejected, or when the run concludes.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A saved scope tree stays restorable after unreferenced objects are pruned. | git-ref-ops, engine-pin-unpin |
| AC2 | The ref is removed once the pause is approved, rejected, or the run concludes. | engine-pin-unpin |
| AC3 | The new `Git` operations pass the shared contract on both `FakeGit` and `nodeGit`. | git-ref-ops |
| SC1 | `Git` interface operations to point a ref at a tree and to delete that ref, implemented in `src/git/node-git.ts` and `FakeGit`. | git-ref-ops |
| SC2 | Shared `Git` contract: a case showing the ref keeps the tree restorable and that deleting the ref is accepted. | git-ref-ops |
| SC3 | Agent step and `resumeRun` pin the saved tree under a per-run ref when the pause records it and delete it on approve, reject or conclusion. | engine-pin-unpin |
| CN1 | All git goes through the `Git` interface, passed in by dependency injection. | git-ref-ops, engine-pin-unpin, final-validation |
| CN2 | Expected outcomes are returned as typed values and never thrown. | git-ref-ops, engine-pin-unpin |
| CN3 | Attempt and iteration limits do not change. | engine-pin-unpin, final-validation |

## Deferred work
none

## Design
- `Git` (`packages/argonyx/src/git/types.ts`) gains `pinTree(cwd, ref, tree): Promise<GitOutcome>` (one `update-ref <ref> <tree>`) and `unpinRef(cwd, ref): Promise<GitOutcome>` (one `update-ref -d <ref>`). Deleting a missing ref returns `ok: true`, so cleanup is idempotent. A refused update (for example a tree git does not have) returns `{ ok: false, error }`. `src/git/node-git.ts` stays a thin veneer. `FakeGit` (`test/support/fake-git.ts`) stores refs, refuses an unknown tree, and counts a pinned tree as reachable.
- Contract (`test/support/git-contract.ts`) is written against the interface only. Cases: (a) record a tree, pin it, drop unreachable objects, restore the tree successfully; the drop step is a hook each runner supplies (the integration runner prunes unreachable objects with real git, the FakeGit runner discards unpinned trees); (b) unpinning is accepted, also for a ref already gone; (c) pinning an unknown tree is refused as a value.
- `Worktree` (`src/plan/worktree.ts`) gains `pin(worktreePath, runId, tree)` and `unpin(worktreePath, runId)`, returning `DiscardResult`, built on the Git methods in `gitWorktree`. Ref name: `refs/argonyx/restore/<runId>`. The fake in `test/support/engine/fake-worktree.ts` is updated to match.
- Engine: `pauseAt` is synchronous and has other callers (`interpreter.ts`), so it stays unchanged. In `src/engine/agent-step.ts`, the two scope-failure pause sites (punch_out and attempts_exhausted) first call `worktree.pin` when `scopeFailed` is true and then call `pauseAt` with the same `restoreTree`. A refused pin does not change whether or how the run pauses (out of scope); it is returned as a value, is not thrown, and is reported through the run's notices. `resumeRun` unpins on rejection and, on approval, right after the restore whether it succeeded or failed. `conclude` unpins when the run ends success, failed or cancelled (not for a paused outcome). An unpin failure never changes the run outcome. Attempt and iteration logic is untouched. Refs left by a crashed run stay out of scope.

## Tasks
### git-ref-ops: Git operations, implementations and contract
Write the contract cases first from AC1 and AC3, see them fail, then add `pinTree` and `unpinRef` to `Git`, `nodeGit` and `FakeGit`.
Acceptance: contract cases (a) to (c) pass on FakeGit under `pnpm check` and on nodeGit under `pnpm test:integration`; `exec("git"`, `execFile("git"` and `spawn("git"` appear in `packages/argonyx/src` only in `src/git/node-git.ts`.
Scope: `packages/argonyx/src/git/**`, `packages/argonyx/test/support/**`, `packages/argonyx/test/git/**`, `packages/argonyx/test-integration/**`.

### engine-pin-unpin: Worktree methods and engine wiring
Tests first from AC2 and CN2: after approve, reject, and each conclusion (success, failed, cancelled) the fake Git holds no `refs/argonyx/restore/<runId>` ref; a refused pin and a refused unpin return as values. Then add `pin`/`unpin` to `Worktree`/`gitWorktree` and the fake worktree, pin in `agent-step.ts` before the scope-failure pauses, and unpin in `resumeRun` and `conclude`.
Acceptance: `pnpm --filter @argonyx/argonyx test engine` passes with a test per outcome asserting no restore ref remains; a unit test shows a refused ref update returned as a value; existing limit and scope-restore tests pass unchanged and the diff changes no limit value or logic.
Scope: `packages/argonyx/src/plan/worktree.ts`, `packages/argonyx/src/engine/**`, `packages/argonyx/test/engine/**`, `packages/argonyx/test/plan/**`, `packages/argonyx/test/support/engine/**`.
Depends on: git-ref-ops.

### final-validation: Validate the whole change
Read-only check against the requirements.
Acceptance: every AC, SC and CN above is met; each acceptance criterion has a named test; no limit logic changed; git is reached only through `Git`; no skipped tests; no hard-coded path separators in the diff.
Scope: `packages/argonyx/**`.
Depends on: engine-pin-unpin.
