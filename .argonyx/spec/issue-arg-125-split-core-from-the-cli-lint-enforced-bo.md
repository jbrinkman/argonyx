Issue: arg-125
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Split core from the CLI: lint-enforced boundary and createCore

## Goal

Make the boundary between core and the CLI real without a package split. Nothing outside `src/cli/` imports the CLI. Core never prints and never reads ambient machine state (`process.env`, `process.platform`, `process.cwd`, `homedir`, `tmpdir`). One `CoreDeps` object, built once by `realCoreDeps()` in `cli/main.ts`, carries every root and executor into core. `argonyx watch` becomes a thin client of `createCore(deps).watch(...)`. The full design is in this file.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A core file that imports a path under `cli/` fails lint, and a core file that reads `process.env`, `process.platform`, `process.cwd`, `homedir` or `tmpdir`, or writes to stdout or stderr, fails the boundary test and names the file and line | boundary-rules, validate-change |
| AC2 | `realCoreDeps` is the only function that reads the machine, `defaultDbPath` is gone, and `openStore` requires a path | core-deps, ambient-audit, validate-change |
| AC3 | Each of the eleven files is fixed as the spec's audit table says, and `nodeGit`, `nodeExec` and `nodeProcessRunner` read no ambient state | ambient-audit, validate-change |
| AC4 | After a run against a fake provider, no run, step or event row contains the repository path | ambient-audit, validate-change |
| AC5 | A spec with no `bashOperations` runs the local operations as before, and a spec with them runs every bash command through them under the existing deadline | executor-seam, validate-change |
| AC6 | `packages/subagents` still imports nothing from `packages/argonyx` and depends only on the Pi SDK, and gates and setup commands run through the `processRunner` in `CoreDeps` | executor-seam, validate-change |
| AC7 | `Core.watch` never prints and never reads the process environment, each refusal `cli/watch.ts` reports today is a distinct `WatchOutcome` reason with the same message text, and `watch --once` admits and finishes the same runs as before with the same fakes | create-core, validate-change |
| AC8 | `docs/core-boundary.md` states the five rules, the veneer list, the definition of a client and when the package split becomes worth doing | docs, validate-change |
| SC1 | Biome rules and `test/boundary.test.ts` that forbid core from importing the CLI, printing, or reading ambient state. | boundary-rules |
| SC2 | `CoreDeps` and `realCoreDeps()` (the only reader of the machine, called in `cli/main.ts`), required `PathEnv` fields, and an injected temp root. | core-deps |
| SC3 | Fix or document each of the eleven files, so `nodeGit`, `nodeExec` and `nodeProcessRunner` take their environment or platform as parameters. | ambient-audit |
| SC4 | The executor seam: optional `bashOperations` on `AgentRunSpec`, and `CoreDeps.shell` and `processRunner` carried to every agent step, gate and setup command. | executor-seam |
| SC5 | `createCore(deps).watch(...)` with a typed `WatchOutcome` and a `CoreNotice` sink, and a `cli/watch.ts` reduced to argument parsing, signals and rendering. | create-core |
| SC6 | `docs/core-boundary.md`, an update to `docs/watcher.md`, and the boundary rule in `AGENTS.md` (the owner reviews that edit). | docs |
| CN1 | Tests are written from these criteria first and seen failing (AGENTS.md test-driven development) | boundary-rules, core-deps, ambient-audit, executor-seam, create-core, validate-change |
| CN2 | Git is reached only through the `Git` interface, built once in `cli/main.ts` | core-deps, ambient-audit, validate-change |
| CN3 | Paths are built with `node:path` and no test assumes a path separator or line ending, because CI runs Windows | boundary-rules, ambient-audit, create-core, validate-change |
| CN4 | User-visible output and exit codes of `argonyx watch` do not change | create-core, validate-change |

## Deferred work

none

## Design

