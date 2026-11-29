# vibe-arg-08: Settings and registry

Status: draft for owner review
Issue: #9
Epic: mvp
Depends on: vibe-arg-03, vibe-arg-04, vibe-arg-05, vibe-arg-06, vibe-arg-07
Read first: `.argonyx/spec/README.md`

## 1. Goal

Give Argonyx its configuration and its project registry: platform directories, the private config repo with user settings and the project list, the per-project settings read from a project's default branch, profiles (tier-to-model maps), and the commands that create and manage them (`argonyx init`, `project add`, `project list`). After this spec, Argonyx is a standalone multi-project application: it knows which repositories it manages, which provider serves each one, where everything lives on this machine, and what limits and gates apply, without ever storing a credential.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | A project is one Git repository with a generated, stable `project_id`. Name, local path, an issue-source block, a code-host block, and an alias are attributes, so renames and moves keep history. |
| D2 | Multi-project from day one. Nothing assumes a single project or a global singleton for config, the DB handle, or limits. |
| D3 | A private Git repository, the config repo, created by `argonyx init`, holds portable non-secret content: user settings, the project list, and the user library (initially empty). Machine-specific absolute paths live outside it in `paths.json` keyed by `project_id`. Each project repo keeps its own `.argonyx/` (project settings, project definitions, evals). |
| D4 | Argonyx never commits to the config repo or to a project. `init`, `project add`, and any suggested gates leave files uncommitted for a human to review and commit. |
| D5 | Argonyx core stores no credentials, not even references. The `gh` provider delegates all auth to `gh`. LLM provider auth stays with Pi. Unauthenticated providers are preferred. |
| D6 | The project alias is lowercase letters and digits only, 2 to 8 characters, starting with a letter, unique across the installation, proposed from the repo name, overridable. |
| D7 | Watcher-time settings and gates are read from the default branch of the project's checkout through git (`git show origin/<default>:.argonyx/settings.yaml`), never from the working tree, so an agent in a worktree cannot change the settings that apply to its run. |
| D8 | Settings are additive: defaults live in code, files hold only overrides, new settings never break an old file, an existing setting never changes meaning without a long deprecation warning, and unknown keys warn and are not an error. There is no settings migration command. |
| D9 | A profile is a named tier-to-model map of Pi `provider/model` ids. It holds no URL, key, or harness kind. One active profile per installation; precedence `--profile` flag, then `ARGONYX_PROFILE`, then `active_profile`. It is resolved once per run and snapshotted on the run. |
| D10 | Argonyx imposes no provider or model restrictions. `allowed_models` is optional, empty by default, and rejects resolved models not on a non-empty list. |
| D11 | Two concurrency caps: a global cap across all projects and a per-project cap. A project's settings may lower its cap, never raise it above the global cap. |
| D12 | Limits (`max_step_executions`, `max_attempts`, `max_iterations`, `max_rounds`, `step_timeout_seconds`) have defaults in user settings; a workflow or project can lower them but not raise them above a configured ceiling. |
| D13 | `project add` validates git and both providers through their preflight, mints the id, writes uncommitted files, adds an `.argonyx/worktrees/` entry to the repo's git exclude file (no tracked `.gitignore` change), and detects the stack to suggest gates. |
| D14 | Spec-chosen defaults, for owner review: config repo at the platform config directory (`argonyx`), overridable with `ARGONYX_CONFIG_REPO`; global cap 10, per-project cap 10 (the owner's value from months of Kairon use); `max_step_executions` 200, `max_attempts` 3, `max_iterations` 3, `max_rounds` 3, `step_timeout_seconds` 600 (ten minutes for a single step, owner decision); ceilings 500, 5, 5, 5, 7200; `max_replans` 2; `follow_up_limit` 5; `max_consecutive_interruptions` 3; `poll_interval_minutes` 1; `poll_max_backoff_minutes` 15 (owner decision; the other defaults were accepted as written). |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Platform directories (data, state, config repo) on Linux, macOS, and Windows | `paths` |
| R2 | `argonyx init` creates the config repo (settings, empty project list, empty user library), uncommitted | `init` |
| R3 | `UserSettings` schema with defaults, ceilings, profiles, caps, polling, additive validation | `user-settings` |
| R4 | Profile resolution, snapshot, hash, and `allowed_models` check | `profiles` |
| R5 | `ProjectSettings` schema (gates, routes, labels, polling overrides, protected paths, lowered limits, provider tuning) and `readProjectSettings` from the default branch with commit SHA | `project-settings` |
| R6 | `ProjectRecord` and the project list file; `paths.json` | `registry` |
| R7 | `project add` and `project list` with preflight, alias, exclude entry, gate suggestions | `project-commands` |
| R8 | User library source (config repo default branch with SHA) wired to the definitions loader; dirty config repo detection | `library-wiring` |
| R9 | Provider resolution for a project from its record, settings, and `paths.json` | `provider-resolution` |
| R10 | The DB path and directory logic use `paths`, replacing the spec 03 default | `paths` |

## 4. Deferred work

none. Non-goals: `fork`, `project move`, `project remove`, `project purge`, `argonyx update`, a settings migration command, per-project profile selection, `gh` account pinning.

## 5. Design

**Location.** `packages/argonyx/src/paths.ts` and `packages/argonyx/src/config/{user-settings.ts,project-settings.ts,profiles.ts,registry.ts,project-settings-reader.ts,gate-templates.ts,providers.ts,library.ts}`, CLI in `src/cli/{init.ts,project.ts}`.

**Paths (`paths.ts`).** `dataDir()` is `$XDG_DATA_HOME/argonyx` or `~/.local/share/argonyx` on Linux and macOS, `%LOCALAPPDATA%\argonyx` on Windows; `dbPath()` is `<dataDir>/argonyx.db`. `stateDir()` is `$XDG_STATE_HOME/argonyx` or `~/.local/state/argonyx`, `%LOCALAPPDATA%\argonyx\state` on Windows; `pathsFile()` is `<stateDir>/paths.json`. `configRepoPath()` is `$ARGONYX_CONFIG_REPO`, else `$XDG_CONFIG_HOME/argonyx` or `~/.config/argonyx`, `%APPDATA%\argonyx` on Windows. Every function takes an optional environment and home directory so tests never touch the real ones.

**Config repo layout.**

```
<configRepo>/
  settings.yaml       user settings (overrides only)
  projects.yaml       the project list
  agents/ skills/ workflows/   the user library (each with a .gitkeep)
  .gitignore          empty except a comment
```

**`argonyx init [--path <dir>]`.** Creates the directory, runs `git init -b main`, writes `settings.yaml` containing only a commented example (profiles and `active_profile`), `projects.yaml` as `projects: []`, and the library directories. Refuses if the target exists and is non-empty. Prints the path and the next step; commits nothing.

**User settings (`user-settings.ts`).**

```yaml
# settings.yaml (all keys optional; shown with the code defaults for reference)
active_profile: default
profiles:
  default:
    tiers:
      reasoning: provider/model-id
      build: provider/model-id
allowed_models: []
concurrency: { global: 10, per_project: 10 }
polling: { poll_interval_minutes: 1, poll_max_backoff_minutes: 15 }
limits:
  defaults: { max_step_executions: 200, max_attempts: 3, max_iterations: 3, max_rounds: 3, step_timeout_seconds: 600 }
  ceilings: { max_step_executions: 500, max_attempts: 5, max_iterations: 5, max_rounds: 5, step_timeout_seconds: 7200 }
max_replans: 2
follow_up_limit: 5
provider_extensions: []     # paths of Pi provider extensions (for example a CLI-backed provider) loaded into every agent session; non-certifying
max_consecutive_interruptions: 3
```

`loadUserSettings(configRepo)` returns `{ settings, warnings, errors }`: defaults merged under file values, unknown keys as warnings, type errors as errors, a default above its ceiling an error, `poll_interval_minutes` an integer of at least 1, `poll_max_backoff_minutes` an integer at least the interval. Missing file means all defaults.

**Resolved limits (`limits.ts`).** `resolveLimits({ userSettings, projectSettings, workflow, agent? })` returns, for every `LimitKey` in spec 09 (`max_step_executions`, `max_attempts`, `max_iterations`, `max_rounds`, `step_timeout_seconds`, `max_replans`, `follow_up_limit`, `max_consecutive_interruptions`, the two concurrency caps, and the per-construct keys `review_max_iterations`, `max_result_retries`, and `gate_timeout_seconds`), an object `{ value, source, locator, ceiling }`. `source` is one of `code_default`, `user_settings`, `project_settings`, `workflow`, `agent`, `step` (a step, policy, or review block in a workflow), or `gate` (a gate or setup entry in project settings), and `locator` is the file and key that set it (for example `settings.yaml: limits.defaults.step_timeout_seconds`, or `agents/builder/agent.md: timeout_seconds`). For every limit except the step timeout, the lowest applicable value wins and is never above the ceiling. The step timeout (`step_timeout_seconds`, the wall-clock time after which a running step is aborted and counted as a failed attempt) works differently: a step's own `timeout_seconds`, else the agent's `timeout_seconds`, else the settings default, gives the base value, which a workflow or project `step_timeout_seconds` may then only lower, and the ceiling is the absolute maximum. This provenance is what lets every limit notice (spec 09) say where the number came from and what to change.

**Profiles (`profiles.ts`).** `resolveProfile(settings, { flag, env })` applies the precedence and returns `{ name, tiers }` or an error value naming the unknown profile. `snapshotProfile(profile)` returns canonical JSON and its sha-256 hash (stored on the run). `isModelAllowed(settings, model)` is true when `allowed_models` is empty or contains the model. `missingTiers(profile, requiredTiers)` lists tiers an agent set uses that the profile does not map; the engine fails before a run with a message naming profile and tier.

**Project settings (`project-settings.ts`).** `.argonyx/settings.yaml` in a project repo:

```yaml
setup:
  - name: install
    run: pnpm install --frozen-lockfile
gates:
  after_each_task:
    - name: build
      run: pnpm build
  final:
    - name: check
      run: pnpm check
routing:
  routes:
    - match: { labels: [argonyx:research] }
      workflow: research
  default: issue-to-pr
labels:                  # marker to label overrides (GitHub); omitted markers keep defaults
  trigger: argonyx
polling: { poll_interval_minutes: 2, poll_max_backoff_minutes: 10 }
concurrency: { per_project: 1 }
limits: { max_attempts: 2 }        # lower only
protected_paths: ["docs/maturity-model/**", ".github/workflows/**"]
providers:
  issue_source: {}       # provider-specific tuning merged into the provider config
  code_host: {}
```

A setup entry is `{ name, run, shell?, timeout_seconds? }` and `setup` is an ordered list run once in each new worktree before any agent (spec 13 runs them, spec 10's runner executes them; they come from the default branch settings like gates, `timeout_seconds` defaults to 600). A gate is `{ name, run, shell?, when_changed?, timeout_seconds? }` (spec 10 defines how it runs; `timeout_seconds` defaults to 600). A route is `{ match: { labels?: string[], type?: string }, workflow }`; first match wins; `default` names the fallback workflow and defaults to `issue-to-pr`. `validateProjectSettings(settings, userSettings)` rejects a per-project cap above the global cap, limits above ceilings, a poll interval below 1, and malformed gates; unknown keys warn.

**Reading from the default branch (`project-settings-reader.ts`).** `readProjectSettings({ repoPath, exec })`: determine the default branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, else `main`, else `master`); prefer `origin/<default>` and fall back to the local `<default>` branch when there is no remote; `git show <ref>:.argonyx/settings.yaml` through `execFile` with an argument array; resolve the commit SHA with `git rev-parse <ref>^{commit}`. Returns `{ settings, commitSha, source: "origin" | "local", warnings }`; a missing file returns defaults; an invalid file returns an error value. It never reads the working tree.

**Registry files.** `projects.yaml`:

```yaml
projects:
  - project_id: 7f0c...        # randomUUID
    name: argonyx
    alias: arg
    issue_source: { kind: github, owner: jbrinkman, repo: argonyx }
    code_host:    { kind: github, owner: jbrinkman, repo: argonyx }
```

`paths.json`: `{ "projects": { "<project_id>": { "path": "/abs/repo", "provider_paths": { "issue_source": "/abs/dir" } } } }`. Helpers read and write both files atomically (temporary file and rename), validate with typebox, and preserve unknown keys. DB rows for the registry are written through the `Store` (`registerProject`, `recordProjectEvent`).

**`argonyx project add <path> [--name <n>] [--alias <a>] [--provider github|file] [--owner <o> --repo <r>]`.** Steps: resolve `<path>` to the repository top level with `git rev-parse --show-toplevel` (error if not a git repository); default the provider to `github` and parse `owner/repo` from the `origin` remote URL (HTTPS and SSH forms) unless flags give them; for `--provider file` use `file` for the issue source and `local` for the code host; propose an alias from the repo name (lowercase alphanumerics, first three characters, extended or suffixed with digits until unique and valid), or validate `--alias`; resolve both providers through the registry with a `ProviderContext` and run both preflights, refusing with the provider's reason on failure and registering nothing; mint `project_id` with `crypto.randomUUID()`; append the record to `projects.yaml` and the path to `paths.json`; `registerProject` and a `registered` event in the DB; add `.argonyx/worktrees/` to the file reported by `git rev-parse --git-path info/exclude` if it is not already there; detect the stack from marker files in the repo root (`go.mod`, `package.json`, any `*.csproj`) and, only if `.argonyx/settings.yaml` does not exist in the working tree, write a suggested `gates` block there from `gate-templates.ts` (uncommitted, never overwriting); print what was written and that nothing is committed. The command is idempotent per path: adding an already registered path reports it and changes nothing.

**Gate templates (`gate-templates.ts`).** Each template also suggests a `setup` list: Node with `pnpm-lock.yaml`: `pnpm install --frozen-lockfile`; Node with `package-lock.json`: `npm ci`; Go: `go mod download`; .NET: `dotnet restore`. Gates: Node with `pnpm-lock.yaml`: `after_each_task: [build: pnpm build]`, `final: [check: pnpm check]`; Node with `package-lock.json`: `npm run build` and `npm test`; Go: `go build ./...`, then `go vet ./...` and `go test ./... -count=1`; .NET: `dotnet build`, then `dotnet test`. Each is a starting point; the printed message says a human must review and commit it, and that until gates are committed to the default branch a run cannot pass QA.

**`argonyx project list`.** Prints a table of `project_id`, alias, name, path, provider kinds, and status (`unavailable` with the latest reason from `project_events`, `missing` when the path is gone, else `ok`). `--json` prints JSON.

**Provider resolution (`providers.ts`).** `resolveProjectProviders(record, projectSettings, paths, ctx)` merges the record's provider identity blocks, the settings' `labels` and `providers.*` tuning, and `paths.json` `provider_paths` into `ProviderContext.localPath`, then calls `resolveIssueSource` and `resolveCodeHost` from spec 05 after registering the built-in providers from `providers/builtin.ts`. Core code never reads provider-specific keys.

**Library wiring (`library.ts`).** `userLibrarySource(configRepoPath)` returns a `GitRefSource` (spec 04) at the config repo's default branch; `libraryCommitSha(...)` returns its SHA; `configRepoIsDirty(...)` returns true when `git status --porcelain` is not empty (specs 13 and 14 record a warning on the run when true). `argonyx validate` (spec 04) now defaults `--user-library` to this source.

## 6. Relevant Files

`packages/argonyx/src/paths.ts`, `src/config/*`, `src/cli/{init,project}.ts`, `src/db/open.ts` (use `paths`), `test/config/**` (temporary git repositories and temporary home directories), `docs/configuration.md`.

## 7. Step-by-step breakdown

1. Implement `paths` and switch the DB default to it.
2. Implement user settings, profiles, and their tests.
3. Implement project settings and the default-branch reader with a temporary repository fixture.
4. Implement registry files and the `init` command.
5. Implement provider resolution and library wiring.
6. Implement `project add` and `project list`.
7. Write `docs/configuration.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: paths
    agent: builder
    description: Implement platform directory functions with injectable environment and home, and make the DB path use them.
    dependencies: []
    acceptance_criteria:
      - Linux, macOS, and Windows layouts are tested through injected environment values and never touch the real home directory
      - ARGONYX_CONFIG_REPO overrides the config repo path
    scope:
      - packages/argonyx/src/paths.ts
      - packages/argonyx/src/db/open.ts
      - packages/argonyx/test/config
  - id: user-settings
    agent: builder
    description: Implement the UserSettings schema, defaults, ceilings, loader, and warnings.
    dependencies: [paths]
    acceptance_criteria:
      - An empty or missing file yields the spec defaults
      - An unknown key warns; a default above its ceiling and a non-integer poll interval are errors
      - A new setting absent from an old file takes its default without error
      - resolveLimits returns value, source, locator, and ceiling for every limit and the locator names the file and key that set the winning value
    scope:
      - packages/argonyx/src/config/user-settings.ts
      - packages/argonyx/test/config
  - id: profiles
    agent: builder
    description: Implement resolveProfile, snapshotProfile, isModelAllowed, and missingTiers.
    dependencies: [user-settings]
    acceptance_criteria:
      - Precedence is flag, then ARGONYX_PROFILE, then active_profile, and an unknown profile returns an error value naming it
      - The snapshot hash is stable for equal profiles and changes when any tier changes
      - allowed_models empty allows any model and a non-empty list rejects others
    scope:
      - packages/argonyx/src/config/profiles.ts
      - packages/argonyx/test/config
  - id: project-settings
    agent: builder
    description: Implement the ProjectSettings schema, validation against user settings, and readProjectSettings from the default branch with the commit SHA.
    dependencies: [user-settings]
    acceptance_criteria:
      - A change in the working tree is not seen; a change committed to the default branch is
      - A per-project cap above the global cap and limits above ceilings are rejected
      - A missing settings file returns defaults and no error
      - Git is invoked with argument arrays and no shell
    scope:
      - packages/argonyx/src/config
      - packages/argonyx/test/config
  - id: registry
    agent: builder
    description: Implement projects.yaml and paths.json read and write helpers and the ProjectRecord type.
    dependencies: [paths]
    acceptance_criteria:
      - Writes are atomic and preserve unknown keys
      - No file contains a credential or a credential reference
    scope:
      - packages/argonyx/src/config/registry.ts
      - packages/argonyx/test/config
  - id: init
    agent: builder
    description: Implement argonyx init.
    dependencies: [registry, user-settings]
    acceptance_criteria:
      - A new config repo is a git repository with settings.yaml, projects.yaml, and empty library directories, with nothing committed
      - init refuses a non-empty target
    scope:
      - packages/argonyx/src/cli/init.ts
      - packages/argonyx/test/config
  - id: provider-resolution-and-library
    agent: builder
    description: Implement resolveProjectProviders and the user library source, library commit SHA, and dirty config repo detection.
    dependencies: [registry, project-settings]
    acceptance_criteria:
      - A project record plus settings plus paths.json yields working provider instances through the registry
      - The user library source reads the default branch and ignores uncommitted edits, and reports its SHA
      - configRepoIsDirty is true after an uncommitted edit
    scope:
      - packages/argonyx/src/config/providers.ts
      - packages/argonyx/src/config/library.ts
      - packages/argonyx/test/config
  - id: project-commands
    agent: builder
    description: Implement project add, gate templates, alias generation, exclude entry, and project list.
    dependencies: [init, provider-resolution-and-library, profiles]
    acceptance_criteria:
      - Adding a repository whose provider preflight fails registers nothing and prints the reason
      - Adding writes the record, the path, the DB registration, and the exclude entry, and commits nothing
      - The alias proposal is valid and unique; an invalid or duplicate --alias is rejected
      - Gate and setup suggestions are written only when .argonyx/settings.yaml does not exist, and never overwrite
      - Each stack template includes a setup install command along with its gates
      - Re-adding the same path changes nothing
      - project list shows status ok, missing, or unavailable with the reason
    scope:
      - packages/argonyx/src/cli/project.ts
      - packages/argonyx/src/config/gate-templates.ts
      - packages/argonyx/test/config
  - id: docs
    agent: documenter
    description: Write docs/configuration.md covering directories, files, settings, profiles, project commands, and the no-credentials stance.
    dependencies: [project-commands]
    acceptance_criteria:
      - Every default in decision D14 is documented
      - The document states which configurations follow the strict Improving Maturity Model (Pi with direct provider access) and which do not (CLI agents loaded through `provider_extensions`), as ruled in docs/maturity-model/README.md
      - The document explains that nothing is committed by Argonyx
    scope:
      - docs/configuration.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26 on all three operating systems
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
node packages/argonyx/bin/argonyx.js init --help
node packages/argonyx/bin/argonyx.js project add --help
```

## 10. Stage criteria

Advances none (enabling work).

## 11. Risks and notes

- The default values in D14 are this spec's choices, not earlier decisions; review them.
- `project add` writing suggested gates into the user's working tree is deliberate (a human reviews and commits them) but is the one place Argonyx writes outside `.argonyx/worktrees/`; it never overwrites.
- Reading `origin/<default>` means a stale local fetch shows stale settings; spec 13's run start fetches first.
- Windows: `git rev-parse --git-path` returns a path with forward slashes; normalize before writing.
