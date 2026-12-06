# Configuration

Argonyx is one process that serves every registered project. This page covers where its files live, what the settings mean, how profiles pick models, and how `argonyx init` and `argonyx project` work.

## Nothing is committed by Argonyx

`init`, `project add`, and the suggested gates all leave files uncommitted. Argonyx never commits to the config repo or to a project. You review the files and commit them yourself. Argonyx also stores no credentials, not even a reference to one. The `gh` provider delegates all authentication to `gh`, and LLM provider authentication stays with Pi. A project record or `paths.json` entry that contains a key that looks like a credential (`token`, `secret`, `password`, `api_key`, `auth`, and similar) is rejected.

## Directories

| Directory | Linux and macOS | Windows |
|---|---|---|
| Data (the SQLite store, file-provider issues) | `$XDG_DATA_HOME/argonyx`, else `~/.local/share/argonyx` | `%LOCALAPPDATA%\argonyx` |
| State (`paths.json`) | `$XDG_STATE_HOME/argonyx`, else `~/.local/state/argonyx` | `%LOCALAPPDATA%\argonyx\state` |
| Config repo | `$XDG_CONFIG_HOME/argonyx`, else `~/.config/argonyx` | `%APPDATA%\argonyx` |

`ARGONYX_CONFIG_REPO` overrides the config repo path on every platform. The database is `<data>/argonyx.db`.

## The config repo

`argonyx init [--path <dir>]` creates a private Git repository (`git init -b main`) holding portable, non-secret content:

```
settings.yaml        user settings (overrides only)
projects.yaml        the project list
agents/ skills/ workflows/   the user library, initially empty
.gitignore
```

`init` refuses a target that exists and is not empty. If you use `--path`, set `ARGONYX_CONFIG_REPO` to the same directory so later commands find it. Commit the result and push it to a private remote. The user library is read from the committed default branch, so uncommitted edits are ignored; `argonyx validate` reads it by default.

Machine-specific absolute paths are not in the config repo. They live in `paths.json` in the state directory, keyed by `project_id`.

## User settings (`settings.yaml`)

Defaults live in code and the file holds only overrides. A missing file means all defaults. Unknown keys produce a warning, not an error, and a setting added in a newer Argonyx takes its default when an old file lacks it.

| Setting | Default |
|---|---|
| `active_profile` | `default` |
| `profiles` | none (see below) |
| `allowed_models` | empty (no restriction) |
| `concurrency.global` | 10 |
| `concurrency.per_project` | 10 |
| `polling.poll_interval_minutes` | 1 |
| `polling.poll_max_backoff_minutes` | 15 |
| `limits.defaults.max_step_executions` | 200 |
| `limits.defaults.max_attempts` | 3 |
| `limits.defaults.max_iterations` | 3 |
| `limits.defaults.max_rounds` | 3 |
| `limits.defaults.step_timeout_seconds` | 600 (ten minutes for a single step) |
| `limits.ceilings.max_step_executions` | 500 |
| `limits.ceilings.max_attempts` | 5 |
| `limits.ceilings.max_iterations` | 5 |
| `limits.ceilings.max_rounds` | 5 |
| `limits.ceilings.step_timeout_seconds` | 7200 |
| `max_replans` | 2 |
| `follow_up_limit` | 5 |
| `max_consecutive_interruptions` | 3 |
| `provider_extensions` | empty |

Errors: a default above its ceiling, a poll interval that is not an integer of at least 1, a backoff below the interval, and any wrongly typed value.

### Limits

A workflow or a project may lower a limit but never raise it above the ceiling. The step timeout works differently: a step's own `timeout_seconds`, else the agent's, else the settings default gives the base value, which a workflow or project `step_timeout_seconds` may only lower. The ceiling is the absolute maximum. Every resolved limit carries its source and the file and key that set it, so a limit notice can say where a number came from and what to change.

Three per-construct limits have no number in the spec, so the code picks them and they are open to owner review:

