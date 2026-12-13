# Configuration

Argonyx is one process that serves every registered project. This page covers where its files live, what the settings mean, how profiles pick models, and how `argonyx init` and `argonyx project` work.

## Everything you edit is in one folder

Everything an operator edits lives in the config folder: user settings, each project's settings, gates and setup, and every agent, skill and workflow. Nothing you edit lives in a project repository, in a Git branch, or in Argonyx's source tree. Argonyx never commits for you, and putting the folder in Git is optional. Argonyx also stores no credentials, not even a reference to one. The `gh` provider delegates all authentication to `gh`, and LLM provider authentication stays with Pi. A project record that contains a key that looks like a credential (`token`, `secret`, `password`, `api_key`, `auth`, and similar) is rejected.

## Directories

| Directory | Linux and macOS | Windows |
|---|---|---|
| Data (the SQLite store, file-provider issues) | `$XDG_DATA_HOME/argonyx`, else `~/.local/share/argonyx` | `%LOCALAPPDATA%\argonyx` |
| State (`config-location.json`, the only state file) | `$XDG_STATE_HOME/argonyx`, else `~/.local/state/argonyx` | `%LOCALAPPDATA%\argonyx\state` |
| Config folder | `$XDG_CONFIG_HOME/argonyx`, else `~/.config/argonyx` | `%APPDATA%\argonyx` |

The config folder is found in this order: `ARGONYX_CONFIG_REPO` when set, else the pointer file `config-location.json` in the state directory, else the platform default. `argonyx init --path <dir>` writes the pointer, so no environment variable is needed afterwards. The pointer holds `{ "config_dir": "<absolute path>" }`. If it names a folder that no longer exists, every command stops with an error naming the pointer file and the path; it never falls back to the default, because that would silently start a second configuration. Restore the folder or run `argonyx config set-path <dir>`. `argonyx config path` prints the folder and which of the three decided it. The database is `<data>/argonyx.db`.

## The config folder

`argonyx init [--path <dir>]` creates the folder and copies every built-in definition into it:

```
settings.yaml                user settings (overrides only)
projects.yaml                the project list
projects/<alias>/settings.yaml   a project's setup, gates, routing, limits, labels, protected paths
projects/<alias>/agents|skills|workflows   optional per-project overrides
agents/ skills/ workflows/   the user library: copies of the built-ins, and your own
library.lock.yaml            what init and update recorded for each copy (machine-written)
.backup/<timestamp>/         copies that update replaced at your request
```

`init` refuses a target that exists and is not empty. With no `--path` it also refuses when a pointer or an initialized default already exists, naming the existing folder, and it writes no pointer. `init --path` over an existing configuration is allowed: it prints a note naming the existing folder, creates the new one, and repoints later commands at it. The existing folder is left as it was, and `argonyx config set-path <dir>` switches back.

Everything in the folder is read once, when the watcher starts. Restart the watcher for an edit to apply. Every run records the hash of the settings that applied to it, and the text is stored with the run.

Each project's record in `projects.yaml` carries the absolute path of its repository on this machine, so a config folder is tied to the machine it was made on. The only state file outside the config folder is `config-location.json`.

### Updating the copied library

The built-in agents, skills and workflows are copied into the folder so you edit the copies. Each copy carries `forked_from`, and `library.lock.yaml` records the hash of the built-in it came from and of the copy as written. From those and the files' current hashes each definition has one state:

| State | Meaning |
|---|---|
| `current` | Unchanged since it was copied, and the built-in has not changed |
| `update available` | You did not edit it and the built-in changed |
| `modified` | You edited it and the built-in did not change; nothing to do |
| `conflict` | You edited it and the built-in changed too |
| `new` | A built-in that was never copied |
| `missing` | In the lock, but the copy is gone |
| `removed upstream` | In the lock, but no longer a built-in |

`argonyx update list [--json]` prints every definition that is not `current`, and for a conflict the files that differ. It changes nothing. `argonyx update` applies every `update available`, `new` and `missing` definition and prints what it did; it never touches a `modified`, `conflict` or `removed upstream` one, so it cannot lose an edit. Hashes ignore `evals/`, so an update writes a built-in eval file only when your copy has none: your edits to a copied eval are kept, and so is a stale copy. To get the built-in evals back, move your edits aside, delete the definition's folder and run `argonyx update`: it reports `missing` and copies the built-in again. `--take-upstream` works only on a `conflict`, never on a definition that is `current` because only an eval changed. `argonyx update <kind>/<name>` limits the action to one definition. Resolve a conflict on request: `--take-upstream` replaces your copy and keeps it under `.backup/<timestamp>/`, and `--keep-mine` records the current built-in as the new base, so the definition reports `modified` instead of a conflict until the built-in changes again. Conflicts are printed before anything is written. `update` refuses to run while a watcher is running, and when there is no lock file (a folder from before this design) it copies every built-in. The watcher prints `N definitions have updates; run argonyx update list` at start and never updates anything itself.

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
| `max_consecutive_unconfirmed_failures` | 3 |
| `unconfirmed_failure_backoff_minutes` | 5 |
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

One profile is active per installation. Precedence: the `--profile` flag, then `ARGONYX_PROFILE`, then `active_profile`. The profile is resolved once per run and snapshotted on the run with a SHA-256 hash.

