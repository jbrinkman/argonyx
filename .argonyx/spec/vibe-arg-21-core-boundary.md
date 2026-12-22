# vibe-arg-21: The core boundary: a lint-enforced split from the CLI, one composition root, and no ambient state in core

Status: draft for owner review
Issue: none yet (created after review)
Epic: stage-3
Depends on: the MVP specs, all merged
Read first: `.argonyx/spec/README.md`, `.argonyx/map/tickets/core-api-and-client-boundary.md`
Advances: enabling. It keeps the audit trail (S4.5) readable by clients that are not Node programs, and it is the first of three boundary specs (21, 23, 24).

## 1. Goal

Argonyx will have several clients (the CLI now, a TUI and a GUI later, written in languages other than Node), and it may run on a host, in a container, or in the cloud. This spec makes the boundary real in the code that exists today, without a package split. After it, nothing outside `src/cli/` imports the CLI, core code never prints or reads ambient machine state, one `CoreDeps` object carries every root, the environment, the clock, the logger, `Git` and the executors into core, and `argonyx watch` is a thin client of a `createCore(deps)` function.

## 2. Decisions

Settled with the owner in `core-api-and-client-boundary` (2026-12-21). The table restates only what this spec builds.

| # | Decision |
|---|---|
| D1 | Enforcement is lint now and a package split later. A package split into `core`, `cli`, `tui` and `gui` waits for a second Node client or for extracting the core into a container image. Non-Node clients never import the core, so they do not force it. |
| D2 | "Core" is every file under `packages/argonyx/src/` except `src/cli/`, `src/logger.ts` and the three real-implementation veneers listed in D5. Core follows five rules: every filesystem root is injected; no ambient reads (`process.env`, `process.platform`, `process.cwd`, `homedir`, `tmpdir`); nothing persisted depends on a host path; state lives on a local volume; core never prints. |
| D3 | One dependency bundle, `CoreDeps`, is built once in `cli/main.ts` by `realCoreDeps()` (the only place that reads `process.env`, `process.platform`, `homedir()` and `tmpdir()`), and passed down. It carries `env`, `platform`, `home`, `tmpDir`, `now`, `logger`, `git`, `exec`, `processRunner` and `shell` (D6). `PathEnv` becomes the path subset of it. Tests build it from fakes. |
| D4 | `createCore(deps)` is the composition root. Its first and only operation in this spec is `watch`, the wiring now in `cli/watch.ts`. The other commands keep their logic where it lives and receive `CoreDeps`; spec 23 turns them into typed operations. `watch` returns a typed `WatchOutcome` and reports through a `CoreNotice` sink; it never prints. |
| D5 | The veneers are the files whose job is to touch the machine: `src/git/node-git.ts`, `src/config/exec.ts` (`nodeExec`) and `src/gates/process.ts` (`runProcess`, the real `ProcessRunner`). They may import `node:child_process` (AGENTS.md already says so for git), but they do not read `process.env` or `process.platform` themselves: each takes its base environment and platform as parameters (`nodeGit({ env })`, `nodeExec({ env })`, and the factory `nodeProcessRunner({ platform })` that replaces the `runProcess` function) built from `CoreDeps` in `cli/main.ts`. Their lint exception is for `child_process` only. |
| D6 | The executor seam: gates and setup commands already run through `ProcessRunner` (`src/gates/process.ts`). Agent shells run through Pi's `bash` tool. `AgentRunSpec` in `packages/subagents` gains an optional `bashOperations` (Pi's `BashOperations`, a type from the Pi SDK, so the package boundary holds). The runner passes it to `createBashToolDefinition` in place of `createLocalBashOperations()`, still wrapped by the existing deadline. `CoreDeps.shell` carries it into every agent step. The default is the local operations, so behavior does not change. A sandbox (issue 55, its own later ticket) replaces `processRunner` and `shell`; this spec decides no sandbox scope. |
| D7 | `src/logger.ts` stays the one module that imports pino, and it is the second composition-side file with `cli/`. It stops reading `process.env`: `createRootLogger({ level, pretty, destination })` takes its settings, and `cli/main.ts` passes `LOG_LEVEL` and `NODE_ENV` from `realCoreDeps()`. The `rootLogger` singleton goes. Core already receives a logger by parameter; only `cli/watch.ts` and `cli/project.ts` import `rootLogger` today. |
| D8 | The audit found eleven files that read ambient state, three more than the ticket's list of eight: `src/gates/process.ts` (`process.platform`), `src/plan/checkpoint.ts` and `src/engine/agent-step.ts` (`tmpdir()`). Each file's disposition is in section 5. |
| D9 | Where a persisted value depends on the host, that is checked by test, not by lint: the store holds a project's repository path only in the `projects.yaml` record (spec 19), never in a run, step or event row. If the test finds a violation, this spec fixes it. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Nothing outside `src/cli/` imports `src/cli/`; core neither prints nor reads ambient state; enforced by Biome and by a boundary test | `boundary-rules` |
| R2 | The eleven files are fixed or kept as documented veneers | `ambient-audit` |
| R3 | `CoreDeps` and `realCoreDeps()`; `PathEnv` is derived from it; temp roots injected | `core-deps` |
| R4 | The executor seam: `bashOperations` on `AgentRunSpec`, `CoreDeps.shell` and `processRunner` | `executor-seam` |
| R5 | `createCore(deps).watch(...)` replaces the wiring in `cli/watch.ts`, with a typed outcome and a notice sink | `create-core` |
| R6 | A persisted-host-path test | `ambient-audit` |
| R7 | Docs describe the boundary, the rules and the veneers | `docs` |

