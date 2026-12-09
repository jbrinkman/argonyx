# vibe-arg-18: One config folder for everything an operator edits

Status: draft for owner review
Issue: #58
Epic: mvp
Depends on: vibe-arg-04, vibe-arg-08, vibe-arg-10, vibe-arg-13, vibe-arg-14 (all merged)
Supersedes: the placement decisions of earlier specs. Spec 04 (built-ins are read in place and never copied; the project layer is read from the repository), spec 08 (D7, R5 and R8: project settings and the user library are read from a default branch through git; `project add` writes `.argonyx/settings.yaml` into the repository), spec 10 (D4, the third rule of D6, and D8: gates come from the default branch and must be committed), and the matching text in specs 13 and 14. Those specs stay as written. They record what was decided and built then. This spec is the current design, and where the two disagree this one wins.
Read first: `.argonyx/spec/README.md`

## 1. Goal

Everything an operator edits to control Argonyx lives in one folder, the config folder (`~/.config/argonyx` by default). That is the user settings, each project's settings, gates and setup, and every agent, skill and workflow. Nothing an operator edits lives in a project repository, in a Git branch, or in Argonyx's own source tree. Argonyx's source holds the shipped defaults. `argonyx init` copies them into the config folder, and `argonyx update` brings later changes from the shipped defaults into the copies without overwriting anything the operator changed.

