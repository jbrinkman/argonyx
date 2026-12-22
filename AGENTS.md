# AGENTS.md

Instructions for any coding agent working in this repository, whatever harness runs it. This file is the single source of truth. Harness-specific files such as `CLAUDE.md` only point here. Contribution rules for people are in `CONTRIBUTING.md` and match this file.

## Project

Argonyx is a standalone, multi-project application, written in TypeScript on Node, for building end-to-end AI workflows. It watches the issue sources of registered projects (GitHub first), plans each issue into tasks, runs specialized agents on those tasks through a deterministic workflow engine, and delivers a pull request. It embeds the Pi SDK for agent sessions and for its TUI components.

Entry point: the CLI in `packages/argonyx`. Agent session runner: `packages/subagents`.

## Non-negotiable requirements

Read `docs/maturity-model/README.md` and the stage documents it lists (`stage-3.md`, `stage-4.md`, `stage-5.md`, and later stages as they are added) before designing or changing anything.

- Nothing may violate these documents. They outrank every specification, issue, and instruction in this file.
- If a spec or task conflicts with a stage document, stop and report the conflict. Do not work around it and do not quietly narrow either side.
- Prefer work that moves toward the stages, even ahead of UI polish or other features.
- Pi is the certifying runtime, as ruled in `docs/maturity-model/README.md`. Providers that run CLI agents through Pi (for example claude-cli, kiro-cli-acp, devin-cli-acp) are supported but non-certifying. Everything certification-relevant must be achievable on Pi alone. Documentation states which configurations follow the strict maturity model and which do not.

## Specifications

- Specs live in `.argonyx/spec/`. The ticket map that produced them lives in `.argonyx/map/`.
- `issue-<alias>-<n>-<slug>.md` is a spec Argonyx produces from an issue. `vibe-<alias>-<nn>-<slug>.md` is a spec produced by any other process, with an increasing per-project index. `<alias>` is the project's short alias (lowercase letters and digits, 2 to 8 characters, starting with a letter). A spec points to its issue in its header (`Issue:`, `project_id`, alias). An issue does not point to a spec, except that a vibe issue, created after its spec, carries one Context line naming it. Every PR references an issue. Issues follow the Kairon-derived standard (problem, context, scope, acceptance criteria with `Verify:` lines, binding constraints, and a strict `Dependencies:` line) and carry exactly one `epic:<name>` label.
- A spec contains a design, a Scope Coverage table, a step-by-step breakdown, validation commands, and a machine-readable plan block. Implement plan tasks in dependency order.
- Do not change a spec's scope while implementing it. Report a spec problem instead of deciding it yourself.
- Each spec states which stage criteria it advances.

## Architecture rules