`argonyx validate` resolves the active profile from `ARGONYX_PROFILE`, then `active_profile` (it takes no `--profile` flag), and reports an error for each tier that an agent uses and the profile does not map (`unknown_tier`, naming the agent, the tier and the profile). An active profile that is not defined is an error that lists the defined profiles, or says that none are defined. With no config folder, tiers are not checked and validate prints one `tiers_not_checked` notice. Validate does not check that a mapped model exists in Pi's catalog. Argonyx imposes no provider or model restriction. `allowed_models` is optional, and a non-empty list rejects any resolved model not on it. Operators are responsible for corporate policy through configuration.

## Project settings (`projects/<alias>/settings.yaml`)

Read from the config folder when the watcher starts, never from the project repository, a Git branch or a worktree, so an agent in a worktree cannot change the settings that apply to its run. A missing file means defaults. A project whose file is invalid at start is marked unavailable with the reason, and stays so until the watcher restarts.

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

### Provider `path` (file issue source and local code host)

The `file` issue source and the `local` code host accept one optional setting, `path`: the directory where the provider keeps its files. It may be set on the provider's block in the project record (`issue_source` or `code_host` in `projects.yaml`) or under `providers.issue_source` or `providers.code_host` in `projects/<alias>/settings.yaml`. Settings values take precedence over the record. `path` must be absolute (a POSIX `/...` path, a Windows drive path, or a UNC path). A relative value is rejected with an error that names `path`.

- **`file` issue source:** issues are read and written under `path`.
- **`local` code host:** review records are written to `reviews` under its own `path`. With no `path`, the host uses `reviews` under the file issue source's `path` when the project's issue source is `file` and sets one. Otherwise it uses `reviews` under the default directory.
- **Default:** with no `path`, the directory is `<data>/issues/<project_id>` (see Directories).
- **Preflight:** a `path` inside the registered repository fails preflight with a reason. Preflight checks only that checkout, so keep the directory out of any other checkout or worktree yourself.

```yaml
# projects/<alias>/settings.yaml
providers:
  issue_source: { path: /srv/argonyx/issues/<alias> }
  code_host: { path: /srv/argonyx/reviews/<alias> }
```

## Project commands

`argonyx project add <path> --alias <a> [--name <n>] [--provider github|file] [--owner <o> --repo <r>] [--reuse]` registers a Git repository. It resolves the repository top level, takes `owner/repo` from the `origin` remote for `github`, runs both provider preflights (a failure registers nothing and prints the reason), mints a `project_id`, writes the record (with the repository path) to `projects.yaml`, registers the project in the database with the repository's root commit, adds `.argonyx/worktrees/` to the repo's git exclude file (no tracked `.gitignore` change), and writes `projects/<alias>/settings.yaml` in the config folder when that file does not exist. The file holds suggested `setup` and `gates` for the detected stack, or, when the repository has a `.argonyx/settings.yaml`, a copy of it made once (the message says the repository file is no longer read and may be deleted). An existing settings file is never overwritten. A path is registered only when `projects.yaml` has a record for it. Adding a path that is already registered writes a missing settings file and otherwise changes nothing.

### Project alias

The alias is the project's short name, and you choose it on purpose with `--alias`; `project add` fails without it. It is 2 to 8 lowercase letters or digits, starting with a letter, and unique in the config folder. It names `projects/<alias>/` in the config folder, the run branches, the spec files, and the `--project` selector of `argonyx validate`.

The database links each alias to one `project_id`, and that link keeps run history attached to a project. If you move the config folder (`argonyx init --path <new>`), run `argonyx project add <path> --alias <same alias>` again. When the repository's root commit matches the one recorded at registration, Argonyx writes a new record with the same `project_id` and changes no database row. If the root commit differs, the alias belongs to another project and the command refuses. A shallow checkout records no root commit, because its oldest fetched commit is not the repository's real root; `project add` on a path that is already registered changes nothing, so unshallowing later does not record one, and moving the config for that project keeps asking for confirmation. A project registered before root commits were recorded, or added from a shallow checkout, asks you to confirm the alias, `project_id`, name and created date, or you can pass `--reuse`. A fork shares its repository's root commit, so the same alias on a fork matches. `init` removes the project-path state file that older versions kept in the state directory, and reports it.

**Upgrading from a version that kept paths in `paths.json`.** Each record in `projects.yaml` now needs a `path`, the repository root on this machine. `watch`, `prune` and `project add` stop until every record has one, and the error names the alias that lacks it. Add `path: <repository root>` to each record by hand (the old `paths.json` in the state directory lists them), keeping the `project_id`, then delete `paths.json` (`init` does not run on an initialized folder, so it will not remove it). Nothing else in the record or in `projects/<alias>/` changes.

Suggested gates are a starting point. Review them, and restart the watcher after you edit the file.

| Stack | Setup | Gates |
|---|---|---|
| Node with `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` | build `pnpm build`; final `pnpm check` |
| Node with `package-lock.json` | `npm ci` | build `npm run build`; final `npm test` |
| Go | `go mod download` | build `go build ./...`; final `go vet ./...`, `go test ./... -count=1` |
| .NET | `dotnet restore` | build `dotnet build`; final `dotnet test` |

`argonyx project list [--json]` prints `project_id`, alias, name, path, provider kinds, and a status: `unavailable: <reason>` from the latest project event, `missing` when the path is gone, otherwise `ok`.

## Which configurations follow the strict maturity model

Pi with direct provider access is the certifying runtime and follows the strict Improving Maturity Model. Configurations that load CLI agents (Claude, Codex, Kiro, Devin) through `provider_extensions` are supported but non-certifying: a run in that mode does not pass Improving certification. Argonyx does not label runs in the application; this page is where the distinction is stated. See `docs/maturity-model/README.md` for the ruling.