Two problems drive this. First, putting operator settings in the project repository mixes them with the code an agent is editing. The first design read them from the default branch, which made every change a commit and a push (issue 57 ran with no gates because the file was on disk and not on `main`). Reading from the checkout instead would tie settings to whatever branch is checked out and leave the file inside the agent's repository. Second, installation leaves too many steps for the user and too many places to look. After this spec a person edits files in one folder, restarts the watcher, and sees the change.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | The config folder is the only place Argonyx reads operator-edited files from. It is outside every repository and worktree. Agents work only in `<repo>/.argonyx/worktrees/<run>` and have no path to it. The file provider's issue directory already follows this rule. Nothing is read from a project repository or from Git except the repository's own code and the specs a run commits. |
| D2 | Layout. `settings.yaml` and `projects.yaml` stay where they are. New: `projects/<alias>/settings.yaml` holds a project's setup, gates, routing, limits, labels, protected paths and provider tuning. `agents/`, `skills/` and `workflows/` hold the user library. `projects/<alias>/agents`, `skills` and `workflows` hold optional per-project overrides. Layering is unchanged: project, then user, then built-in. Only the project layer moves, from the repository into the config folder. |
| D3 | All settings and the library are read once, when the watcher starts, and held in memory for the life of that process. Nothing is re-read on a poll or a tick, so no run observes a half-written file or two versions of a setting. A change takes effect when the watcher is restarted. Every run admitted by one watcher uses the same settings, caps and definitions. |
| D4 | The built-in library is copied into the config folder. `argonyx init` copies every built-in agent, skill and workflow into `agents/`, `skills/` and `workflows/`, so the operator edits the files in the config folder and never the Argonyx source. The shipped copy in the Argonyx package remains the upstream that updates come from. It is never edited and is no longer read at run time except as that upstream. Because a copy shadows its built-in, the closest-layer rule means the copies are what runs use. |
| D5 | `library.lock.yaml` in the config folder records, for each copied definition, `kind`, `name`, `upstream_hash` (the built-in's `content_hash` when it was copied or last updated), `installed_hash` (the `content_hash` of the file as written) and `argonyx_version`. It is machine-written and not meant for editing. Each copy also carries `forked_from` (`name`, `layer: built-in`, `content_hash`) as spec 04 defines it, so a run's provenance shows the definition is a fork. |
| D6 | The state of each definition is decided by three hashes: the local copy's current `content_hash` (L), `installed_hash` (I) and the built-in's current `content_hash` (U), with `upstream_hash` (B). `current`: L = I and U = B. `update available`: L = I and U ≠ B. `modified`: L ≠ I and U = B (nothing to do). `conflict`: L ≠ I and U ≠ B. `new`: the built-in is not in the lock. `missing`: in the lock but the local file is gone. `removed upstream`: in the lock but no longer a built-in. |
| D7 | `argonyx update list` prints each definition that is not `current`, its state, and for a conflict the files that differ. It changes nothing. `argonyx update` applies every `update available`, `new` and `missing` definition and prints what it did. It never touches a `modified`, `conflict` or `removed upstream` definition. `argonyx update <kind>/<name>` limits the action to one. A conflict is resolved only on request: `--take-upstream` replaces the local copy and keeps the old one under `<config>/.backup/<timestamp>/` outside the library, and `--keep-mine` records the current built-in as the new base so the definition stops reporting a conflict. Conflicts are listed before anything is written. A plain `update` overwrites only copies the operator has not edited, so it cannot lose a change. |
| D8 | `argonyx init` creates the config folder and then runs the same copy that `update` runs for `new` definitions. There is no second code path. In an existing config folder (no lock file) `argonyx update` does the same, so a folder created before this spec is brought in by running `update` once. |
| D9 | `argonyx project add <path>` writes the suggested `setup` and `gates` to `projects/<alias>/settings.yaml` when that file does not exist, and never overwrites it. If the repository has a `.argonyx/settings.yaml`, `project add` copies it there once, says so, and says the repository file is no longer read and may be deleted. A path that is already registered gets its missing settings file written and otherwise nothing changes. |
| D10 | A run records which settings applied to it: the text of the project settings file and of the user settings file as loaded at start is stored as a payload (content-addressed) and its SHA-256 recorded on the run in a new nullable `settings_hash` column. `library_commit_sha` and `definition_commit_sha`'s settings role are unused for new runs. The existing per-definition `content_hash` records stay. |
| D11 | At watcher start, if any definition is `update available`, `new` or in `conflict`, the watcher prints one line, `N definitions have updates; run argonyx update list`, and continues. It never updates anything itself. |
| D12 | Writes are atomic. `update` writes each file to a temporary name in the same folder and renames it. `update` refuses to run while a watcher holds the watch lock and says to stop it first, so a running watcher never sees a half-updated library. |
| D13 | `AGENTS.md` and the live docs describe how things are now. They are not point-in-time records. The implementing PR replaces the "Definitions are layered" bullet's "Built-ins are read in place and never copied" and the "Gates come from the default branch" bullet, and updates `docs/configuration.md`, `docs/definitions.md`, `docs/library.md`, `docs/self-hosting.md`, `docs/guards-and-gates.md`, `docs/runs.md`, `docs/watcher.md`, `GLOSSARY.md` and `README.md`. |
| D14 | A pointer file records where the config folder is, so `argonyx init --path <dir>` needs no environment variable. It is `config-location.json` in the state directory (`$XDG_STATE_HOME/argonyx`, else `~/.local/state/argonyx`; `%LOCALAPPDATA%\argonyx\state` on Windows), next to `paths.json`, because it is machine-specific and must sit at a fixed place that does not depend on the config folder. It holds `{ "config_dir": "<absolute path>" }` and nothing else. The config folder is resolved in this order: `ARGONYX_CONFIG_REPO` if set, else the pointer file, else the platform default. `init --path <dir>` resolves the path to an absolute one, creates the folder, and writes the pointer. `init` with no `--path` writes no pointer. If the pointer names a folder that does not exist, every command stops with an error naming the pointer file and the path and saying to restore the folder or run `argonyx config set-path <dir>`. It never falls back to the default, which would silently start a second configuration. `init` run while a pointer or an initialized default already exists refuses and names the existing location. `argonyx config path` prints the resolved folder and which of the three decided it. `argonyx config set-path <dir>` rewrites the pointer for a folder that was moved, and refuses a folder that holds no `settings.yaml`. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Project settings and per-project definitions live in `<config>/projects/<alias>/`, read from disk, with no git read | `config-folder` |
| R2 | All settings are read once at watcher start and the per-poll re-read is removed | `config-folder` |
| R3 | A run records the hash of the settings that applied | `config-folder` |
| R4 | The state of each definition is computed from the lock file and the built-ins | `library-status` |
| R5 | `init` and `update` copy and update definitions, `update list` reports, conflicts are never overwritten without a flag | `init-and-update` |
| R6 | The watcher loads the library once at start from the config folder and notes available updates | `library-at-start` |
| R7 | `project add` writes and imports settings in the config folder | `project-add` |
| R8 | Messages, `validate`, `AGENTS.md` and the docs state the new design | `docs-and-messages` |
| R9 | The config folder is found through the environment variable, then the pointer file, then the platform default; `init --path` writes the pointer; `config path` and `config set-path` exist | `config-location` |

## 4. Deferred work

none. Non-goals: a merge tool for conflicts (a conflict is resolved by taking upstream, keeping the local copy, or editing by hand), re-reading settings while the watcher runs, sandboxing agent shells so a deliberate write to the config folder is impossible (issue 55, whose D6 already hides `~/.config`), checking that a mapped model exists in Pi's catalog, and keeping a project's gates in version control for a team (the config folder may be put in Git by its owner at any time and nothing requires it).

## 5. Design

**Locating the config folder (`paths.ts`).** `configRepoPath` becomes: the value of `ARGONYX_CONFIG_REPO` when set and non-empty, else `config_dir` from `config-location.json`, else the platform default. Reading the pointer is the one read outside the config folder. A pointer that is unreadable, not JSON, has no `config_dir`, or names a relative path is returned as a typed error and the command prints it. The pointer is written atomically.

**Reading settings (`config/`).** `readProjectSettings` takes the config folder and an alias and reads `projects/<alias>/settings.yaml` with `node:fs/promises`. It returns `{ ok: true, settings, text, contentHash, warnings }` or `{ ok: false, errors, warnings }` using the existing parse and validation. A missing file returns defaults with the hash of the empty string. It takes no `Git`. `defaultBranchName` stays for delivery. `cli/watch.ts` loads the user settings, then every project's settings and the library, before the first poll. `prepareProject` in `watcher/poll.ts` no longer reads settings. It keeps the fetch, the provider preflights and the backoff. A project whose settings are invalid at start is marked unavailable with the reason and stays so until restart. `argonyx watch` prints each file it loaded with its hash.

**Library status (`config/library-status.ts`).** A pure function `libraryStatus({ lock, local, upstream })` takes the lock entries, the local definitions' hashes and the built-ins' hashes and returns one record per definition with its state (D6). It does no I/O, so its tests need no filesystem. A second function applies a plan, taking `Fs` and the paths, and writes atomically.

**Commands (`cli/update.ts`, `cli/init.ts`).** `init` creates the folder, writes `settings.yaml`, `projects.yaml` and the empty `projects/` folder, then applies the `new` plan. `update list [--json]` prints the report. `update [<kind>/<name>] [--take-upstream | --keep-mine]` applies a plan and prints each action. Exit code is 0 for success including skipped conflicts, and 1 when a requested conflict resolution could not be applied. The plan is printed before any file is written.

**Loading at start.** The loader reads project, user and built-in sources as today, the user and project sources now `FsSource` rooted in the config folder. `engine-wiring.ts` stops loading definitions per run and receives the set the watcher loaded, and each run still records the `content_hash` of every definition it used. The `config_repo_dirty` preflight step and its warning are deleted.

**Paths.** Paths are built with `node:path` and tests accept both separators (Windows CI). The alias in `projects/<alias>` is the registered alias (2 to 8 lowercase letters or digits, unique across the installation).

## 6. Relevant Files

`packages/argonyx/src/paths.ts`, new `src/cli/config.ts`, `packages/argonyx/src/config/` (`project-settings-reader.ts`, `library.ts`, new `library-status.ts` and `library-lock.ts`), `src/cli/init.ts`, `src/cli/project.ts`, `src/cli/watch.ts`, `src/cli/validate.ts`, new `src/cli/update.ts`, `src/watcher/poll.ts`, `src/watcher/routing.ts`, `src/runs/manager.ts`, `src/runs/engine-wiring.ts`, `src/definitions/sources.ts`, `src/db/migrations/` (new `0003`), `src/db/repositories/runs.ts`, the tests beside each, `AGENTS.md`, `README.md`, `GLOSSARY.md` and the docs listed in D13.

## 7. Step-by-step breakdown

1. Add the config-folder location (pointer file, precedence, `config path`).
2. Write the tests for R4 from the acceptance criteria, then the pure status function and the lock file.
3. Move project settings and per-project definitions to the config folder, load everything once at watcher start, add the migration.
4. Add `init` copying and `update`, then `project add`.
5. Reword messages and `validate`, then update `AGENTS.md` and the docs.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: library-status
    agent: builder
    description: Add the lock file format and a pure function that decides the state of each definition from the lock, the local hashes and the built-in hashes. Tests are written first from the acceptance criteria.
    dependencies: []
    acceptance_criteria:
      - A definition whose local copy and the built-in are both unchanged since the copy is current
      - A definition the operator has not edited whose built-in changed is update available
      - A definition the operator edited whose built-in did not change is modified and is not reported as needing an update
      - A definition edited locally while the built-in also changed is a conflict
      - A built-in absent from the lock is new, a locked definition with no local file is missing, and a locked definition with no built-in is removed upstream
      - The function reads no files and a lock file with an unknown key is accepted with a warning
    scope:
      - packages/argonyx/src/config/library-status.ts
      - packages/argonyx/src/config/library-lock.ts
      - packages/argonyx/test/config
  - id: config-location
    agent: builder
    description: Resolve the config folder from the environment variable, then a pointer file in the state directory, then the platform default, write the pointer from init --path, and add config path and config set-path.
    dependencies: []
    acceptance_criteria:
      - With no environment variable and no pointer the config folder is the platform default
      - With a pointer file and no environment variable the config folder is the path in the pointer
      - ARGONYX_CONFIG_REPO wins over the pointer, and config path says which one decided
      - init --path writes the absolute path to the pointer and a later command run with no environment variable finds that folder
      - init with no --path writes no pointer, and init refuses when a pointer or an initialized default already exists and names the existing folder
      - A pointer naming a folder that does not exist stops the command with an error naming the pointer file and the path, and does not fall back to the default
      - A malformed pointer is reported as an error naming the file
      - config set-path rewrites the pointer and refuses a folder with no settings.yaml
    scope:
      - packages/argonyx/src/paths.ts
      - packages/argonyx/src/cli/init.ts
      - packages/argonyx/src/cli/config.ts
      - packages/argonyx/src/cli/main.ts
      - packages/argonyx/test
  - id: config-folder
    agent: builder
    description: Read project settings and per-project definitions from projects/<alias> in the config folder with no git access, load the user settings, every project's settings and the library once when the watcher starts, remove the per-poll re-read and the dirty-config check, and record the settings hash on each run through an additive migration.
    dependencies: [library-status]
    acceptance_criteria:
      - A project settings file in the config folder is read and a file in the project repository is not read
      - Editing a settings file while the watcher runs changes nothing and a restarted watcher uses the edit
      - Editing the user settings file while the watcher runs changes no cap and a restarted watcher uses the edit
      - The run records the settings hash and its payload holds the loaded text
      - A project whose settings are invalid at start is marked unavailable with the reason and no run is admitted for it
      - Admitting a run on a config folder with uncommitted changes logs no warning
      - No module under packages/argonyx/src reads project settings through git
    scope:
      - packages/argonyx/src/config
      - packages/argonyx/src/watcher
      - packages/argonyx/src/runs
      - packages/argonyx/src/cli/watch.ts
      - packages/argonyx/src/db
      - packages/argonyx/test
  - id: init-and-update
    agent: builder
    description: Add argonyx update and update list, make init copy every built-in definition into the config folder with fork records, and apply updates atomically without touching modified or conflicting definitions.
    dependencies: [config-folder, config-location]
    acceptance_criteria:
      - init creates the config folder holding a copy of every built-in agent, skill and workflow and a lock file recording both hashes
      - Each copy carries forked_from naming the built-in and its content hash
      - update list prints every definition that is not current with its state, lists the files that differ for a conflict, and writes nothing
      - update applies update available, new and missing definitions, leaves modified and conflicting ones untouched, and prints each action
      - Conflicts are printed before any file is written
      - update with --take-upstream replaces one conflicting definition and keeps the old copy under the backup folder, and --keep-mine records the current built-in as the new base
      - update names a definition that does not exist as an error and changes nothing
      - update refuses to run while the watch lock is held
      - Running update on a config folder with no lock file copies every built-in
    scope:
      - packages/argonyx/src/cli
      - packages/argonyx/src/config
      - packages/argonyx/test
  - id: library-at-start
    agent: builder
    description: Make the watcher load the library once at start from the config folder, pass the loaded set to each run, and print one line when updates are available.
    dependencies: [init-and-update]
    acceptance_criteria:
      - An agent edited in the config folder is used by a run after the watcher restarts and not before
      - Each run records the content hash of every definition it used
      - The watcher prints one line naming the number of definitions with updates when there are any and prints nothing when there are none
      - The watcher never changes a definition file
    scope:
      - packages/argonyx/src/runs
      - packages/argonyx/src/watcher
      - packages/argonyx/src/cli/watch.ts
      - packages/argonyx/test
  - id: project-add
    agent: builder
    description: Make project add write suggested setup and gates into projects/<alias>/settings.yaml, import an existing repository settings file once, and fill in a missing settings file for an already registered path.
    dependencies: [config-folder]
    acceptance_criteria:
      - project add writes the suggested settings to the config folder and not to the repository
      - A repository with .argonyx/settings.yaml has it copied once and the message says the repository file is no longer read
      - An existing settings file in the config folder is never overwritten
      - Adding an already registered path writes a missing settings file and otherwise changes nothing
    scope:
      - packages/argonyx/src/cli/project.ts
      - packages/argonyx/test
  - id: docs-and-messages
    agent: documenter
    description: Reword every message that says settings or gates must be committed to a default branch, make validate read the config folder, and update AGENTS.md and the docs to describe the config folder, init and update.
    dependencies: [library-at-start, project-add]
    acceptance_criteria:
      - AGENTS.md states that operator-edited files live in the config folder, that built-ins are copied by init and updated by update, and that settings and gates are never read from a run's worktree
      - No document says gates must be committed to the default branch for a run to use them
      - The README getting-started steps no longer tell the user to commit the config folder
      - docs/configuration.md documents the folder layout, the pointer file and its precedence, init, update and update list
      - No document tells the user to set ARGONYX_CONFIG_REPO after init --path
    scope:
      - AGENTS.md
      - README.md
      - GLOSSARY.md
      - docs
      - packages/argonyx/src/cli
```

## 9. Validation

The standard gate: `pnpm check` and `pnpm audit --audit-level=high`. Then, by hand: run `argonyx init` in an empty location and see every built-in in the config folder. Edit a copy, run `argonyx update list` and see it reported as modified. Change a built-in in the source tree, rebuild, and see `update list` report an update for an unedited copy and a conflict for the edited one. Run `argonyx update` and confirm only the unedited copy changed.

## 10. Stage criteria

Advances none directly. It is enabling work that removes friction from running the workflow. The guardrail it keeps, that settings and gates never come from the worktree a run changes, is the one S4.2 relies on, and the implementing PR must show that no stage document is contradicted. The recorded definition and settings hashes keep the audit trail the stages rely on.

## 11. Risks and notes

- Copies stop receiving built-in improvements until `update` is run. D11 prints a line at every watcher start and `update list` shows the detail. A definition an operator never edits is updated cleanly in one command.
- A definition's `content_hash` covers its own files, including the `forked_from` line. That is why the lock stores both `upstream_hash` and `installed_hash` and compares the local file to the second, so writing `forked_from` never reads as a local edit.
- Changing a setting needs a watcher restart. This is deliberate: it removes the races a live reload would create.
- A project whose settings file is invalid at start stays unavailable until the watcher restarts.
- The config folder is private to one machine unless the owner puts it in Git. A team that wants shared gates does that or copies the file. Nothing in Argonyx requires it.
- An agent shell runs as the user with no sandbox (spec 10 D6). It could write to the config folder if it tried. The worktree boundary prevents accidents and the sandbox (issue 55) is what would prevent deliberate action.
- Specs 04 and 08 describe `project add` and the three-layer read. Where they differ from this spec, this spec wins, and a reader should check this one first.