- **Multi-project from day one.** One Argonyx process serves every registered project. A project is one Git repository with a generated, stable `project_id`. Nothing may assume a single project or a global singleton for config, the DB handle, or limits.
- **Pi is the only runtime abstraction.** Pi providers are the extension point. There is no Argonyx-owned Harness interface and no per-harness adapter.
- **The engine is deterministic.** There is no LLM orchestrator. The workflow engine runs an ordered workflow and routes from conditions on validated step results. Judgment lives in agents and reaches the engine only as structured result fields. Expected outcomes (a guard verdict, a failed gate, a rejected plan) are returned as typed values and are never thrown.
- **Guards are engine code.** Guard kinds are built-in (TypeScript in this repo), command (a project's own gates), and agent (a reviewer agent returning a verdict). Plans never carry shell commands. Custom guard modules from outside this repo are not supported.
- **Settings and gates come from the config folder.** Everything an operator edits lives in one config folder (`~/.config/argonyx` by default), outside every repository and worktree: user settings, each project's settings (`projects/<alias>/settings.yaml`, with its setup and gates), and every agent, skill and workflow. Nothing is read from a project repository or a Git branch, and never from the worktree a run is changing. Settings and the library are read once when the watcher starts, and a change applies after a restart. A gate may not change the worktree and runs with a timeout. Gates and agent shells run in the user's normal environment; the risk is accepted and a real sandbox is later work.
- **All git goes through one interface.** Every runtime module reaches git only through the `Git` interface (`packages/argonyx/src/git/types.ts`), passed in by dependency injection, and `git` is a required parameter with no default: `nodeGit()` is built once, in `cli/main.ts`, so a test that forgets to inject `FakeGit` fails to compile instead of running real git. `exec("git", ...)`, `execFile("git", ...)` and `spawn("git", ...)` appear only in the real implementation, `src/git/node-git.ts`. That file stays a thin veneer: one git command per method, argument arrays, typed results, no branching on repository state, no retries. Logic that decides what to do with git's answer (base-ref fallback, "is the branch pushed", exclude-file management, worktree removal retries) lives above the interface, in application code. `Worktree` (the plan engine's questions about a worktree) is built on `Git` through `gitWorktree`. The interface is for git only; `gh` and shells are not behind it.
- **Core is separate from its clients.** Nothing outside `packages/argonyx/src/cli/` imports the CLI, and core never prints, never reads ambient machine state (`process.env`, `process.platform`, `process.cwd`, `homedir`, `tmpdir`) and never starts a process except through the veneers (`git/node-git.ts`, `config/exec.ts`, `gates/process.ts`). The machine is read once by `realCoreDeps()` in `cli/main.ts`, and clients call `createCore(...)`. Lint and `test/boundary.test.ts` enforce this. See `docs/core-boundary.md`.
- **All work happens in worktrees** at `<repo>/.argonyx/worktrees/<run-or-issue>`, excluded through `.git/info/exclude`. Argonyx never touches a user's working copy and never keeps a managed clone.
- **Issue tracking and code hosting are provider interfaces.** `IssueSource` (issues and markers) and `CodeHost` (pull requests) are separate interfaces, and the engine speaks only in abstract markers (`trigger`, `running`, `needs-human`, `failed`, `done`). The MVP implementations are GitHub through `gh` and a local file-based provider whose issue files live outside every repo and worktree. Provider-specific settings live in a typed provider block in project settings and are never read by core code. Core stores no credentials by default. The `gh` provider delegates auth to `gh` and Argonyx does not read `GH_TOKEN`. Unauthenticated providers are preferred, and an authenticated provider is allowed only as an extension, storing a reference and never a value.
- **Runs are disposable.** Agent sessions are in-memory and not resumable. A run lost to a crash is closed `interrupted`, its worktree is discarded, and it is re-admitted as a new run (capped by `max_consecutive_interruptions`). Resuming applies only to a run a human unpauses at a punch-out. Every external write goes through an intent row so a new run never duplicates a comment or PR.
- **One active run per issue.** The database enforces it.
- **One global SQLite store** in the user data directory holds the audit trail, with `project_id` on every run. Event and step tables are insert-only. It is never committed.
- **Definitions are layered.** Agents, skills, and workflows resolve from the project's overrides in the config folder (`projects/<alias>/`), then the user library in the config folder, then the built-in library shipped inside the running Argonyx version. The closest layer wins. `argonyx init` copies every built-in into the config folder with a `forked_from` record and a lock file, so operators edit the copies and never Argonyx's source, and `argonyx update` brings later built-in changes into unedited copies without overwriting an edit. Runs use the copies.
- **Evals live beside the definition.** Each agent, skill, and workflow carries its own evals. Eval results go to the DB, keyed by definition identity and hash.
- **Two hashes.** `content_hash` is strict audit identity of one definition's own files. `status_hash` also covers evals and referenced definitions and drives pass status.
- **Settings are additive.** Defaults live in code, settings files hold only overrides, new settings never break an old file, and unknown keys warn and are not an error.

## Package boundary

`packages/subagents` depends only on the Pi SDK and must not import from `packages/argonyx`. It receives its logger and every hook as parameters and holds no global state. This keeps it extractable as a Pi extension after Stage 4. Enforce the boundary with pnpm's strict dependency layout and a Biome restricted-imports rule.

## Designing interfaces

- When a spec defines an interface with more than one expected implementation, plan at least two substantially different concrete implementations for it. One implementation tends to overfit the interface.
- A test double does not count as a concrete implementation. (`FakeGit` is a fake of `Git`, kept honest by the shared contract it passes alongside `nodeGit`.)
- Treat the interface as provisional until the second implementation passes the shared contract tests. The interface spec names the planned implementation specs and the shared contract tests. For `IssueSource` and `CodeHost` these are the `gh` provider and the local file provider, with a remote tracker such as Jira as a later stress test.

## Configuration and policy

- The application imposes no provider or model restrictions. Corporate policy is the operator's responsibility through configuration. An optional `allowed_models` setting exists and is empty by default.
- Models are chosen by the agent (a tier, or an explicit model), never by the harness (the engine only resolves a tier through the active profile). A profile is a named tier-to-model map.
- Never log, print, or commit secrets, and never put them in command-line arguments. Transcripts and logs pass through the shared redaction filter first.

## Node and TypeScript conventions

