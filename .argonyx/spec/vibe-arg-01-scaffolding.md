# vibe-arg-01: Scaffolding

Status: draft for owner review
Issue: #2
Epic: mvp
Depends on: none
Read first: `.argonyx/spec/README.md`

## 1. Goal

Replace the Go skeleton with a Node 24+/TypeScript pnpm workspace that builds, lints, tests, and runs in CI on Node 24 and 26 across Ubuntu, macOS, and Windows. Apply the new `AGENTS.md`. After this spec, every later spec has a place to put code and a single `pnpm check` gate. This spec also settles the toolchain risks (Pi SDK packages on Node 24 and 26, Biome async rules, Husky under pnpm) before any product code depends on them.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Node 24 is the floor for both packages (`engines: ">=24"`). `.node-version` is 26. CI runs both packages on Node 24 and 26. |
| D2 | pnpm, pinned through the `packageManager` field. Its strict `node_modules` layout backs the package-isolation rule. |
| D3 | ESM only (`"type": "module"`, `module: NodeNext`), current stable TypeScript, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly`. Release build with `tsc` to `dist/`. |
| D4 | Vitest for tests. Biome for lint and format, and for the import-boundary rule. Fallback if Biome's async rules (unawaited promises) are too weak: ESLint with `typescript-eslint` for that rule only, Biome for the rest. |
| D5 | Workspace: `packages/subagents` and `packages/argonyx`. `docs/` and `.argonyx/` stay at the root. No further splits. |
| D6 | Root scripts: `build`, `typecheck`, `lint`, `format:check`, `test`, `check` (runs the other four). No Taskfile or Makefile. |
| D7 | GitHub Actions. Lint, typecheck, and format run once on Ubuntu. Tests for both packages run on Ubuntu, macOS, and Windows on Node 24 and 26. `pnpm audit` runs on every build. |
| D8 | Conventional Commits, enforced locally by Husky and commitlint and again in CI (commit messages and PR title), because hooks can be bypassed. Every PR references an issue and is squash-merged with the PR title as the commit message. |
| D9 | Dependabot for updates. `pnpm audit` in CI supports the SOC 2 baseline. |
| D10 | The MVP runs from a clone. The CLI package has a `bin` entry. No single executable (Node SEA) is planned, because of Pi's WebAssembly dependencies and `node:sqlite`. |
| D11 | The Go skeleton (`go.mod`, `cmd/`, Go entries in `.gitignore`) is removed. `AGENTS.md` is replaced by the reviewed draft. `CONTRIBUTING.md` is created and matches `AGENTS.md`. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Node 24 floor, `.node-version` 26, CI matrix 24 and 26 on three operating systems | `workspace`, `ci` |
| R2 | pnpm workspace with `packages/subagents` and `packages/argonyx` | `workspace` |
| R3 | Strict ESM TypeScript, Vitest, Biome, `pnpm check` gate | `workspace`, `tooling` |
| R4 | Biome restricted-imports rule enforcing that `packages/subagents` imports nothing from `packages/argonyx` | `tooling` |
| R5 | Conventional Commits enforced by Husky and commitlint, and by CI | `tooling`, `ci` |
| R6 | Go skeleton removed, `AGENTS.md` replaced, `CONTRIBUTING.md` created | `repo-cleanup`, `docs` |
| R7 | Toolchain spikes: Pi SDK packages install and run on Node 24 and 26, Vitest, Biome, and Husky run cleanly under pnpm, Biome async-rule check | `spikes` |
| R8 | Credential-bearing local files cannot be committed by accident | `repo-cleanup` |

## 4. Deferred work

none. Non-goals: product code beyond a `version` command, a private package registry, a single executable.

## 5. Design

**Root.** `package.json` (private, `packageManager` pinned to the installed pnpm version, scripts above), `pnpm-workspace.yaml`, `tsconfig.base.json`, `biome.json`, `vitest.workspace.ts` (or per-package `vitest.config.ts`), `.node-version` (`26`), `commitlint.config.js`, `.husky/commit-msg`, `.github/workflows/ci.yml`, `.github/dependabot.yml`, `CONTRIBUTING.md`, `AGENTS.md`.

**`packages/subagents`.** Name `@argonyx/subagents`, `engines.node >=24`, depends only on the Pi SDK packages once spec 02 adds code. Here it holds a placeholder `src/index.ts` exporting a `PACKAGE_NAME` constant and one test.

**`packages/argonyx`.** Name `@argonyx/argonyx`, `engines.node >=24`, `bin: { "argonyx": "bin/argonyx.js" }`. `bin/argonyx.js` imports the built CLI. `src/cli/main.ts` uses `commander` and implements `argonyx version`, which prints the package version. `src/logger.ts` is the only module that imports pino; it exports `rootLogger` and `childLogger({ project_id, run_id, step_id })`, logging JSON lines to stderr (`pino-pretty` only when `NODE_ENV=development`).

**Import boundary.** A Biome `noRestrictedImports` rule (or equivalent override) in `packages/subagents` forbids `@argonyx/argonyx`, relative paths that leave the package, and `pino`. A test in `packages/subagents` reads the package's `package.json` and fails if its `dependencies` include anything outside the Pi SDK packages (and `typebox`, only if spec 02's spike requires it).

**TypeScript.** One `tsconfig.base.json`; each package extends it with `composite` project references so `pnpm build` runs `tsc -b`. Output to `dist/`. Source maps on.

**CI (`ci.yml`).** Triggers on `pull_request` and pushes to `main`. Job `static` on Ubuntu: install with `--frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm audit --audit-level=high`, commit-message check (`pnpm exec commitlint --from "$BASE_SHA" --to "$HEAD_SHA"`) and PR-title check (the title piped to commitlint). Job `test` with matrix `os: [ubuntu-latest, macos-latest, windows-latest]` and `node: [24, 26]`: install and `pnpm test`. Use the official `actions/checkout`, `actions/setup-node`, and `pnpm/action-setup` actions, pinned to a full commit SHA with a version comment.

**Dependabot.** Weekly for `npm` (workspace root) and `github-actions`. Pi packages are excluded from grouped updates so they are upgraded deliberately.

**Ignore rules.** `.gitignore` drops the Go entries and adds `node_modules/`, `dist/`, `coverage/`, `*.tsbuildinfo`, `.env`, `.env.*`, `*.pem`, `*.key`, `auth.json`, `**/auth.json`, `.claude/`, `.argonyx/worktrees/`, `.DS_Store`. (`.claude/worktrees/` currently holds an untracked `auth.json`; it must never be committed.)

**Docs.** `AGENTS.md` becomes the content below the line in `.argonyx/map/tickets/node-ts-stack-and-repo-layout.agents-md.draft.md`, copied verbatim. `CLAUDE.md` stays a one-line pointer to `AGENTS.md`. `CONTRIBUTING.md` restates the commands, commit rules, and PR rules from `AGENTS.md` for people, and says to read `AGENTS.md`. `README.md` gets a short section on what Argonyx is and how to run from a clone (`pnpm install`, `pnpm build`, `pnpm argonyx version`).

**Spikes (first task, run before anything is committed).** Each records its result in the PR description.

1. Install the Pi packages pinned to the exact versions in the existing lockfile or the current release, and import `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` in a throwaway script on Node 24 and on Node 26. If the install or import fails on 24, stop and report: the floor depends on it.
2. Vitest, Biome, and Husky run cleanly under pnpm on Ubuntu, macOS, and Windows (CI proves this).
3. Biome async rules: write a file with an unawaited promise and confirm `pnpm lint` fails on it. If Biome cannot flag it, add ESLint with `typescript-eslint`'s `no-floating-promises` and `no-misused-promises` for `packages/*/src`, wired into `pnpm lint`, and say so in the PR.

## 6. Relevant Files

Create: the root and package files in Design. Delete: `go.mod`, `cmd/`. Replace: `AGENTS.md`, `.gitignore`. Update: `README.md`. Leave untouched: `docs/maturity-model/`, `.argonyx/`, `LICENSE`, `CLAUDE.md`.

## 7. Step-by-step breakdown

1. Run the three spikes; stop and report on a Node 24 failure.
2. Delete the Go skeleton. Rewrite `.gitignore`.
3. Create the workspace, TypeScript, Biome, Vitest, and script configuration; add the two packages with their placeholder code.
4. Add the `version` command and the logger module with tests.
5. Add the import-boundary rule and its test.
6. Add Husky, commitlint, CI, and Dependabot.
7. Replace `AGENTS.md`; write `CONTRIBUTING.md`; update `README.md`.
8. Run every validation command below on the local machine; open the PR and confirm the CI matrix passes.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: spikes
    agent: builder
    description: Run the three toolchain spikes in a scratch directory and record results for the PR description. Stop and report if the Pi SDK packages do not install or import on Node 24.
    dependencies: []
    acceptance_criteria:
      - The Pi SDK packages install and import on Node 24 and Node 26, or the failure is reported and work stops
      - A deliberately unawaited promise is rejected by pnpm lint, or an ESLint no-floating-promises rule is added to pnpm lint
    scope:
      - /tmp
  - id: repo-cleanup
    agent: builder
    description: Remove go.mod and cmd/. Rewrite .gitignore for Node and add the credential-file and .claude ignores.
    dependencies: [spikes]
    acceptance_criteria:
      - go.mod and cmd/ no longer exist
      - git check-ignore reports .claude/worktrees/x/auth.json, node_modules, dist, and .argonyx/worktrees as ignored
    scope:
      - go.mod
      - cmd
      - .gitignore
  - id: workspace
    agent: builder
    description: Create the pnpm workspace, tsconfig.base.json, per-package tsconfig and package.json, .node-version, scripts, and placeholder source for both packages.
    dependencies: [repo-cleanup]
    acceptance_criteria:
      - pnpm install --frozen-lockfile succeeds from a clean clone
      - Both packages declare engines.node >=24 and .node-version contains 26
      - pnpm build compiles both packages to dist/ with strict options enabled
    scope:
      - package.json
      - pnpm-workspace.yaml
      - tsconfig.base.json
      - packages
      - .node-version
  - id: tooling
    agent: builder
    description: Add Biome, Vitest, the version command, the logger module, the import-boundary rule, Husky, and commitlint.
    dependencies: [workspace]
    acceptance_criteria:
      - pnpm argonyx version prints the package version
      - The logger module is the only file importing pino
      - Adding an import of @argonyx/argonyx to packages/subagents makes pnpm lint fail
      - A commit message that is not Conventional is rejected by the commit-msg hook
      - pnpm check runs format check, lint, typecheck, and test and exits 0 on a clean tree
    scope:
      - biome.json
      - commitlint.config.js
      - .husky
      - packages
      - vitest.workspace.ts
  - id: ci
    agent: builder
    description: Add the GitHub Actions workflow and Dependabot configuration described in the design.
    dependencies: [tooling]
    acceptance_criteria:
      - The workflow has a static job on Ubuntu and a test job matrix of three operating systems and Node 24 and 26
      - Actions are pinned to full commit SHAs
      - Commit-message and PR-title checks run in CI
      - Dependabot covers npm and github-actions weekly
    scope:
      - .github
  - id: docs
    agent: documenter
    description: Replace AGENTS.md with the reviewed draft, create CONTRIBUTING.md, and update README.md.
    dependencies: [ci]
    acceptance_criteria:
      - AGENTS.md content equals the content below the line in the draft file
      - CONTRIBUTING.md matches AGENTS.md on commands, commit rules, and PR rules
      - README.md explains running from a clone
    scope:
      - AGENTS.md
      - CONTRIBUTING.md
      - README.md
  - id: validate
    agent: validator
    description: Run every validation command and check each acceptance criterion in this spec against the PR.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes locally
      - The CI matrix is green on the PR
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm audit --audit-level=high
node packages/argonyx/bin/argonyx.js version
git check-ignore -v .claude/worktrees/x/auth.json
test ! -e go.mod && test ! -d cmd
```

Also: the CI matrix is green on Node 24 and 26 on Ubuntu, macOS, and Windows.

## 10. Stage criteria

Advances none (enabling work). It does not touch S3 or S4.

## 11. Risks and notes

- Pi's WebAssembly dependencies are the likeliest install failure on Windows or Node 24. A failure there changes the floor and is reported, not worked around.
- Biome's type-aware async rules are limited, hence the ESLint fallback for floating promises only.
- Pinning Actions to commit SHAs makes Dependabot PRs noisier but removes a supply-chain risk.
