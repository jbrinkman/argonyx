Issue: arg-97
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Keep files ignored at baseline when a scope restore resets the index

## Goal

`Worktree.restore` refuses, before changing anything, when the failed attempt changed a `.gitignore` and the tree also differs from the saved tree at another path, so ignored files are never lost to `read-tree --reset -u`.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | `restore` refuses when the failed attempt removed an ignore rule and staged the file with `add -A`. | refuse-restore-on-ignore-change, validate-change |
| AC2 | The same holds when the attempt used `add -N` (`intentToAdd`). | refuse-restore-on-ignore-change, validate-change |
| AC3 | A restore where the attempt changed only a `.gitignore` and left the hidden file unstaged still succeeds and keeps the file, as #81 requires. | refuse-restore-on-ignore-change, validate-change |
| AC4 | A saved tree git cannot read is returned as `{ ok: false, error }`, not thrown. | refuse-restore-on-ignore-change, validate-change |
| AC5 | `diffNames` with a written tree as its base passes the shared contract on both `FakeGit` and `nodeGit`. | fake-diffnames-tree, validate-change |
| SC1 | `restoreWorktree`: before the index is reset, refuse with `{ ok: false, error }` when an ignore file changed and the index also differs from the saved tree at some other path. Nothing is changed when it refuses. A `GitError` from the check is returned as a refusal. | refuse-restore-on-ignore-change |
| SC2 | `FakeGit.diffNames`: accept a tree written by `writeTree` as its base, as real git does. | fake-diffnames-tree |
| SC3 | Shared `Git` contract: a case showing `diffNames` accepts a written tree as its base, run on `FakeGit` and `nodeGit`. | fake-diffnames-tree |
| CN1 | All git goes through the `Git` interface, passed in by dependency injection. | refuse-restore-on-ignore-change, validate-change |
| CN2 | Expected outcomes are returned as typed values and never thrown. | refuse-restore-on-ignore-change, validate-change |
| CN3 | No module outside `src/git/` calls `lsTree` or `showBlob`. | refuse-restore-on-ignore-change, validate-change |
| CN4 | Attempt and iteration limits do not change. | refuse-restore-on-ignore-change, validate-change |

## Deferred work

none

## Design

- `restoreWorktree` in `packages/argonyx/src/plan/worktree.ts` gets a first step, before `git.restoreTree`: 
  - `tracked = await git.diffNames(worktreePath, tree)` and `untracked = await git.untrackedFiles(worktreePath)`, both wrapped in try/catch for `GitError`; a caught error returns `{ ok: false, error: "git diff failed: <message>" }` (never thrown).
  - An ignore file changed when any path in `tracked ∪ untracked` has the basename `.gitignore` (any depth; use `node:path` `posix.basename`, git paths use `/`).
  - Refuse when an ignore file changed and `tracked` contains at least one path that is not a `.gitignore`. The error names the ignore rules, e.g. `restore refused: the attempt changed ignore rules and staged other paths, so ignored files could be lost`. No `restoreTree`/`clean` call is made.
  - An unstaged dropped rule (only `.gitignore` in `tracked`) and an attempt-added untracked `.gitignore` with nothing else staged fall through to the existing flow unchanged (the existing "restore fails when a file the attempt hid ... is left behind" test still gets its `restore left untracked files` error).
- `FakeGit.diffNames` (`packages/argonyx/test/support/fake-git.ts`): resolve `base` (and `head`) first as a commit, then as a tree in `namedTrees` (written by `writeTree`); an unknown name still throws `GitError`. Real git already accepts a tree.
- Shared contract `packages/argonyx/test/support/git-contract.ts`: new case: write a tree with `writeTree`, change a file and add a new tracked-intent file, assert `diffNames(root, tree)` returns the changed path, and returns `[]` when nothing changed. Runs on FakeGit (unit) and nodeGit (`test-integration`).
- No new `Git` operation; `lsTree`/`showBlob` unused outside `src/git/`; limits untouched.
- Tests in `packages/argonyx/test/plan/worktree.test.ts`:
  - existing "restore keeps a file the saved tree's ignore rule hides, even when a failed attempt dropped the rule" asserts AC3 (unchanged, must keep passing).
  - existing "restore ... unknown tree" test (line ~50, `"0".repeat(40)`) asserts AC4; keep passing and confirm it yields `{ ok: false }` with the `GitError` from the check or the read-tree failure. Adjust its expected error text only if it asserts the old message.
  - existing "restore fails when a file the attempt hid with its own ignore rule is left behind" asserts the leftover-untracked refusal; must stay unchanged.
  - add: dropped rule + `addAll` (AC1): asserts `{ ok: false }`, error matches `/ignore/`, no `restoreTree` call (FakeGit/`tempRepo` call record), ignored file on disk with content.
  - add: dropped rule + `intentToAdd` (AC2), same assertions.
  - add: injected `diffNames` failure returns `{ ok: false, error }` and does not throw.
- Other tests that touch `diffNames` (`test/gates` snapshot tests) are unaffected: commit base behaviour is unchanged.

## Validation

```
pnpm --filter @argonyx/argonyx test plan/worktree
pnpm check
pnpm test:integration
grep -rn 'exec("git"\|execFile("git"\|spawn("git"' packages/argonyx/src
```

Verify (no command): `test/watcher/settings-at-start.test.ts` passes unchanged; the diff changes no limit value or logic.

## Tasks

