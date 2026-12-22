Issue: arg-125
project_id: 5c664246-511d-4bb7-88a5-dd0c45a2f4ee
alias: arg

# Split core from the CLI: lint-enforced boundary and createCore

## Goal

Make the boundary between core and the CLI real without a package split. Nothing outside `src/cli/` imports the CLI. Core never prints and never reads ambient machine state (`process.env`, `process.platform`, `process.cwd`, `homedir`, `tmpdir`). One `CoreDeps` object, built once by `realCoreDeps()` in `cli/main.ts`, carries every root and executor into core. `argonyx watch` becomes a thin client of `createCore(deps).watch(...)`.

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

- **Boundary rules (done).** `biome.json` override for `packages/argonyx/src/**` (excluding `src/cli/**`). `packages/argonyx/test/boundary.test.ts` carries the tags `[boundary-rules]` and `[ambient-audit]`.
- **CoreDeps (done).** `src/core/deps.ts` holds `CoreDeps` and `pathEnvOf()`. `realCoreDeps` lives in `src/cli/real-core-deps.ts`. `PathEnv` fields are required, `defaultDbPath` is removed, and `openStore(path, ...)` requires a path.
- **Ambient audit (done).** The eleven files are fixed. `Machine` (`src/core/machine.ts`) carries `env`, `platform`, `tmpDir` and `processRunner`. The host-path test is `test/runs/host-path.test.ts`.
- **Executor seam (partly done).** Done: `AgentRunSpec.bashOperations` in `packages/subagents/src/types.ts`, wired in `isolation.ts` under `toolTimeoutMs`. `EngineDeps.shell` is passed to every agent step in `engine/agent-step.ts`. Gates and setup already use `Machine.processRunner`. Remaining: add optional `shell?: BashOperations` to `Machine`, set `shell` from `w.machine.shell` in `buildEngineDeps` (`runs/engine-wiring.ts`) only when defined (`exactOptionalPropertyTypes`), and add a test in `test/runs/` tagged `[executor-seam]`. `cli/main.ts` leaves the shell unset (local shell).
- **createCore.** `src/core/create-core.ts` exports `createCore(deps): Core`. `Core.watch(options, signal, notices)` does what `watch()` in `cli/watch.ts` does today. Each write becomes a `CoreNotice` `{ level, code, message }`. Each refusal becomes `{ ok: false, reason, message }`, with reason one of `no_config_folder`, `lock_held`, `invalid_projects`, `config_inside_repo`, `invalid_settings`, `lock_lost`, and the message text unchanged. `cli/watch.ts` keeps commander wiring, signals, `--once`, notice printing and the exit code. Tests are tagged `[create-core]`.
- **Existing tests that must change:**
  - `test/watcher/cli-watch.test.ts` asserts `watch --once` output, which must stay the same.
  - `test/watcher/settings-at-start.test.ts` asserts that `cli/watch.ts` reads settings and library. The reader moves to `core/create-core.ts`.
  - `test/runs/rig.ts` and `test/support/fake-commands.ts` use `Machine` and `ProcessRunner`.
  - `packages/subagents/test/isolation.test.ts`, `bash-deadline.test.ts` and `boundary.test.ts` cover bash wiring, the deadline and the package boundary.
- Constraints: git only through `Git`. Use `node:path` for paths. Watch output and exit codes are unchanged. The `AGENTS.md` edit is the boundary rule only.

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

The `process.env` grep matches only under `src/cli/`. `grep` finds no new git process spawn outside `src/git/node-git.ts`. The PR description maps each criterion to a named test. The `watch --once` test compares output before and after for the same fakes.

## Tasks

1. **boundary-rules** (builder, done).
2. **core-deps** (builder, done).
3. **ambient-audit** (builder, done).
4. **executor-seam** (builder). Carry `shell` through `Machine` and `buildEngineDeps`, and add the wiring test.
   - Acceptance: an unset shell leaves `EngineDeps.shell` undefined. A `Machine` shell reaches `EngineDeps.shell`. The subagents `[executor-seam]` and boundary tests pass.
   - Scope: `packages/subagents/src/**`, `packages/subagents/test/**`, `packages/argonyx/src/engine/**`, `packages/argonyx/src/gates/**`, `packages/argonyx/src/core/machine.ts`, `packages/argonyx/src/runs/engine-wiring.ts`, `packages/argonyx/src/cli/main.ts`, `packages/argonyx/test/**`.