- **Boundary rules.** `biome.json` gets an override for `packages/argonyx/src/**` (excluding `src/cli/**`, `src/logger.ts`, and the veneers `git/node-git.ts`, `config/exec.ts`, `gates/process.ts` for the `child_process` exception only). It turns on `noProcessEnv`, `noConsole` and `noRestrictedImports` (no import path ending in `/cli/` or `/cli/*`; no `homedir` or `tmpdir` from `node:os`). `packages/argonyx/test/boundary.test.ts` (new, modeled on `packages/subagents/test/boundary.test.ts`) scans core sources for `process.cwd`, `process.stdout`, `process.stderr`, `process.platform`, `process.argv`, `process.exit`, `process.exitCode`, `process.on(`, `process.off(` and `process.env`, naming file and line. Its tests carry the tags `[boundary-rules]` and `[ambient-audit]`. It uses no git and no network.
- **CoreDeps.** `src/core/` (new) holds `CoreDeps` (`env`, `platform`, `home`, `tmpDir`, `now`, `logger`, `git`, `exec`, `processRunner`, `shell`) and `realCoreDeps()`, the only reader of the machine, called in `cli/main.ts`. `PathEnv` fields become required and derive from `CoreDeps`.
- **Audit of the eleven files:**
  - `paths.ts`: required `PathEnv` fields, no defaults.
  - `db/open.ts`: remove `defaultDbPath`; `openStore(path, options)` and `openReadOnlyStore(path)` require a path. `cli/export.ts` uses `defaultDbPath` today and must pass a path from deps.
  - `logger.ts`: `createRootLogger({ level, pretty, destination })`; the `rootLogger` singleton goes. `cli/main.ts` passes `LOG_LEVEL` and `NODE_ENV` from `realCoreDeps()`. `cli/watch.ts` and `cli/project.ts` stop importing `rootLogger`.
  - `gates/env.ts`: the parent environment is required.
  - `gates/shell.ts`: `onPath(name, { env, platform })`.
  - `gates/process.ts`: `runProcess` becomes the factory `nodeProcessRunner({ platform })`. `gates/runner.ts` and `git/node-git.ts` import it.
  - `config/exec.ts`: `nodeExec({ env })`.
  - `providers/github/exec.ts`: remove `inheritedEnv()`.
  - `git/node-git.ts`: `nodeGit({ env })`.
  - `plan/checkpoint.ts` and `engine/agent-step.ts`: take `tmpDir` from `CoreDeps`.