### fake-diffnames-tree (builder)
Make `FakeGit.diffNames` accept a written tree as base/head, and add the shared contract case (write tests first).
Acceptance criteria:
- `diffNames(root, <tree from writeTree>)` returns the paths differing from the working tree on FakeGit and `[]` when unchanged.
- An unknown base still throws `GitError`.
- The contract case exists in `git-contract.ts` and runs for FakeGit and nodeGit.
Scope: `packages/argonyx/test/support/fake-git.ts`, `packages/argonyx/test/support/git-contract.ts`

### refuse-restore-on-ignore-change (builder)
Add the pre-reset check to `restoreWorktree` and the three new tests (tests first), per Design.
Dependencies: fake-diffnames-tree.
Acceptance criteria:
- `addAll` and `intentToAdd` cases return `{ ok: false }` with an error containing "ignore", make no `restoreTree` call, and leave the ignored file with its content.
- Unstaged dropped-rule test and the unknown-tree test pass; a `diffNames` failure returns `{ ok: false, error }` without throwing.
- No `lsTree`/`showBlob` use outside `src/git/`; no limit logic changed.
Scope: `packages/argonyx/src/plan/worktree.ts`, `packages/argonyx/test/plan/worktree.test.ts`

### validate-change (validator)
Read-only check of the whole change against the criteria and constraints.
Dependencies: refuse-restore-on-ignore-change.
Acceptance criteria:
- Each of AC1-AC5 and CN1-CN4 maps to a named test or a confirmed diff property.
- Changes stay within the two builder scopes.
Scope: `packages/argonyx/src/plan/worktree.ts`, `packages/argonyx/test/**`

```argonyx-plan
summary: Teach FakeGit.diffNames written trees with a contract case, then add a
  pre-reset refusal in restoreWorktree with tests, then validate.
tasks:
  - id: fake-diffnames-tree
    agent: builder
    description: Make FakeGit.diffNames accept a tree written by writeTree as
      base/head and add the shared contract case for diffNames with a written
      tree.
    dependencies: []
    acceptance_criteria:
      - diffNames with a writeTree tree as base returns the differing paths on
        FakeGit and [] when unchanged
      - An unknown base still throws GitError
      - The contract case runs on FakeGit and nodeGit
    scope:
      - packages/argonyx/test/support/fake-git.ts
      - packages/argonyx/test/support/git-contract.ts
  - id: refuse-restore-on-ignore-change
    agent: builder
    description: In restoreWorktree, before restoreTree, read diffNames(tree) and
      untrackedFiles; refuse with {ok:false,error} naming ignore rules when a
      .gitignore at any depth changed and another path differs; return GitError
      as a refusal. Add tests for addAll, intentToAdd and diffNames failure;
      keep existing tests passing.
    dependencies:
      - fake-diffnames-tree
    acceptance_criteria:
      - addAll and intentToAdd cases return {ok:false} with error containing
        'ignore', no restoreTree call, ignored file intact
      - Unstaged dropped-rule test and unknown-tree test pass
      - A diffNames GitError returns {ok:false,error} and is not thrown
      - No lsTree/showBlob use outside src/git and no limit logic changed
    scope:
      - packages/argonyx/src/plan/worktree.ts
      - packages/argonyx/test/plan/worktree.test.ts
  - id: validate-change
    agent: validator
    description: Verify the whole change against the acceptance criteria and constraints.
    dependencies:
      - refuse-restore-on-ignore-change
    acceptance_criteria:
      - Every AC and CN maps to a test or confirmed diff property
      - Changes are within the builder scopes
    scope:
      - packages/argonyx/src/plan/worktree.ts
      - packages/argonyx/test/**
coverage:
  - requirement_id: AC1
    requirement: "`restore` refuses when the failed attempt removed an ignore rule
      and staged the file with `add -A`."
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: AC2
    requirement: The same holds when the attempt used `add -N` (`intentToAdd`).
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: AC3
    requirement: "A restore where the attempt changed only a `.gitignore` and left
      the hidden file unstaged still succeeds and keeps the file, as #81
      requires."
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: AC4
    requirement: "A saved tree git cannot read is returned as `{ ok: false, error
      }`, not thrown."
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: AC5
    requirement: "`diffNames` with a written tree as its base passes the shared
      contract on both `FakeGit` and `nodeGit`."
    tasks:
      - fake-diffnames-tree
      - validate-change
  - requirement_id: SC1
    requirement: "`restoreWorktree`: before the index is reset, refuse with `{ ok:
      false, error }` when an ignore file changed and the index also differs
      from the saved tree at some other path. Nothing is changed when it
      refuses. A `GitError` from the check is returned as a refusal."
    tasks:
      - refuse-restore-on-ignore-change
  - requirement_id: SC2
    requirement: "`FakeGit.diffNames`: accept a tree written by `writeTree` as its
      base, as real git does."
    tasks:
      - fake-diffnames-tree
  - requirement_id: SC3
    requirement: "Shared `Git` contract: a case showing `diffNames` accepts a
      written tree as its base, run on `FakeGit` and `nodeGit`."
    tasks:
      - fake-diffnames-tree
  - requirement_id: CN1
    requirement: All git goes through the `Git` interface, passed in by dependency
      injection.
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: CN2
    requirement: Expected outcomes are returned as typed values and never thrown.
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: CN3
    requirement: No module outside `src/git/` calls `lsTree` or `showBlob`.
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
  - requirement_id: CN4
    requirement: Attempt and iteration limits do not change.
    tasks:
      - refuse-restore-on-ignore-change
      - validate-change
```