5. **create-core** (builder). Depends on executor-seam. Scope: `packages/argonyx/src/core/**`, `packages/argonyx/src/cli/**`, `packages/argonyx/test/**`.
6. **docs** (documenter). Scope: `docs/**`, `AGENTS.md`.
7. **validate-change** (validator). Read-only validation of the whole change.

```argonyx-plan
summary: boundary-rules, core-deps and ambient-audit are done and kept as they
  were. executor-seam is finished with a wider scope so the shell flows Machine
  to buildEngineDeps to EngineDeps. Then create-core, docs and validation.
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
    description: Finish core-deps. paths.ts (required PathEnv fields) and db/open.ts
      (defaultDbPath removed, openStore and openReadOnlyStore require a path)
      are already edited. Create packages/argonyx/src/core/deps.ts with CoreDeps
      and realCoreDeps(), the only machine reader, call it once in cli/main.ts.
      Thread the required pathEnv through cli/init.ts, config.ts,
      config-folder.ts, update.ts, validate.ts, watch.ts, project.ts, prune.ts,
      export.ts and main.ts so typecheck passes; cli/export.ts takes a db path
      from deps. Update tests that use path helpers or defaultDbPath
      (db/open.test.ts, config/paths.test.ts, config/cli-helpers.ts,
      config/config-location.test.ts).
    dependencies:
      - boundary-rules
    acceptance_criteria:
      - realCoreDeps is the only function in packages/argonyx/src that reads
        process.platform, homedir and tmpdir, and the only one outside src/cli
        that reads process.env
      - defaultDbPath no longer exists and openStore requires a path argument
      - A test builds CoreDeps from fakes and resolves paths with it, touching
        no real directory
      - All CLI commands receive a required pathEnv and the package typechecks
    scope:
      - packages/argonyx/src/core/**
      - packages/argonyx/src/cli/**
      - packages/argonyx/src/paths.ts
      - packages/argonyx/src/db/open.ts
      - packages/argonyx/test/**
  - id: ambient-audit
    agent: builder
    description: "Fix each remaining file per the audit in the spec Design: logger
      createRootLogger with settings and no rootLogger singleton, gates/env
      parent env required, gates/shell onPath(name,{env,platform}),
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
      - packages/argonyx/src/**
      - packages/argonyx/test/**
      - packages/argonyx/test-integration/**
  - id: executor-seam
    agent: builder
    description: "Finish the executor seam. The subagents side
      (AgentRunSpec.bashOperations in isolation.ts under the toolTimeoutMs
      deadline) and EngineDeps.shell into agent steps are already in the
      worktree uncommitted; keep them. Add optional `shell?: BashOperations` to
      Machine in core/machine.ts. In runs/engine-wiring.ts buildEngineDeps, set
      EngineDeps.shell from w.machine.shell only when defined
      (exactOptionalPropertyTypes). Leave cli/main.ts unset unless it needs a
      type fix. Add a test under packages/argonyx/test/runs/ tagged
      [executor-seam] proving a Machine shell reaches EngineDeps.shell and gates
      and setup run through Machine.processRunner. Keep the subagents
      [executor-seam] and boundary tests passing."
    dependencies:
      - ambient-audit
    acceptance_criteria:
      - A spec with no bashOperations runs the local operations as before
      - A spec with bashOperations runs every bash command through them and
        still under the toolTimeoutMs deadline
      - A test shows Machine.shell is passed to EngineDeps.shell by
        buildEngineDeps, and an unset shell leaves EngineDeps.shell undefined
      - Gates and setup commands run through Machine.processRunner
      - packages/subagents imports nothing from packages/argonyx and depends
        only on the Pi SDK
    scope:
      - packages/subagents/src/**
      - packages/subagents/test/**
      - packages/argonyx/src/engine/**
      - packages/argonyx/src/gates/**
      - packages/argonyx/src/core/machine.ts
      - packages/argonyx/src/runs/engine-wiring.ts
      - packages/argonyx/src/cli/main.ts
      - packages/argonyx/test/**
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
      - packages/argonyx/src/core/**
      - packages/argonyx/src/cli/**
      - packages/argonyx/test/**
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
      - docs/**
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
