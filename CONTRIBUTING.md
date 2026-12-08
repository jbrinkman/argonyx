# Contributing

Read [AGENTS.md](AGENTS.md) first. It is the single source of truth for how work is done in this repository, and this file restates the rules for people. If the two differ, `AGENTS.md` wins and this file is the one to fix.

## Setup

Node 24 or later (`.node-version` is 26) and pnpm (the version is pinned in `package.json` through `packageManager`).

```
pnpm install
pnpm build
pnpm check      # format check, lint, typecheck, and unit tests. This is the gate.
pnpm test:integration   # real-tool tests against local stand-ins. Not part of the gate.
```

CI runs the same checks as `pnpm check` (format, lint, typecheck, unit tests, with tests across Ubuntu, macOS, and Windows on Node 24 and 26) plus `pnpm audit` on every push. The integration suite runs nightly, on demand, and on pull requests that change the real git implementation, its contract or the integration tests; it does not run on every push. Keep changes scoped to the task. Do not refactor unrelated code.

Windows failures only show up in CI when you develop on macOS or Linux. Build paths with `node:path` and never compare them as strings with a hard-coded `/` or `\`; when a test checks a path in output, accept both separators. Do not assume `\n` line endings in files that git or a tool wrote, `sh` or `.sh` scripts, `chmod` modes, or case-sensitive file names. Before pushing, review the diff for these. A test may still run a tool as its own instrument, for example a linter over a generated file; that is not the application using the tool. This matches `AGENTS.md`.

## Tests and git

All git goes through the `Git` interface (`packages/argonyx/src/git/types.ts`); only `src/git/node-git.ts` spawns git, and it stays a thin veneer. Unit tests (`packages/*/test`) isolate the code under test from git and every other external tool or system the application uses, and use `FakeGit` (`packages/argonyx/test/support/fake-git.ts`). Tests that run a real tool against a local stand-in are integration tests (`packages/*/test-integration`, `pnpm test:integration`); they test only the thin real implementation and run in CI nightly, on demand, and only on pull requests that touch the real implementation, its contract or the integration tests, not on every push. Both `FakeGit` and `nodeGit` pass the shared contract in `test/support/git-contract.ts`. This matches `AGENTS.md`.

## Test-driven development

Tests come from the spec, not from the code. This matches `AGENTS.md`.

- Write each test from the spec's acceptance criteria (and its `Verify:` lines) before writing the code that satisfies it. Watch it fail for the expected reason, then write the code to make it pass.
- Derive expected values from the spec, never from running the code and copying its output. A test written after the code treats the code as the spec and does not check that the behavior is correct.
- Every acceptance criterion has at least one test that names it, so a reviewer can trace criterion to test. If a criterion cannot be tested, report that as a spec problem.
- When a spec is silent or ambiguous on a behavior, stop and ask or report it. Do not pin down whatever the code happens to do.
- A bug fix starts with a test that reproduces the bug and fails.
- Work in small red-green steps in plan-task order. Commits may group them, but the tests must be derivable from the spec alone.
- PR descriptions list which tests cover which acceptance criteria.

## Commits and pull requests

- Conventional Commits, always. Husky and commitlint enforce this locally and CI checks it again, because hooks can be bypassed.
- Every PR references an issue (`Closes #<n>` where it completes one) and is squash-merged with the PR title as the commit message, so the PR title must also be a Conventional Commit.
- Name the stage criteria a change advances in the PR description (`docs/maturity-model/`).
- Never commit secrets. Credentials are stored as references, never as values.