## 4. Deferred work

none. Non-goals: a package split; typed operations for any command other than `watch` (spec 23); a wire protocol (spec 24); choosing a sandbox scope (issue 55, to be charted); reading no environment at all in `cli/` (the CLI is allowed to read it, once, in `realCoreDeps()`).

## 5. Design

**Boundary rules.** In `biome.json`, a new override for `packages/argonyx/src/**` (excluding `src/cli/**`, `src/logger.ts`, and the veneers for the `child_process` exception only) turns on `noProcessEnv`, `noConsole` and `noRestrictedImports`. The last one forbids any import path ending in `/cli/` or `/cli/*`, and the names `homedir` and `tmpdir` from `node:os`. Biome cannot restrict member access such as `process.cwd()`, so `test/boundary.test.ts`, modeled on `packages/subagents/test/boundary.test.ts`, scans every core source for `process.cwd`, `process.stdout`, `process.stderr`, `process.platform`, `process.argv`, `process.exit`, `process.exitCode`, `process.on(`, `process.off(` and `process.env`, and fails naming the file and line. The test uses no git and no network.

**Disposition of the eleven files.**

| File | Reads | Disposition |
|---|---|---|
| `src/paths.ts` | `process.env`, `process.platform`, `homedir()` as defaults | Fields of `PathEnv` become required. No defaults. `realCoreDeps()` supplies them. |
| `src/db/open.ts` | the same, in `defaultDbPath` | `defaultDbPath` is removed. `openStore(path, options)` requires a path. |
| `src/logger.ts` | `LOG_LEVEL`, `NODE_ENV`, fd 2 | D7. |
| `src/gates/env.ts` | `process.env` as a default parameter | The parent environment is required. |
| `src/gates/shell.ts` | `process.env.PATH`, `process.platform` | `onPath(name, { env, platform })`. |
| `src/gates/process.ts` | `process.platform` | `runProcess` becomes the factory `nodeProcessRunner({ platform })` (D5). |
| `src/config/exec.ts` | `process.env` | `nodeExec({ env })` (D5). |
| `src/providers/github/exec.ts` | `process.env`, in `inheritedEnv()` | The injected `ExecFn` already merges its base environment, so `inheritedEnv()` is removed. |
| `src/git/node-git.ts` | `process.env` | `nodeGit({ env })` (D5). |
| `src/plan/checkpoint.ts` | `tmpdir()` | Takes `tmpDir` from `CoreDeps`. |
| `src/engine/agent-step.ts` | `tmpdir()` | Takes `tmpDir` from `CoreDeps`. |

**Composition.** `src/core/create-core.ts` exports `createCore(deps: CoreDeps): Core`. `Core.watch(options, signal, notices)` does what `watch()` in `cli/watch.ts` does today: acquire the lock, read the project list, user settings, project settings and library once, open the store, build `RunManager`, `RunScheduler` and `Watcher`, sweep, then poll once or until `signal` aborts. Every `deps.write(...)` becomes a `CoreNotice` (`{ level, code, message }`). Every `return fail(...)` becomes a `WatchOutcome` value: `{ ok: true }` or `{ ok: false, reason: "no_config_folder" | "lock_held" | "invalid_projects" | "config_inside_repo" | "invalid_settings" | "lock_lost", message }`. A lost lock aborts through the signal and ends with `lock_lost`. `cli/watch.ts` keeps the commander wiring, the SIGINT and SIGTERM handling (the second signal exits at once), `--once`, printing notices, and setting `process.exitCode` from the outcome.

**Tests.** `FakeGit` and `fakeCommands()` stay the doubles. `createCore` is tested with the existing watcher test support: a fake `IssueSource`, a temp-file store and a controlled clock. A test passes a `CoreDeps` whose `env` and roots are unique temp values and asserts that nothing else was touched.

## 6. Relevant Files

`biome.json`, `packages/argonyx/src/cli/main.ts`, `watch.ts`, `project.ts`, `src/core/` (new), `src/paths.ts`, `src/logger.ts`, `src/db/open.ts`, `src/gates/env.ts`, `shell.ts`, `process.ts`, `src/config/exec.ts`, `src/providers/github/exec.ts`, `src/git/node-git.ts`, `src/plan/checkpoint.ts`, `src/engine/agent-step.ts`, `packages/subagents/src/isolation.ts`, `types.ts`, `packages/argonyx/test/boundary.test.ts` (new), `docs/core-boundary.md` (new), `docs/watcher.md`, `AGENTS.md`.

## 7. Step-by-step breakdown

