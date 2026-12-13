# Argonyx

Argonyx is a standalone, multi-project application, written in TypeScript on Node, for building end-to-end AI workflows. It watches the issue sources of registered projects, plans each issue into tasks, runs specialized agents on those tasks through a deterministic workflow engine, and delivers a pull request. It embeds the Pi SDK for agent sessions.

Status: early development.

## Overview

### The problem

Coding agents are good at a single prompt and unreliable at a whole piece of work. Teams that try to run them on real issues hit the same gaps:

- **No repeatable process.** Each run is a chat session. Planning, building, review, and delivery depend on whoever drives it.
- **No trust boundary.** An agent that decides its own next step, or marks its own work done, cannot be audited or certified.
- **No record.** When a change goes wrong, there is no trail of what ran, with which prompt and model, and what the gates said.
- **One repository at a time.** Tooling tends to assume a single project and a single agent harness.

### What Argonyx does

Argonyx turns an issue into a pull request through a fixed, inspectable workflow:

1. **Watch.** `argonyx watch` polls the issue source of every registered project (GitHub through `gh`, or a local file provider). An issue carrying the trigger marker (by default the `argonyx` label) is admitted as a run.
2. **Plan.** An architect agent plans the issue into tasks. A free-form issue is first rewritten into the standard structure by the intake agent.
3. **Build.** A builder agent implements each task in a Git worktree at `<repo>/.argonyx/worktrees/`. Your working copy is never touched.
4. **Guard.** The project's own gates (build, tests, lint) run after each task and before final validation. Gates are read from your config folder, never from the worktree the run is changing.
5. **Deliver.** A validator and documenter finish the work and Argonyx opens the pull request.
6. **Hand back to a human.** When a run needs a person it sets the `needs-human` marker and waits. You approve or reject by changing labels on the issue.

Design points that follow from this:

- **Deterministic engine.** There is no LLM orchestrator. The engine runs an ordered workflow and routes on validated, structured results. Judgment lives in agents; control flow does not.
- **Audit trail.** Every run, step, and event is recorded in one global SQLite store.
- **Multi-project.** One process serves every registered project.
- **Pi is the runtime.** Agents run through the Pi SDK. Providers that wrap CLI agents are supported but non-certifying.
- **Layered definitions.** Agents, skills, and workflows resolve from the project, then your user library, then the built-in library. The closest layer wins.

Argonyx is built toward the [maturity model](docs/maturity-model/README.md), a set of non-negotiable stage definitions covering prompt evaluation, guarded workflows, and multi-workflow orchestration.

## Getting started

### Prerequisites

