Issue: arg-46
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Fix Windows failure to stop aborted setup command on shutdown

## Goal
After `RunManager.shutdown` aborts a run in setup, the command and its descendants are gone before `runProcess` resolves, so worktree cleanup does not race a live process. Remove the Windows skip from the shutdown-during-setup test.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | After `RunManager.shutdown` aborts a run that is in a setup command, the command and its descendants are no longer running on Windows | fix-kill-tree, validate-change |
| AC2 | The shutdown-during-setup test passes on the Windows jobs of Node 24 and Node 26, repeatedly | fix-kill-tree, remove-windows-skip, validate-change |
| AC3 | The test settles well inside the grace period on Windows | fix-kill-tree, validate-change |
| AC4 | The `skipIf(process.platform === "win32")` added to that test in PR #44 is removed | remove-windows-skip |
| AC5 | A test covers the cause on its own, without depending on the run lifecycle | add-abort-descendant-test |
| AC6 | Behavior is unchanged on macOS and Linux | fix-kill-tree, validate-change |
| SC1 | Find why the setup command is not stopped, or not stopped in time, when `shutdown` aborts a run during setup on Windows (`runProcess` / `killTree` in `packages/argonyx/src/gates/process.ts`) | fix-kill-tree |
| SC2 | Fix the cause, in `runProcess` or `killTree` if that is where it is, so an aborted gate or setup command and its descendants are gone before the run's cleanup removes the worktree | fix-kill-tree |
| SC3 | Remove the Windows skip from `packages/argonyx/test/runs/cancel-shutdown.test.ts` | remove-windows-skip |
| SC4 | Confirm the test is stable on the Windows jobs of both Node versions | remove-windows-skip, validate-change |
| CN1 | Process arguments stay arrays and no outer shell is added. Reason: stated by the requester. | fix-kill-tree, validate-change |
| CN2 | The fix is covered by an automated test that runs unattended in CI, with no skipped tests left behind. Reason: `AGENTS.md` forbids skipped tests. | add-abort-descendant-test, remove-windows-skip, validate-change |
| CN3 | Gates and setup commands still run with a timeout and a kill on expiry, as today. Reason: existing gate runner behavior must be kept. | fix-kill-tree, validate-change |

## Deferred work
none

## Design
Finding (from `packages/argonyx/src/gates/process.ts`): on Windows `killTree` spawns `taskkill /pid <pid> /T /F` and returns without waiting. `finish` (called on `exit`/`close`) calls `killTree` again and immediately resolves. So `runProcess` can resolve, and the run can remove the worktree, while taskkill is still running or descendants are still alive. Once the parent shell has exited, `taskkill /T` by parent pid can no longer find its children, so the kill must be issued while the parent is alive and awaited. The cause is a hypothesis from CI logs, and the builder must confirm it against the code.

Fix: `killTree` returns a `Promise<void>` on Windows. It resolves when the taskkill process exits or errors, with a bounded wait (5000 ms) so it cannot hang. On POSIX it stays synchronous with unchanged behavior. `stop` records the pending kill promise. When `timedOut`, `aborted` or `drained`, `finish` awaits the pending and final kill promises before calling `resolve`. Arguments stay arrays, there is no outer shell, and the timeout and escalation kill are unchanged.

Tests:
- `packages/argonyx/test/runs/cancel-shutdown.test.ts`: the shutdown-during-setup test (about line 164) asserts the run is interrupted with reason shutdown and that the worktree is gone. Remove its `skipIf`.
- `packages/argonyx/test-integration/gates.test.ts`: the existing `[gate-runner:real]` tests assert drain behavior and the timeout kill of SIGTERM-ignoring descendants. They must keep passing. Add a new test that aborts (through an AbortSignal) a long-running command that spawns a descendant, then checks both pids are gone when `runProcess` resolves. It goes here because AGENTS.md says real process-kill behavior is tested in `test-integration/gates.test.ts` and unit tests must not touch real processes. The issue's Verify line says `pnpm test gates`. That conflicts with AGENTS.md, so the builder uses the integration suite and the validator reports the discrepancy. Check that `.github/workflows/integration.yml` path filters cover `process.ts` changes on Windows. Report this, and change the workflow only if needed.
- No unit test under `packages/argonyx/test/gates` references `runProcess` or `killTree` (searched), so none change.

## Validation
```
pnpm check
pnpm test:integration
```
Run the CI workflow at least five times on the branch and see `test (windows-latest, 24)` and `test (windows-latest, 26)` pass each time.
Read the Windows job log and see the shutdown-during-setup test take a few seconds, not close to 5000 ms.
Grep `packages/argonyx/test/runs/cancel-shutdown.test.ts` for `skipIf` and find none.

## Tasks
1. add-abort-descendant-test: add the integration test first (TDD).
2. fix-kill-tree: make the Windows kill awaited in process.ts.
3. remove-windows-skip: remove skipIf in cancel-shutdown.test.ts.
4. validate-change: read-only validation.

