# Node/TS stack and repo layout

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: none

## Question

Choose the Node/TypeScript foundation: Node version, package manager, module system, TypeScript strictness, test runner, lint and format tooling, build and packaging, repo layout (single package or workspace), and how the existing Go skeleton (`go.mod`, `cmd/argonyx`) is removed. Also decide the rewrite of `AGENTS.md`: replace the Go conventions and the harness-neutrality section with Node/TS conventions and the Pi-provider direction, keeping the maturity-model, specification, and credential rules. Default to the Microsoft-neutral, boring choice; recommend one option per decision with a brief tradeoff.

## Resolution

Closed. Deliverable: a draft replacement for `AGENTS.md` at [node-ts-stack-and-repo-layout.agents-md.draft.md](node-ts-stack-and-repo-layout.agents-md.draft.md), flagged for owner review. It is applied as part of the first task of the MVP skeleton spec, together with removing the Go skeleton and creating `CONTRIBUTING.md`. Decisions:

1. **Node.** Development pinned to Node 26 (`.node-version`), the LTS with the longest runway. `packages/argonyx` requires `>=26`. `packages/subagents` requires `>=22.19.0` (Pi's floor) so it stays packageable as a Pi extension, and must avoid Node 26-only features.
2. **Package manager.** pnpm, pinned through the `packageManager` field. Its strict `node_modules` layout backs the package-isolation rule.
3. **Module system and TypeScript.** ESM only (`"type": "module"`, `module: NodeNext`), current stable TypeScript, `strict` plus `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`, and `erasableSyntaxOnly` (no enums, namespaces, or constructor parameter properties). Release build with `tsc` to `dist/`.
4. **Tests.** Vitest.
5. **Lint and format.** Biome, which also enforces the import boundary through its restricted-imports rule. Whether Biome's async rules (such as unawaited promises) are strong enough is unverified. Fallback: ESLint with `typescript-eslint`.
6. **Layout.** A pnpm workspace: `packages/subagents` (agent session runner, depends only on the Pi SDK, extractable later) and `packages/argonyx` (CLI, engine, workflow, plan, guards, gates, db, github, config). `docs/` and `.argonyx/` stay at the root. Further splits wait until a boundary needs enforcing.
7. **Go skeleton and AGENTS.md.** The Go files (`go.mod`, `cmd/`, Go-specific `.gitignore` entries) are removed by the first task of the MVP skeleton spec (project scaffolding). Only `README.md` is tracked in Git, so removal is trivial. The AGENTS.md replacement is drafted here. `CONTRIBUTING.md` is created by the scaffolding task and matches AGENTS.md.
8. **Scripts.** Root `package.json` scripts: `build`, `typecheck`, `lint`, `format:check`, `test`, and `check` (runs the other four). No Taskfile or Makefile. `pnpm check` is the single gate for contributors, agents, CI, and Argonyx's own project gates.
9. **CI.** GitHub Actions. Lint, typecheck, and format run once on Ubuntu. `argonyx` tests run on Ubuntu, macOS, and Windows on Node 26. `subagents` tests run on the same OSes on Node 22.19 and 26. `pnpm audit` runs on every build.
10. **Dependencies.** Pi packages (`pi-coding-agent`, `pi-agent-core`, `pi-ai`, `pi-tui`) pinned to the exact version and upgraded deliberately. Everything else is locked by the pnpm lockfile. Core dependencies: `typebox`, `yaml`, `commander` (CLI), `pino` (logging). `node:sqlite` is built in, subject to the spike. Each new dependency needs a one-line justification in the PR and an MIT, Apache-2.0, BSD, or ISC license. Dependabot for updates, `pnpm audit` in CI (supports the SOC 2 baseline).
11. **Logging and errors.** pino from day one, used directly, with no wrapper interface of our own. A single `logger` module creates the root logger and the child-logger helper binding `project_id`, `run_id`, and `step_id`; other modules import that module, never pino. `subagents` receives a logger as a parameter, typed structurally. Logs go to stderr as JSON lines (`pino-pretty` for development only) and are separate from the audit trail in SQLite. Expected outcomes (guard verdicts, failed gates, rejected plans) are returned as typed values. Exceptions are only for unexpected occurrences, and the run boundary catches them and records the run as failed.
12. **Commits and PRs.** Conventional Commits always, enforced with Husky and commitlint locally. CI checks the commit messages and PR title again, because hooks can be bypassed. Every PR references an issue and is squash-merged with the PR title as the commit message. CI runs `pnpm check` and must pass.
13. **Distribution.** The MVP runs from a clone: the CLI package has a `bin` entry (`pnpm link --global` or `pnpm argonyx ...`). A private package on GitHub Packages is a later spec. A single executable (Node SEA) is not planned because of Pi's WebAssembly dependencies and `node:sqlite`.
14. **Definition layers and updating** (bootstrapping Argonyx on Argonyx):
    - **Three layers.** Agents, skills, and workflows resolve from the project's `.argonyx/`, then the user library (the private config repo), then the built-in library shipped inside the running Argonyx version (`packages/argonyx/library/`). The closest layer wins. Built-ins are read in place and never copied, so `argonyx init` creates only settings and an empty user library. Built-ins ship with their evals.
    - **Customizing is forking.** `argonyx fork` copies a built-in into the user library or a project and records `forked_from` (name, layer, content hash). `argonyx library status` lists forks whose upstream built-in has changed since. Nothing merges automatically.
    - **Update flow.** `argonyx update` does the update when Argonyx runs from a clone: refuse if the running-instance lock shows Argonyx is active (a lock file in the data directory with process id, start time, and version, using `proper-lockfile`, with stale-lock detection), refuse if the clone is dirty or not on `main`, then `git pull --ff-only`, `pnpm install --frozen-lockfile`, `pnpm build`, and print the old and new versions and the hash of the built-in library. `argonyx update --check` runs only the two refusals. A failed step stops the command and leaves the previous commit in place. Assume no in-flight runs; definitions are snapshotted by hash at run start anyway. Built-in definitions carry a schema version, and a run refuses to start when engine and files disagree, with a "restart Argonyx after update" message. `argonyx version` prints the version and built-in library hash.
    - **Self-hosting.** The running instance reads built-ins from the install it started from, and a run works in a worktree, a different copy. A run therefore cannot change the agents running it. A change to a built-in takes effect only after it merges and the update flow runs. The Argonyx repo can be a registered project like any other.
    - **Settings.** Changes are manual, and there is no `settings migrate` command. Settings stay backward compatible: defaults live in code, files hold only the user's overrides, new settings are additive with smart defaults, an existing setting never changes meaning or disappears without a long deprecation warning, and unknown keys produce a warning, not an error. DB migrations stay automatic and additive.

Spike items for the MVP skeleton spec, to run on Node 26: the Pi SDK packages install and run (including their WebAssembly dependencies); `node:sqlite` works as the observability ticket assumes; Vitest, Biome, and Husky run cleanly under pnpm; Biome's async rules are sufficient. If anything fails on 26, pin development to 24 for the MVP (changing `.node-version` and `engines` only).

## Impact on other tickets

- **Argonyx subagent capability:** unblocked. Inputs: the `packages/subagents` package, `engines >=22.19.0`, logger passed in as a parameter, pnpm strict isolation plus Biome restricted imports, Vitest, and the CI matrix.
- **Project model (amendment):** the shared library is now two tiers, built-in and user library, and `argonyx init` copies nothing. See that ticket.
- **Workflow and agent definition format (amendment):** the layout gains the built-in layer, and `forked_from` can point at a built-in. See that ticket.
- **Observability schema:** `argonyx version` and the built-in library hash are recorded on each run alongside the config repo SHA and definition hashes.
- **GitHub integration shape:** the running-instance lock applies to the watcher. Commits and PR conventions apply to PRs that Argonyx itself opens.
- **Issue mirroring and Projects layout:** every spec gets a mirrored issue before work starts, because every PR references an issue.

## Amendment (from the MVP scope and spec breakdown ticket)

The Node floor is 24, decided with the owner. Node 22 is already in maintenance, so a floor below the LTS window is not carried. This replaces decision 1's `packages/subagents` requirement of `>=22.19.0` and decision 9's split matrix:

- Both `packages/argonyx` and `packages/subagents` require `>=24`. `.node-version` stays at 26 (the development pin).
- CI runs both packages on Node 24 and 26 across Ubuntu, macOS, and Windows. Lint, typecheck, and format still run once on Ubuntu.
- The Node 22.19 spike is gone. The `node:sqlite` spike runs on Node 24, the floor; its fallback (`better-sqlite3` behind the repository layer) is unchanged. If the Pi SDK packages do not run on 24, that is reported as a conflict and not worked around.
- Packaging `packages/subagents` as a Pi extension after Stage 4 would not serve Pi users still on Node 22. Accepted.
- The "pin development to 24 if anything fails on 26" fallback now means: report it, because 24 is already the floor.