- Node 24 or later (`.node-version` pins 26 for development) and [pnpm](https://pnpm.io). The repository pins its pnpm version through `packageManager`.
- `git`.
- For the GitHub provider, the GitHub CLI `gh`, logged in (`gh auth login`) as the account that will open pull requests. Argonyx stores no credentials and does not read `GH_TOKEN`.
- Credentials for your model provider, kept in Pi's own configuration. Argonyx stores none.

### Install and build

Argonyx runs from a clone:

```
pnpm install
pnpm build
pnpm argonyx version
```

`argonyx` is not installed on your PATH. From a clone, run every command through the root script as `pnpm argonyx <command>` (it runs `packages/argonyx/bin/argonyx.js`). To type `argonyx` instead, add an alias to your shell profile:

```
alias argonyx='node /path/to/argonyx/packages/argonyx/bin/argonyx.js'
```

The commands below are written as `pnpm argonyx ...`. Run them from the repository root, and re-run `pnpm build` after pulling changes.

### Set up and run

1. **Create the config folder.** It holds everything you edit: your settings, the project list, each project's settings and gates, and a copy of every built-in agent and workflow. Use `--path <dir>` to put it somewhere other than `~/.config/argonyx`; later commands find it again with no environment variable. Putting it in Git is optional.

   ```
   pnpm argonyx init
   ```

2. **Choose models and map them to tiers.** Argonyx ships with no default models. Agents never name a model: each declares a _tier_, and the active _profile_ maps each tier to a model. A profile with no mapping means every run fails before it starts.

   The built-in agents use two tiers:

   | Tier        | Built-in agents                    |
   | ----------- | ---------------------------------- |
   | `reasoning` | `architect`, `intake`, `validator` |
   | `build`     | `builder`, `documenter`            |

   Pick a model for each tier from the providers your Pi installation has credentials for (Argonyx stores none; sign in through Pi first). A model is written `provider/model-id`, for example `anthropic/claude-sonnet-5-5`. Then edit `settings.yaml` in the config folder (`~/.config/argonyx` by default) and map both tiers:

   ```yaml
   active_profile: work
   profiles:
     work:
       tiers:
         reasoning: anthropic/claude-opus-5-5
         build: anthropic/claude-sonnet-5-5
   ```

   The watcher reads this file when it starts, so restart it after you save. `active_profile` must name a profile you defined; the default name `default` points at nothing until you define it. If a model ID is not in Pi's catalog, the run fails with `model not found`.

   `pnpm argonyx validate` checks this mapping. It reports an error (`unknown_tier`) for each tier an agent uses that the active profile does not map, and an error when `active_profile` names no defined profile. Without a config folder, tiers are not checked and validate prints one `tiers_not_checked` notice instead. The mapping is also enforced when a run starts.

3. **Register a project.**

   ```
   pnpm argonyx project add /path/to/repository --alias myproj
   ```

   This runs the provider preflights, registers the project, and writes suggested `setup` and `gates` for the detected stack to `projects/myproj/settings.yaml` in your config folder (a repository `.argonyx/settings.yaml` is copied there once instead). Review the file and restart the watcher after you edit it. Use `--provider file` for the local file provider instead of GitHub.

4. **Check the setup.**

   ```
   pnpm argonyx validate
   pnpm argonyx project list
   ```

5. **Start the watcher.**

   ```
   pnpm argonyx watch          # run until stopped
   pnpm argonyx watch --once   # poll every project once, wait for its runs, exit
   ```

6. **File an issue and add the `argonyx` label.** The next poll admits it. While it runs, `argonyx:running` is set. When it needs you it sets `argonyx:needs-human`: answer, then remove that label to approve, or remove `argonyx` to reject. On success it opens a pull request and sets `argonyx:done`.

For the full walkthrough, including labels and troubleshooting, see the [self-hosting checklist](docs/self-hosting.md).

### Commands

| Command                                       | Purpose                                                        |
| --------------------------------------------- | -------------------------------------------------------------- |
| `pnpm argonyx init [--path <dir>]`            | Create the config folder and copy the built-in library into it |
| `pnpm argonyx update [list]`                  | Bring built-in changes into the config folder                  |
| `pnpm argonyx config path`                    | Show where the config folder is                                |
| `pnpm argonyx project add <path> --alias <a>` | Register a repository                                          |
| `pnpm argonyx project list [--json]`          | List projects and their status                                 |
| `pnpm argonyx validate`                       | Report problems in definitions and settings                    |
| `pnpm argonyx watch [--once]`                 | Watch projects and run admitted issues                         |
| `pnpm argonyx export run <run-id>`            | Export a run's audit record as JSON                            |
| `pnpm argonyx prune`                          | Remove the worktrees of finished runs (`--dry-run` to preview) |
| `pnpm argonyx version`                        | Print the version                                              |

## Configuration

Defaults live in code. Settings files hold only overrides, a missing file means all defaults, and unknown keys produce a warning, not an error. Settings exist at two levels.

### User settings

`settings.yaml` in the config folder applies to the whole installation. The config folder is at `~/.config/argonyx` (or `$XDG_CONFIG_HOME/argonyx`) by default, and `%APPDATA%\argonyx` on Windows. `argonyx init --path <dir>` puts it elsewhere and remembers the choice in a pointer file; `argonyx config path` shows where it is. `ARGONYX_CONFIG_REPO` overrides everything.

| Setting                                          | Default                                                         |
| ------------------------------------------------ | --------------------------------------------------------------- |
| `active_profile`                                 | `default`                                                       |
| `profiles`                                       | none; a named map of tier to `provider/model-id`                |
| `allowed_models`                                 | empty (no restriction)                                          |
| `concurrency.global` / `concurrency.per_project` | 10 / 10                                                         |
| `polling.poll_interval_minutes`                  | 1                                                               |
| `polling.poll_max_backoff_minutes`               | 15                                                              |
| `limits.defaults.*` and `limits.ceilings.*`      | step executions, attempts, iterations, rounds, and step timeout |
| `max_replans`                                    | 2                                                               |
| `max_consecutive_interruptions`                  | 3                                                               |
| `max_consecutive_unconfirmed_failures`           | 3                                                               |
| `unconfirmed_failure_backoff_minutes`            | 5                                                               |

The active profile is chosen by the `ARGONYX_PROFILE` environment variable, else `active_profile`.

Every settings file and the library (`agents/`, `skills/`, `workflows/`) are read once when the watcher starts. Restart the watcher for a change to apply. `argonyx init` copies the built-in agents and workflows into the config folder, so you edit them there. `argonyx update list` shows which built-ins changed upstream and `argonyx update` applies the changes to copies you have not edited.

### Project settings

`projects/<alias>/settings.yaml` in the config folder holds each project's settings. The folder is outside every repository and worktree, so an agent cannot change the rules that apply to its own run. Nothing needs committing.

```yaml
setup: # run once in each new worktree before any agent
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
labels: { trigger: argonyx } # rename marker labels (GitHub)
polling: { poll_interval_minutes: 2 }
concurrency: { per_project: 1 } # may only lower the global value
limits: { max_attempts: 2 } # may only lower, never exceed a ceiling
protected_paths: ["docs/maturity-model/**"]
```

### Customizing agents, skills, and workflows

Definitions resolve from the project's overrides (`projects/<alias>/`), then the user library in the config folder (`agents/`, `skills/`, `workflows/`), then the built-in library shipped with Argonyx. The closest layer wins. `init` copies the built-ins into the config folder, so you edit the copies, and `update` brings later upstream changes into copies you have not edited. Use `routing` to send labelled issues to a different workflow.

### More detail

- [Configuration reference](docs/configuration.md): directories, every setting, limits, profiles, project commands
- [The watcher](docs/watcher.md): polling, backoff, markers, admission
- [The built-in library](docs/library.md) and [definitions](docs/definitions.md)
- [Providers](docs/providers.md): GitHub and the local file provider
- [Guards and gates](docs/guards-and-gates.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Agents working in this repository should start with [AGENTS.md](AGENTS.md).
