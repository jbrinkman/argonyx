# Contributing

Read [AGENTS.md](AGENTS.md) first. It is the single source of truth for how work is done in this repository, and this file restates the rules for people. If the two differ, `AGENTS.md` wins and this file is the one to fix.

## Setup

Node 24 or later (`.node-version` is 26) and pnpm (the version is pinned in `package.json` through `packageManager`).

```
pnpm install
pnpm build
pnpm check      # format check, lint, typecheck, and test. This is the gate.
```

CI runs the same checks as `pnpm check` (format, lint, typecheck, test, with tests across Ubuntu, macOS, and Windows on Node 24 and 26) plus `pnpm audit`. Keep changes scoped to the task. Do not refactor unrelated code.

## Commits and pull requests

- Conventional Commits, always. Husky and commitlint enforce this locally and CI checks it again, because hooks can be bypassed.
- Every PR references an issue (`Closes #<n>` where it completes one) and is squash-merged with the PR title as the commit message, so the PR title must also be a Conventional Commit.
- Name the stage criteria a change advances in the PR description (`docs/maturity-model/`).
- Never commit secrets. Credentials are stored as references, never as values.