- **Host path.** A new test checks that after a run against a fake provider no run, step or event row contains the repository path. If it finds a leak, fix it.
- **Executor seam.** `AgentRunSpec` in `packages/subagents/src/types.ts` gains optional `bashOperations` (Pi's `BashOperations`). `packages/subagents/src/isolation.ts` passes it to `createBashToolDefinition` in place of `createLocalBashOperations()`, still under the existing deadline (`toolTimeoutMs`). `CoreDeps.shell` is carried to every agent step and `CoreDeps.processRunner` to every gate and setup command. Tests are tagged `[executor-seam]`.
- **createCore.** `src/core/create-core.ts` exports `createCore(deps): Core`. `Core.watch(options, signal, notices)` does what `watch()` in `cli/watch.ts` does today. Each `deps.write` becomes a `CoreNotice` (`{ level, code, message }`). Each `fail` becomes `{ ok: false, reason, message }` with reason one of `no_config_folder`, `lock_held`, `invalid_projects`, `config_inside_repo`, `invalid_settings`, `lock_lost`. Message text is unchanged. `cli/watch.ts` keeps commander wiring, SIGINT and SIGTERM handling (the second signal exits at once), `--once`, notice printing and `process.exitCode`. Tests are tagged `[create-core]`.
- **Existing tests that must change with the code:**
  - `packages/argonyx/test/db/open.test.ts`: asserts `defaultDbPath` results and `openStore` calls.
  - `packages/argonyx/test/config/paths.test.ts`: asserts `defaultDbPath`.
  - `packages/argonyx/test/logger.test.ts`: asserts `rootLogger.level` follows `LOG_LEVEL`.
  - `packages/argonyx/test/providers/registry.test.ts`: uses `rootLogger` as its logger.
  - `packages/argonyx/test/gates/helpers.test.ts`: asserts `gateEnv` and `resolveShell` (parent env and `onPath` now take parameters).
  - `packages/argonyx/test/gates/runner.test.ts`: asserts gate env inherits `process.env`.
  - `packages/argonyx/test/config/cli-helpers.ts` and `packages/argonyx/test/config/config-location.test.ts`: build `PathEnv` (fields now required).
  - `packages/argonyx/test/watcher/cli-watch.test.ts`: asserts `watch --once` behavior through `cli/watch.ts`; output must stay the same.
  - `packages/argonyx/test/watcher/settings-at-start.test.ts`: asserts `cli/watch.ts` is the reader of `loadUserSettings`, `readProjectSettings` and `loadLibrary` (becomes `core/create-core.ts`).
  - `packages/argonyx/test/engine/agent-step.test.ts` and `packages/argonyx/test/plan/checkpoint.test.ts`: cover temp dirs that now come from `tmpDir`.
  - `packages/argonyx/test/providers/github/exec.test.ts`: asserts `runGh` env (no more `inheritedEnv`).
  - `packages/argonyx/test-integration/gates.test.ts`: calls `runProcess` and asserts env passthrough.
  - `packages/argonyx/test-integration/node-git.test.ts`: calls `nodeGit()`.
  - `packages/argonyx/test/support/fake-commands.ts` and `packages/argonyx/test/runs/rig.ts`: use the `ProcessRunner` type.
  - `packages/subagents/test/isolation.test.ts`, `packages/subagents/test/bash-deadline.test.ts` and `packages/subagents/test/boundary.test.ts`: cover bash tool wiring, the deadline and the package boundary.
- Constraints: git only through `Git`, built once in `cli/main.ts`. Paths use `node:path`, with no separator or line-ending assumptions. `argonyx watch` output and exit codes do not change. The `AGENTS.md` edit is the boundary rule only (the owner reviews it).

## Validation

```
pnpm --filter @argonyx/argonyx test boundary
grep -rn "process.env" packages/argonyx/src
pnpm --filter @argonyx/argonyx test
pnpm --filter @argonyx/subagents test
pnpm --filter @argonyx/subagents test boundary
pnpm --filter @argonyx/argonyx test watch
grep -c "^## " docs/core-boundary.md
pnpm check
```

The `[boundary-rules]` and `[ambient-audit]` tests pass. The `process.env` grep matches only under `src/cli/`. The host-path test passes. The `[executor-seam]` and `[create-core]` tests pass. The heading count is at least 4. `grep` finds no new git process spawn outside `src/git/node-git.ts`. `pnpm check` passes on the CI matrix including Windows. The PR description maps each criterion to a named test. The `watch --once` test compares output before and after for the same fakes.

## Tasks

1. **boundary-rules** (builder). Write `test/boundary.test.ts` and the Biome override. Scope: `biome.json`, `packages/argonyx/test/boundary.test.ts`.
2. **core-deps** (builder). Add `CoreDeps` and `realCoreDeps`, require `PathEnv` fields, inject the temp root, remove `defaultDbPath`, require a path in `openStore`. Scope: `packages/argonyx/src/core`, `paths.ts`, `db/open.ts`, `cli/main.ts`, `cli/export.ts`, `packages/argonyx/test`.
3. **ambient-audit** (builder). Fix each file in the audit and add the host-path test. Scope: `packages/argonyx/src`, `packages/argonyx/test`, `packages/argonyx/test-integration`.
4. **executor-seam** (builder). Add `bashOperations` and carry `shell` and `processRunner` through. Scope: `packages/subagents/src`, `packages/subagents/test`, `packages/argonyx/src/engine`, `packages/argonyx/src/gates`, `packages/argonyx/test`.
5. **create-core** (builder). Add `createCore` and `Core.watch`, and reduce `cli/watch.ts`. Scope: `packages/argonyx/src/core`, `packages/argonyx/src/cli`, `packages/argonyx/test`.
6. **docs** (documenter). Write `docs/core-boundary.md`, update `docs/watcher.md` and `AGENTS.md`. Scope: `docs`, `AGENTS.md`.
7. **validate-change** (validator). Read-only validation of the whole change.

```argonyx-plan
summary: Add lint and test boundary, CoreDeps with realCoreDeps, fix eleven
  ambient-state files, add bashOperations executor seam, add createCore.watch
  with typed outcome, then docs and validation.
tasks:
  - id: boundary-rules
    agent: builder
    description: Write packages/argonyx/test/boundary.test.ts (tags [boundary-rules]
      and [ambient-audit]) and the Biome override in biome.json forbidding core
      from importing cli/, printing, or reading ambient state. The test scans
      core sources for process.cwd, stdout, stderr, platform, argv, exit,
      exitCode, on(, off(, env and names file and line. Veneers exempt only for
      child_process, logger only for pino. Write tests first and see them fail.
    dependencies: []
    acceptance_criteria:
      - A core file importing a path under cli/ fails lint
      - A core file reading process.env, process.platform, process.cwd, homedir
        or tmpdir, or writing to stdout or stderr, fails the boundary test and
        the failure names the file and line
      - The veneers git/node-git.ts, config/exec.ts, gates/process.ts are exempt
        only for child_process and logger.ts only for pino
    scope:
      - biome.json
      - packages/argonyx/test/boundary.test.ts
  - id: core-deps
    agent: builder
    description: Add CoreDeps and realCoreDeps() in src/core, make PathEnv fields
      required, inject tmpDir, remove defaultDbPath, make openStore and
      openReadOnlyStore require a path (update cli/export.ts), and build
      CoreDeps once in cli/main.ts. Update tests that call path helpers or
      defaultDbPath (db/open.test.ts, config/paths.test.ts,
      config/cli-helpers.ts, config/config-location.test.ts).
    dependencies:
      - boundary-rules
    acceptance_criteria:
      - realCoreDeps is the only function in packages/argonyx/src that reads
        process.env, process.platform, homedir and tmpdir
      - defaultDbPath no longer exists and openStore requires a path argument
      - A test builds CoreDeps from fakes and resolves paths with it, touching
        no real directory
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/paths.ts
      - packages/argonyx/src/db/open.ts
      - packages/argonyx/src/cli/main.ts
      - packages/argonyx/src/cli/export.ts
      - packages/argonyx/test
  - id: ambient-audit
    agent: builder
    description: "Fix each of the eleven files per the audit in the spec Design:
      logger createRootLogger with settings and no rootLogger singleton,
      gates/env parent env required, gates/shell onPath(name,{env,platform}),
      gates/process nodeProcessRunner({platform}), config/exec nodeExec({env}),
      github/exec remove inheritedEnv, git/node-git nodeGit({env}),
      plan/checkpoint and engine/agent-step take tmpDir. Update callers, unit
      tests and integration tests (logger, registry, gates helpers and runner,
      github exec, checkpoint, agent-step, gates.test.ts, node-git.test.ts). Add
      the host-path test: no run, step or event row contains the repository
      path."
    dependencies:
      - core-deps
    acceptance_criteria:
      - Each of the eleven files is fixed as the spec Design audit says and the
        [ambient-audit] boundary tests pass
      - nodeGit, nodeExec and nodeProcessRunner take env or platform as
        parameters and read no ambient state
      - grep for process.env under packages/argonyx/src matches only under
        src/cli/
      - After a run against a fake provider, no run, step or event row contains
        the repository path
    scope:
      - packages/argonyx/src
      - packages/argonyx/test
      - packages/argonyx/test-integration
  - id: executor-seam
    agent: builder
    description: Add optional bashOperations (Pi BashOperations) to AgentRunSpec and
      pass it in subagents isolation.ts to createBashToolDefinition in place of
      createLocalBashOperations(), under the existing deadline. Carry
      CoreDeps.shell to every agent step and CoreDeps.processRunner to every
      gate and setup command. Add [executor-seam] tests in
      packages/subagents/test and keep its boundary test passing.
    dependencies:
      - core-deps
    acceptance_criteria:
      - A spec with no bashOperations runs the local operations as before
      - A spec with bashOperations runs every bash command through them and
        still under the toolTimeoutMs deadline
      - packages/subagents imports nothing from packages/argonyx and depends
        only on the Pi SDK
      - Gates and setup commands run through the processRunner in CoreDeps
    scope:
      - packages/subagents/src
      - packages/subagents/test
      - packages/argonyx/src/engine
      - packages/argonyx/src/gates
      - packages/argonyx/test
  - id: create-core
    agent: builder
    description: Add src/core/create-core.ts with createCore(deps).watch(options,
      signal, notices) returning a typed WatchOutcome and reporting CoreNotice
      values. Reduce cli/watch.ts to argument parsing, signals, notice printing
      and exit code. Add [create-core] tests including a watch --once output
      comparison with the same fakes. Update watcher/cli-watch.test.ts and
      watcher/settings-at-start.test.ts (the reader moves to
      core/create-core.ts).
    dependencies:
      - ambient-audit
      - executor-seam
    acceptance_criteria:
      - Core.watch never prints and never reads the process environment
      - Each refusal cli/watch.ts reports today (no config folder, lock held,
        invalid project list, config folder inside a repository, invalid
        settings, lost lock) is a distinct WatchOutcome reason with the same
        message text
      - With the same fakes, watch --once admits and finishes the same runs and
        prints the same output and exit code as before
      - cli/watch.ts holds only argument parsing, signal handling, notice
        printing and the exit code
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/cli
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/core-boundary.md (five rules, veneer list, definition of
      a client, when the package split becomes worth doing), update
      docs/watcher.md to say watch logic lives in core and the CLI renders it,
      and add the boundary rule to AGENTS.md.
    dependencies:
      - create-core
    acceptance_criteria:
      - docs/core-boundary.md states the five rules, the veneer list, the client
        definition and when the package split becomes worth doing, with at least
        4 headings starting with '## '
      - docs/watcher.md says the watch logic lives in the core and the CLI
        renders it
      - AGENTS.md contains the boundary rule
    scope:
      - docs
      - AGENTS.md
  - id: validate-change
    agent: validator
    description: "Read-only validation of the whole change against all acceptance
      criteria and constraints: boundary rules, audit, host-path test, executor
      seam, createCore, docs, no new git spawn, node:path use, unchanged watch
      output."
    dependencies:
      - docs
    acceptance_criteria:
      - Every requirement AC1 to AC8 and CN1 to CN4 is traced to a named test or
        document and confirmed
      - No file outside the declared task scopes changed
    scope:
      - .argonyx/spec/issue-arg-125-split-core-from-the-cli-lint-enforced-bo.md
coverage:
  - requirement_id: AC1
    requirement: A core file that imports a path under `cli/` fails lint, and a core
      file that reads `process.env`, `process.platform`, `process.cwd`,
      `homedir` or `tmpdir`, or writes to stdout or stderr, fails the boundary
      test and names the file and line
    tasks:
      - boundary-rules
      - validate-change
  - requirement_id: AC2
    requirement: "`realCoreDeps` is the only function that reads the machine,
      `defaultDbPath` is gone, and `openStore` requires a path"
    tasks:
      - core-deps
      - ambient-audit
      - validate-change
  - requirement_id: AC3
    requirement: Each of the eleven files is fixed as the spec's audit table says,
      and `nodeGit`, `nodeExec` and `nodeProcessRunner` read no ambient state
    tasks:
      - ambient-audit
      - validate-change
  - requirement_id: AC4
    requirement: After a run against a fake provider, no run, step or event row
      contains the repository path
    tasks:
      - ambient-audit
      - validate-change
  - requirement_id: AC5
    requirement: A spec with no `bashOperations` runs the local operations as
      before, and a spec with them runs every bash command through them under
      the existing deadline
    tasks:
      - executor-seam
      - validate-change
  - requirement_id: AC6
    requirement: "`packages/subagents` still imports nothing from `packages/argonyx`
      and depends only on the Pi SDK, and gates and setup commands run through
      the `processRunner` in `CoreDeps`"
    tasks:
      - executor-seam
      - validate-change
  - requirement_id: AC7
    requirement: "`Core.watch` never prints and never reads the process environment,
      each refusal `cli/watch.ts` reports today is a distinct `WatchOutcome`
      reason with the same message text, and `watch --once` admits and finishes
      the same runs as before with the same fakes"
    tasks:
      - create-core
      - validate-change
  - requirement_id: AC8
    requirement: "`docs/core-boundary.md` states the five rules, the veneer list,
      the definition of a client and when the package split becomes worth doing"
    tasks:
      - docs
      - validate-change
  - requirement_id: SC1
    requirement: Biome rules and `test/boundary.test.ts` that forbid core from
      importing the CLI, printing, or reading ambient state.
    tasks:
      - boundary-rules
  - requirement_id: SC2
    requirement: "`CoreDeps` and `realCoreDeps()` (the only reader of the machine,
      called in `cli/main.ts`), required `PathEnv` fields, and an injected temp
      root."
    tasks:
      - core-deps
  - requirement_id: SC3
    requirement: Fix or document each of the eleven files, so `nodeGit`, `nodeExec`
      and `nodeProcessRunner` take their environment or platform as parameters.
    tasks:
      - ambient-audit
  - requirement_id: SC4
    requirement: "The executor seam: optional `bashOperations` on `AgentRunSpec`,
      and `CoreDeps.shell` and `processRunner` carried to every agent step, gate
      and setup command."
    tasks:
      - executor-seam
  - requirement_id: SC5
    requirement: "`createCore(deps).watch(...)` with a typed `WatchOutcome` and a
      `CoreNotice` sink, and a `cli/watch.ts` reduced to argument parsing,
      signals and rendering."
    tasks:
      - create-core
  - requirement_id: SC6
    requirement: "`docs/core-boundary.md`, an update to `docs/watcher.md`, and the
      boundary rule in `AGENTS.md` (the owner reviews that edit)."
    tasks:
      - docs
  - requirement_id: CN1
    requirement: Tests are written from these criteria first and seen failing
      (AGENTS.md test-driven development)
    tasks:
      - boundary-rules
      - core-deps
      - ambient-audit
      - executor-seam
      - create-core
      - validate-change
  - requirement_id: CN2
    requirement: Git is reached only through the `Git` interface, built once in
      `cli/main.ts`
    tasks:
      - core-deps
      - ambient-audit
      - validate-change
  - requirement_id: CN3
    requirement: Paths are built with `node:path` and no test assumes a path
      separator or line ending, because CI runs Windows
    tasks:
      - boundary-rules
      - ambient-audit
      - create-core
      - validate-change
  - requirement_id: CN4
    requirement: User-visible output and exit codes of `argonyx watch` do not change
    tasks:
      - create-core
      - validate-change
```