```argonyx-plan
summary: Await taskkill before runProcess resolves, add an integration test for
  descendant kill on abort, remove the Windows skip.
tasks:
  - id: add-abort-descendant-test
    agent: builder
    description: Add a [gate-runner:real] integration test in
      test-integration/gates.test.ts that starts a long-running command with a
      descendant through runProcess, aborts it with an AbortSignal, and asserts
      both the command and the descendant pids are not running when runProcess
      resolves. It must work on Windows, macOS and Linux, and leave no skipped
      tests.
    dependencies: []
    acceptance_criteria:
      - A named test aborts a long-running command and checks its descendants
        are gone
      - The test has no skip, skipIf or todo
      - The test uses array arguments and no outer shell
    scope:
      - packages/argonyx/test-integration/gates.test.ts
  - id: fix-kill-tree
    agent: builder
    description: In process.ts make killTree return a promise on Windows that
      resolves when taskkill exits or errors, bounded to 5000 ms. Keep POSIX
      behavior synchronous and unchanged. Make stop and finish await pending
      kills before resolving when timedOut, aborted or drained.
    dependencies:
      - add-abort-descendant-test
    acceptance_criteria:
      - runProcess on Windows resolves only after taskkill has exited or the
        5000 ms bound has elapsed
      - POSIX kill behavior is unchanged
      - Arguments remain arrays, no outer shell is added, and the timeout and
        escalation kill still work
      - Existing gate runner tests and the integration tests pass
    scope:
      - packages/argonyx/src/gates/process.ts
  - id: remove-windows-skip
    agent: builder
    description: Remove the skipIf(process.platform === "win32") and its comment
      from the shutdown-during-setup test so it runs on every platform.
    dependencies:
      - fix-kill-tree
    acceptance_criteria:
      - cancel-shutdown.test.ts contains no skipIf
      - grep of packages/*/test finds no skip, skipIf or todo
    scope:
      - packages/argonyx/test/runs/cancel-shutdown.test.ts
  - id: validate-change
    agent: validator
    description: Read-only check of the whole change against the spec and acceptance
      criteria. Report the pnpm test gates versus integration-suite discrepancy
      and the integration workflow path filter.
    dependencies:
      - remove-windows-skip
    acceptance_criteria:
      - process.ts has no string-built commands and no outer shell
      - No skipped tests remain under packages/*/test
      - The new descendant-kill test exists and is not skipped
      - The discrepancy on the Verify line for AC5 is reported
    scope:
      - .argonyx/spec/issue-arg-46-fix-the-intermittent-windows-failure-of.md
coverage:
  - requirement_id: AC1
    requirement: After `RunManager.shutdown` aborts a run that is in a setup
      command, the command and its descendants are no longer running on Windows
    tasks:
      - fix-kill-tree
      - validate-change
  - requirement_id: AC2
    requirement: The shutdown-during-setup test passes on the Windows jobs of Node
      24 and Node 26, repeatedly
    tasks:
      - fix-kill-tree
      - remove-windows-skip
      - validate-change
  - requirement_id: AC3
    requirement: The test settles well inside the grace period on Windows
    tasks:
      - fix-kill-tree
      - validate-change
  - requirement_id: AC4
    requirement: 'The `skipIf(process.platform === "win32")` added to that test in
      PR #44 is removed'
    tasks:
      - remove-windows-skip
  - requirement_id: AC5
    requirement: A test covers the cause on its own, without depending on the run lifecycle
    tasks:
      - add-abort-descendant-test
  - requirement_id: AC6
    requirement: Behavior is unchanged on macOS and Linux
    tasks:
      - fix-kill-tree
      - validate-change
  - requirement_id: SC1
    requirement: Find why the setup command is not stopped, or not stopped in time,
      when `shutdown` aborts a run during setup on Windows (`runProcess` /
      `killTree` in `packages/argonyx/src/gates/process.ts`)
    tasks:
      - fix-kill-tree
  - requirement_id: SC2
    requirement: Fix the cause, in `runProcess` or `killTree` if that is where it
      is, so an aborted gate or setup command and its descendants are gone
      before the run's cleanup removes the worktree
    tasks:
      - fix-kill-tree
  - requirement_id: SC3
    requirement: Remove the Windows skip from
      `packages/argonyx/test/runs/cancel-shutdown.test.ts`
    tasks:
      - remove-windows-skip
  - requirement_id: SC4
    requirement: Confirm the test is stable on the Windows jobs of both Node versions
    tasks:
      - remove-windows-skip
      - validate-change
  - requirement_id: CN1
    requirement: "Process arguments stay arrays and no outer shell is added. Reason:
      stated by the requester."
    tasks:
      - fix-kill-tree
      - validate-change
  - requirement_id: CN2
    requirement: "The fix is covered by an automated test that runs unattended in
      CI, with no skipped tests left behind. Reason: `AGENTS.md` forbids skipped
      tests."
    tasks:
      - add-abort-descendant-test
      - remove-windows-skip
      - validate-change
  - requirement_id: CN3
    requirement: "Gates and setup commands still run with a timeout and a kill on
      expiry, as today. Reason: existing gate runner behavior must be kept."
    tasks:
      - fix-kill-tree
      - validate-change
```