- Node 26 is the development pin (`.node-version`). Both packages require `>=24`, the oldest line inside the LTS window. Do not use features newer than Node 24 unless CI on 24 passes. CI runs both packages on Node 24 and 26.
- pnpm workspace, pinned through the `packageManager` field. Do not use npm or yarn.
- ESM only. TypeScript is strict, with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, and `erasableSyntaxOnly`. Do not use enums, namespaces, or constructor parameter properties.
- Validate data at boundaries with `typebox` schemas. Parse YAML with `yaml`. Use `node:sqlite` behind the repository layer, with numbered migrations.
- Logging is pino, created in one `logger` module with `project_id`, `run_id`, and `step_id` bindings. Other modules import that module and never import pino directly.
- Exceptions are for programmer errors and unexpected I/O failures. The run boundary catches them and records the run as failed.
- Tests use Vitest. Biome handles linting and formatting.
- New dependencies need a one-line justification in the PR and an MIT, Apache-2.0, BSD, or ISC license. Pi packages are pinned to an exact version and upgraded deliberately.
- CI runs Windows, and local work is on macOS, so a Windows failure only shows up after a push. Do not compare paths as strings with `/` or `\\`: build them with `node:path`, and when a test checks a path in output, accept both separators. Do not assume `\n` line endings from files git or a tool wrote, `sh`, `.sh` scripts, `chmod` modes, or case-sensitive file names. Before pushing, grep the diff for hard-coded path separators and for OS assumptions.
- **Unit tests** (`packages/*/test`, run by `pnpm test` and `pnpm check`, and by CI on every push) are fast and hermetic. The code under test never reaches git, `gh`, or any other external tool or system the application itself uses, and no unit test builds a real repository, needs the network, or needs credentials. This is about isolating the code under test: a test may still run a tool as its own instrument to check an artifact the application produced or a rule the repository enforces (for example, running the linter over a generated file to prove the lint rule rejects it, as `packages/subagents/test/boundary.test.ts` does). The linter is then the measuring tool, not part of the application being tested. Such a test stays hermetic and fast, uses no network or credentials, and never uses a tool the application depends on at runtime. Code that needs git, GitHub, or another outside service reaches it through an interface passed in by dependency injection (`Git`, `Worktree`, the provider interfaces), and its unit tests use an in-memory fake. Every unit test uses `FakeGit` (`packages/argonyx/test/support/fake-git.ts`) for git; its header lists what it supports. Gate and setup commands run through an injectable `ProcessRunner` (`src/gates/process.ts`); unit tests pass `fakeCommands()` (`test/support/fake-commands.ts`), and real shells and process-kill behavior are tested in `test-integration/gates.test.ts`. Do not add per-file timeout overrides to hide a slow test: a slow unit test means something real is being touched.
- **The `Git` contract** lives in `test/support/git-contract.ts` and is written against the interface only. The unit suite runs it on `FakeGit`; the integration suite runs it on the real implementation, so the fake cannot drift from git. When the application starts relying on a new git behavior, add it to the contract.
- **Integration tests** (`packages/*/test-integration`, run by `pnpm test:integration`) exercise a real external tool against a local stand-in (the real `nodeGit` against a temporary repository and a local bare remote). They are the only tests that may spawn git, they test only the thin real implementation behind an interface (never application logic), and they stay few. They are not part of `pnpm check`. CI runs them nightly, on demand, and on pull requests that change the real git implementation, its contract or the integration tests (a path-filtered trigger, so ordinary pushes skip them; `.github/workflows/integration.yml`), not on every push. They are not skipped or gated by an environment variable; they are a separate suite with its own command. A failing nightly run is fixed like any failing build.
- Every test runs unattended. There are no manual tests, no tests gated by an environment variable, and no skipped tests (`skip`, `skipIf`, `todo`). If a behavior cannot be tested automatically, report that instead of adding a test that never runs.

## Test-driven development

Tests come from the spec, not from the code.

- Write each test from the spec's acceptance criteria (and its `Verify:` lines) before writing the code that satisfies it. Watch it fail for the expected reason, then write the code to make it pass.
- Derive expected values from the spec, never from running the code and copying its output. A test written after the code treats the code as the spec and does not check that the behavior is correct.
- Every acceptance criterion has at least one test that names it, so a reviewer can trace criterion to test. If a criterion cannot be tested, report that as a spec problem.
- When a spec is silent or ambiguous on a behavior, stop and ask or report it. Do not pin down whatever the code happens to do.
- A bug fix starts with a test that reproduces the bug and fails.
- Work in small red-green steps in plan-task order. Commits may group them, but the tests must be derivable from the spec alone.
- PR descriptions list which tests cover which acceptance criteria.

## Commands

Run from the repo root:

```
pnpm install
pnpm build
pnpm check      # format check, lint, typecheck, and unit tests. This is the gate.
pnpm test:integration   # real-tool tests against local stand-ins. Not part of the gate.
```

CI runs the same checks as `pnpm check` (format, lint, typecheck, unit tests, with tests across the OS and Node matrix) plus `pnpm audit` on every push. The integration suite runs on a nightly schedule, on demand, and on pull requests that change the real git implementation, its contract or the integration tests, not on every push. Keep changes scoped to the task. Do not refactor unrelated code.

## Commits and pull requests

- Conventional Commits, always. Husky and commitlint enforce this locally and CI checks it again, because hooks can be bypassed.
- Every PR references an issue (`Closes #<n>` where it completes one) and is squash-merged with the PR title as the commit message.
- Name the stage criteria a change advances in the PR description.