| Limit | Code default |
|---|---|
| `review_max_iterations` | follows `max_iterations`; a policy's `review.max_iterations` can lower it |
| `gate_timeout_seconds` | 600; a gate or setup entry's `timeout_seconds` can lower it |
| `max_result_retries` | 2 (not configurable yet) |

## Profiles

A profile is a named map from tier to a Pi `provider/model` id. It holds no URL, key, or harness kind.

```yaml
active_profile: work
profiles:
  work:
    tiers:
      reasoning: provider/model-id
      build: provider/model-id
```

One profile is active per installation. Precedence: the `--profile` flag, then `ARGONYX_PROFILE`, then `active_profile`. The profile is resolved once per run and snapshotted on the run with a SHA-256 hash. Argonyx imposes no provider or model restriction. `allowed_models` is optional, and a non-empty list rejects any resolved model not on it. Operators are responsible for corporate policy through configuration.

## Project settings (`.argonyx/settings.yaml` in each project)

Read from the default branch through git (`origin/<default>` when there is a remote, otherwise the local branch), never from the working tree, so an agent in a worktree cannot change the settings that apply to its run. A missing file means defaults.

```yaml
setup:                   # run once in each new worktree before any agent
  - name: install
    run: pnpm install --frozen-lockfile
gates:
  after_each_task: [{ name: build, run: pnpm build }]
  final: [{ name: check, run: pnpm check }]
routing:
  routes:
    - match: { labels: [argonyx:research] }
      workflow: research
  default: issue-to-pr
labels: { trigger: argonyx }                 # marker to label overrides (GitHub)
polling: { poll_interval_minutes: 2, poll_max_backoff_minutes: 10 }
concurrency: { per_project: 1 }              # lower only
limits: { max_attempts: 2 }                  # lower only
protected_paths: ["docs/maturity-model/**"]
providers:
  issue_source: {}                           # provider-specific tuning
  code_host: {}
```

Setup entries and gates take `name`, `run`, an optional `shell`, and an optional `timeout_seconds` (default 600; gates also take `when_changed`). A per-project cap above the global cap, limits above ceilings, and malformed gates are rejected.

## Project commands

`argonyx project add <path> [--name <n>] [--alias <a>] [--provider github|file] [--owner <o> --repo <r>]` registers a Git repository. It resolves the repository top level, takes `owner/repo` from the `origin` remote for `github`, runs both provider preflights (a failure registers nothing and prints the reason), mints a `project_id`, writes the record to `projects.yaml` and the path to `paths.json`, registers the project in the database, adds `.argonyx/worktrees/` to the repo's git exclude file (no tracked `.gitignore` change), and, only when `.argonyx/settings.yaml` does not exist, writes suggested `setup` and `gates` for the detected stack. Adding a path that is already registered changes nothing.

The alias is 2 to 8 lowercase letters or digits, starting with a letter, unique across the installation, and proposed from the repo name.

Suggested gates are a starting point. Review and commit them to the default branch: until gates are committed there, a run cannot pass QA.

| Stack | Setup | Gates |
|---|---|---|
| Node with `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` | build `pnpm build`; final `pnpm check` |
| Node with `package-lock.json` | `npm ci` | build `npm run build`; final `npm test` |
| Go | `go mod download` | build `go build ./...`; final `go vet ./...`, `go test ./... -count=1` |
| .NET | `dotnet restore` | build `dotnet build`; final `dotnet test` |

`argonyx project list [--json]` prints `project_id`, alias, name, path, provider kinds, and a status: `unavailable: <reason>` from the latest project event, `missing` when the path is gone, otherwise `ok`.

## Which configurations follow the strict maturity model

Pi with direct provider access is the certifying runtime and follows the strict Improving Maturity Model. Configurations that load CLI agents (Claude, Codex, Kiro, Devin) through `provider_extensions` are supported but non-certifying: a run in that mode does not pass Improving certification. Argonyx does not label runs in the application; this page is where the distinction is stated. See `docs/maturity-model/README.md` for the ruling.