1. Write `test/boundary.test.ts` and the Biome override. The test fails on the eleven files.
2. Add `CoreDeps` and `realCoreDeps()`, derive `PathEnv`, and move the ambient reads out of the eleven files one by one until the boundary test passes.
3. Add `bashOperations` to `AgentRunSpec` and thread `CoreDeps.shell` and `processRunner` to the engine.
4. Add `createCore` and move the `watch` wiring into it.
5. Rewrite `cli/watch.ts` as a thin client and `cli/main.ts` to build `CoreDeps` once.
6. Write `docs/core-boundary.md`, update `docs/watcher.md`, and add the boundary rule to `AGENTS.md` (the owner reviews that edit).

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: boundary-rules
    agent: builder
    description: Write the boundary test and the Biome override that forbid core from importing the CLI, printing, or reading ambient machine state. The test fails first on the files in the audit.
    dependencies: []
    acceptance_criteria:
      - A core file that imports a path under cli/ fails lint
      - A core file that reads process.env, process.platform, process.cwd, homedir or tmpdir, or writes to stdout or stderr, fails the boundary test and names the file and line
      - The veneers and the logger are exempt only for child_process and pino respectively
    scope:
      - biome.json
      - packages/argonyx/test/boundary.test.ts
  - id: core-deps
    agent: builder
    description: Add CoreDeps and realCoreDeps, make PathEnv fields required, and inject the temp root, so cli/main.ts is the only place that reads the machine.
    dependencies: [boundary-rules]
    acceptance_criteria:
      - realCoreDeps is the only function that reads process.env, process.platform, homedir and tmpdir
      - A test builds CoreDeps from fakes and runs path resolution with it, touching no real directory
      - defaultDbPath is gone and openStore requires a path
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/paths.ts
      - packages/argonyx/src/db/open.ts
      - packages/argonyx/src/cli/main.ts
      - packages/argonyx/test
  - id: ambient-audit
    agent: builder
    description: Fix each file in the audit table (or keep it as a documented veneer), and add the test that no run, step or event row holds a repository path.
    dependencies: [core-deps]
    acceptance_criteria:
      - Each of the eleven files in the audit table is fixed as the table says and the boundary test passes
      - nodeGit, nodeExec and nodeProcessRunner take their base environment or platform as parameters and read no ambient state
      - After a run against a fake provider, no run, step or event row contains the repository path
    scope:
      - packages/argonyx/src
      - packages/argonyx/test
  - id: executor-seam
    agent: builder
    description: Add the optional bashOperations to AgentRunSpec in the subagents package and carry CoreDeps.shell and processRunner to every agent step, gate and setup command.
    dependencies: [core-deps]
    acceptance_criteria:
      - A spec with no bashOperations runs the local operations and behaves as before
      - A spec with bashOperations runs every bash command through them, still under the existing deadline
      - packages/subagents still imports nothing from packages/argonyx and depends only on the Pi SDK
      - Gates and setup commands run through the processRunner in CoreDeps
    scope:
      - packages/subagents/src
      - packages/subagents/test
      - packages/argonyx/src/engine
      - packages/argonyx/src/gates
      - packages/argonyx/test
  - id: create-core
    agent: builder
    description: Add createCore and Core.watch with a typed WatchOutcome and a CoreNotice sink, and reduce cli/watch.ts to a thin client.
    dependencies: [ambient-audit, executor-seam]
    acceptance_criteria:
      - Core.watch never prints and never reads the process environment
      - Each refusal that cli/watch.ts reports today (no config folder, lock held, invalid project list, config folder inside a repository, invalid settings, lost lock) is a distinct WatchOutcome reason with the same message text
      - With the same fakes, watch --once admits and finishes the same runs as before
      - cli/watch.ts holds only argument parsing, signal handling, notice printing and the exit code
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/cli
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/core-boundary.md and update docs/watcher.md and AGENTS.md for the boundary, the five rules, the veneers and CoreDeps.
    dependencies: [create-core]
    acceptance_criteria:
      - docs/core-boundary.md states the five rules, the veneer list, the client definition and when the package split becomes worth doing
      - docs/watcher.md says the watch logic lives in the core and the CLI renders it
    scope:
      - docs
      - AGENTS.md
```

## 9. Validation

`pnpm check` (the boundary test runs in it) and `pnpm test:integration`. Then by hand: `argonyx watch --once` against a file-provider project, the same output as before; `LOG_LEVEL=debug argonyx watch --once` still changes the log level; and temporarily add `console.log("x")` to a core file and see `pnpm lint` fail.

## 10. Stage criteria

Enabling. It advances none directly. It protects S4.5 (audit trail) by making every client read the same store through the same boundary, and it keeps the S3 eval runner (a core module with a progress sink) free of terminal and environment dependencies.

## 11. Risks

Removing the `defaultDbPath` and the `PathEnv` defaults touches many tests that call path helpers with no argument; the compiler finds each one. `process.platform` inside `nodeProcessRunner` governs how a process tree is killed, and a wrong injected value would break timeouts on Windows, so the CI matrix on Windows must pass before merge. Pi's `BashOperations` is public in the pinned version today; if an upgrade changes it, the seam is the one place to adapt.
