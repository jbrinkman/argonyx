# Self-hosting checklist

This is the manual setup that remains after the built-in library exists. Follow it once to let Argonyx build its own issues, or any other repository's. Each step is easy to get wrong, so the order matters.

## 1. Prerequisites

- Node 24 or later and pnpm (the repository pins pnpm through `packageManager`).
- `git`.
- The GitHub CLI `gh`, logged in as the account that will open pull requests (`gh auth login`). Argonyx stores no credentials and does not read `GH_TOKEN`: all access belongs to `gh`. The account needs to read and write issues and labels and to open pull requests on the repository. For a classic token that means the `repo` scope; for a fine-grained token, read and write access to Issues and Pull requests, and read access to Metadata and Contents (write when the branch is pushed with the same account).
- Credentials for the model provider, kept in Pi's own configuration. Argonyx stores none.

## 2. Build Argonyx

```
pnpm install
pnpm build
```

Run every `argonyx` command in this guide from the clone as `pnpm argonyx <command>`, for example `pnpm argonyx init`. Building does not put `argonyx` on your `PATH`.

## 3. Create the config folder

```
pnpm argonyx init
```

This creates the config folder with `settings.yaml`, `projects.yaml`, and a copy of every built-in agent and workflow, so you edit the copies and never Argonyx's source. Use `--path <dir>` to choose a location; Argonyx remembers it, so later commands find it with no environment variable (`argonyx config path` shows where it is). Putting the folder in Git is optional and nothing requires it.

## 4. Map a profile

The library's agents use two tiers, `reasoning` and `build`. Add a profile that maps both and make it active in the config folder's `settings.yaml`:

```yaml
active_profile: work
profiles:
  work:
    tiers:
      reasoning: provider/model-id
      build: provider/model-id
```

Restart the watcher after you save: settings are read once, when it starts. A run fails before it starts when the active profile does not map both tiers. `argonyx validate` reads the config folder as it is on disk and checks `settings.yaml`, each project's settings, and the definitions for syntax and valid values. It also reports an error for each tier an agent uses that the active profile does not map, so a missing mapping shows before a run starts. It does not check that a mapped model exists in Pi's catalog.

## 5. Create the labels

On GitHub the markers are labels. Argonyx creates them (with `gh label create --force`) on its first marker write, so creating them yourself is only needed to apply the trigger before then:

| Marker | Default label |
|---|---|
| `trigger` | `argonyx` |
| `running` | `argonyx:running` |
| `needs-human` | `argonyx:needs-human` |
| `failed` | `argonyx:failed` |
| `done` | `argonyx:done` |

Every issue also carries exactly one `epic:<name>` label. These are ordinary labels, not markers. Create the epic labels you use, for example `epic:mvp`. To rename a marker label, set `labels` in the project's `projects/<alias>/settings.yaml` in the config folder.

## 6. Board setup

Argonyx does not read or write a project board. If you keep a GitHub Project, filter it by the marker labels above: `argonyx:needs-human` is the column that needs a person, `argonyx:running` is work in flight, and `argonyx:done` and `argonyx:failed` are the outcomes. The labels are a projection of run state held in Argonyx's database, not the source of truth.

## 7. Register the project

```
pnpm argonyx project add /path/to/repository --alias arg
```

For the Argonyx repository itself, use a short alias such as `arg`. The command takes `owner/repo` from the `origin` remote, runs both provider preflights (a failure registers nothing and prints the reason), writes the record and the project's settings file in the config folder, and adds `.argonyx/worktrees/` to the repository's git exclude file. Pass `--provider file` to use the local file provider instead of GitHub.

## 8. Gates, setup, and routes

`project add` writes suggested `setup` and `gates` to `projects/<alias>/settings.yaml` in the config folder when that file does not exist (a repository `.argonyx/settings.yaml` is copied there once instead). Review them. The folder is outside every repository and worktree, so a run cannot change the gates that apply to it, and nothing needs committing or pushing.

```yaml
setup:
  - name: install
    run: pnpm install --frozen-lockfile
gates:
  after_each_task: [{ name: build, run: pnpm build }]
  final: [{ name: check, run: pnpm check }]
routing:
  default: issue-to-pr
```

- `setup` runs once in each new worktree before any agent. Put the install command here (for a Node project, `pnpm install --frozen-lockfile`) so that dependencies and git hooks (Husky) exist in the worktree. Every commit an agent makes runs those hooks.
- `gates.after_each_task` run after each builder task. `gates.final` run before the final validator. A gate may not change the worktree and runs with a timeout.
- `routing.default` is `issue-to-pr`. Add `routes` to send labelled issues to other workflows.
- Gates and setup commands run in your normal environment with your real `HOME`. There is no sandbox yet.

Restart the watcher after you edit the file.

## 9. Check the setup

```
pnpm argonyx validate --project arg
pnpm argonyx project list
```

`validate` reports every problem in that project's overrides, the user library in the config folder, and the built-ins. `project list` shows `ok` for a project that is ready.

## 10. Run the watcher

```
pnpm argonyx watch
```

One watcher runs per installation. It reads every settings file and definition when it starts, so restart it after an edit, and it prints a line when built-in changes are waiting (`argonyx update list`). Use `argonyx watch --once` to poll every project once, wait for the runs it started, and exit. See [the watcher](watcher.md).

## 11. File the first issue

Create an issue in the standard structure (problem statement, context, scope, acceptance criteria each with a `Verify:` line, constraints, and one `Dependencies:` line) with one `epic:<name>` label. Choose a small one first. Then add the `argonyx` label. The next poll admits it.

A free-form issue works too: the `intake` agent rewrites it into the standard structure, keeping the original text in a comment, or asks the questions it needs answered.

While it runs, `argonyx:running` is set. When it needs you it sets `argonyx:needs-human` and posts a comment: answer, then remove the label to approve, or remove `argonyx` to reject. On success it opens a pull request and sets `argonyx:done`. See [the library](library.md) for each punch-out.

## Troubleshooting

| Symptom | Cause |
|---|---|
| The run fails at once with a tier error | The active profile does not map `reasoning` and `build` |
| QA fails with no gates configured | `gates.final` is empty in the project's settings file in the config folder |
| Agents report missing tools or hooks in the worktree | `setup` has no install command |
| A settings or definition change has no effect | The watcher has not been restarted since the edit |
| The issue is not picked up | It lacks the trigger label, has an open dependency, or the project is marked unavailable (see the watcher log) |
