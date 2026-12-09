# vibe-arg-18: Read settings from disk

Status: draft for owner review
Issue: TBD
Epic: mvp
Depends on: vibe-arg-08, vibe-arg-10, vibe-arg-13, vibe-arg-14 (all merged)
Supersedes: the settings-source decisions of vibe-arg-08 (D7, R5, R8), vibe-arg-10 (D4, D6 third rule, D8), and the matching text in vibe-arg-04, 13 and 14. Those specs stay as written. They record what was built and decided then. This spec is the current design, and where the two disagree this one wins.
Read first: `.argonyx/spec/README.md`

## 1. Goal

Argonyx reads a project's settings, gates and setup commands, and the user library, from files on disk. A person changes a setting by editing a local file, and the next run uses it. Git, a branch, a push or a pull request is never required for a setting to take effect. A person may put the files in Git whenever they like.

Spec 08 D7 and spec 10 D4 made Argonyx read project settings from the default branch through git. The reason was sound: an agent working in a worktree must not be able to change the gates that apply to its own run. The cost was too high for a running application. The first self-hosted run (issue 57) ran with no gates and no setup because `.argonyx/settings.yaml` existed on disk but not on `main`, and the only fix was a commit and a push. The user library had the same problem: edits were ignored until committed, and every run warned that the config repo was dirty. This spec removes the git requirement and keeps the protection.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Project settings are read from `<project repo path>/.argonyx/settings.yaml` in the registered repository's working tree on disk. This is the path in `paths.json`, which is the user's checkout, not a run's worktree. Nothing is read from git. |
| D2 | The protection of spec 10 D4 is kept by location. A run's agents work only in `<repo>/.argonyx/worktrees/<run>`. That directory holds a separate checkout, so a change an agent makes to `.argonyx/settings.yaml` there changes nothing that applies to any run. Settings, gates and setup never come from a worktree. |
| D3 | Settings have two scopes. **Run settings** change what happens inside one run: `setup`, `gates`, `protected_paths` and the `limits` overrides. They are read when the run is admitted and that text is the run's snapshot. Editing the file during a run affects the next run, not the one in progress, and a resumed run uses its own snapshot. Two runs admitted at different times may therefore hold different run settings, which is correct because each run has its own worktree, branch and pull request. **Live settings** govern what the watcher does across runs: `concurrency`, `polling`, `routing`, `labels` and the `providers` block. They are read again on every poll and apply to the next admission decision. They are never part of any run's snapshot. Lowering a concurrency cap does not stop a run in progress. It limits how many new ones are admitted. |
| D3a | User settings (`settings.yaml` in the config repo: `concurrency.global`, `polling`, `limits.defaults` and `limits.ceilings`, `profiles`, `active_profile`, `allowed_models`) are also read from disk on every poll, not once at watcher start as today, so a change needs no restart. The same two scopes apply: the global concurrency cap and polling are live, and a run snapshots the resolved profile as it does today (`profile_snapshot_hash`) and its limits. |
| D4 | The audit identity of a run's settings is a content hash. The snapshot text (the whole file, so the run's inputs can be reconstructed) is stored as a payload, content-addressed, and its SHA-256 is recorded on the run, in place of the commit SHA that identified it before. |
| D5 | The user library (`agents/`, `skills/`, `workflows/` in the config repo) is read from the config repo's working tree on disk. Uncommitted edits apply. The config-repo-dirty warning and its record on the run are removed. `settings.yaml` in the config repo is already read from disk and does not change. |
| D6 | Definitions already carry their own `content_hash` (spec 04) and the run records each one. That replaces `library_commit_sha` as the identity of the user library. New runs leave `library_commit_sha` null. The column stays for old rows. |
| D7 | A missing project settings file means defaults, as before. A project with no gates still cannot pass QA (spec 10), and that rule is unchanged. Only the rule that gates must be committed to the default branch is removed, together with the notice that said so. |
| D8 | `argonyx project add` still writes suggested `setup` and `gates` only when the file does not exist. Its message says the file takes effect at once and is yours to commit or not. |
| D9 | Project-layer definitions (`.argonyx/agents`, `skills`, `workflows` in the repository) are out of scope. They are versioned project content that a run reads from its worktree, and their rules do not change here. |
| D10 | The rule moves from `AGENTS.md` into this spec's implementation PR: the "Gates come from the default branch" bullet is replaced by a rule that gates and settings come from the registered repository on disk and never from a run's worktree, and the other places that state the old rule (`docs/configuration.md`, `docs/self-hosting.md`, `docs/guards-and-gates.md`, `docs/runs.md`, `GLOSSARY.md`, `README.md`) are updated. `AGENTS.md` and the docs describe how things are now. They are not point-in-time records. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `readProjectSettings` reads the settings file from disk and returns the settings, the content hash and the text | `project-settings-disk` |
| R2 | A run snapshots its run settings at admission, keeps them and records their hash | `settings-snapshot` |
| R3 | Gates, setup, protected paths and limits use the run's snapshot, and no code path reads settings from git or a worktree | `settings-snapshot` |
| R3a | Concurrency, polling, routing, labels, providers and the user settings are read again on every poll and apply to the next admission without a restart; running runs are not affected | `live-settings` |
| R4 | The user library is loaded from the config repo's working tree, with no dirty-repo warning | `library-from-disk` |
| R5 | `validate`, `project add`, notices and messages no longer mention default-branch commits | `messages-and-validate` |
| R6 | `AGENTS.md` and the docs state the new rule | `docs` |

## 4. Deferred work

none. Non-goals: reading project-layer definitions from disk (D9), sandboxing agent shells so a deliberate edit of the registered repository's files is impossible (issue 55), and any change to how the config repo's own settings or the provider settings are validated.

## 5. Design

**Reader (`config/project-settings-reader.ts`).** `readProjectSettings({ repoPath })` reads `<repoPath>/.argonyx/settings.yaml` with `node:fs/promises`. It returns `{ ok: true, settings, text, contentHash, warnings }`, or `{ ok: false, errors, warnings }` for invalid YAML or a schema error, using the same parse and validation functions as today. A missing file returns defaults with the hash of the empty string. The function takes no `Git` and no default-branch logic. `defaultBranchName` stays where it is, because branch naming is still used for delivery.

**Snapshot.** The watcher (`watcher/poll.ts`) already reads project settings on every poll and hands the project runtime to the run manager at admission, so a run already keeps the settings it was admitted with. This spec keeps that behavior and makes it explicit and auditable: the admission carries `{ settings, contentHash, text }`, the run manager stores the text with `putPayload` and records the hash in a new nullable `settings_hash` column on `runs` (migration `0003`, additive), and a resumed run is rebuilt from that stored text, not from the file.

**Live settings.** `cli/watch.ts` today loads the user settings once and builds the scheduler with a fixed `globalCap`. The watcher instead reloads `settings.yaml` from the config repo at the start of each tick and the scheduler reads the global cap through a function, the way `perProjectCap` already reads the per-project cap from the map that `updateProjectCap` fills on each poll. A reload that fails validation keeps the last good settings, logs one warning naming the file and the error, and retries on the next tick. Active runs are never cancelled or paused by a settings change. A `labels` change while runs are active is not supported until they finish (a run keeps the marker label names it was admitted with, and the watcher reconciles the markers it finds).

**Library.** `config/library.ts` returns an `FsSource` rooted at the config repo, not a `GitRefSource`. `configRepoIsDirty`, the `config_repo_dirty` preflight step and its warning are deleted. Run start loads definitions from that source. `engine-wiring.ts` no longer pins a library commit.

**Resume.** A resumed run reloads definitions from disk. The recorded `content_hash` of each definition is compared with the new one and a change is logged as a warning that names the definition. It does not stop the run. A person who edits an agent while a run is paused chose that.

**Messages.** The notice "until gates are committed to the default branch, a run cannot pass QA", the `project add` text with the same advice, and the `validate` references are reworded. The empty-gates warning stays and now says to add gates to `.argonyx/settings.yaml`.

**Paths.** Paths are built with `node:path` and tests accept both separators (Windows CI).

## 6. Relevant Files

`packages/argonyx/src/config/project-settings-reader.ts`, `config/library.ts`, `watcher/poll.ts`, `watcher/routing.ts`, `runs/manager.ts`, `runs/engine-wiring.ts`, `cli/project.ts`, `cli/validate.ts`, `db/migrations/` (new `0003`), `db/repositories/runs.ts`, the tests beside each, `AGENTS.md`, `README.md`, `GLOSSARY.md`, and `docs/configuration.md`, `docs/self-hosting.md`, `docs/guards-and-gates.md`, `docs/runs.md`, `docs/watcher.md`, `docs/library.md`.

## 7. Step-by-step breakdown

1. Write the tests for R1 from the acceptance criteria, then change the reader.
2. Add the migration and the snapshot, then move every settings reader onto the snapshot.
3. Move the library to a disk source and delete the dirty-repo path.
4. Reword messages, update `validate` and `project add`.
5. Update `AGENTS.md`, the README and the docs.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: project-settings-disk
    agent: builder
    description: Read project settings from the registered repository's working tree on disk and return the settings, the text and a SHA-256 content hash, with no git access. Tests are written first from the acceptance criteria.
    dependencies: []
    acceptance_criteria:
      - An edited, uncommitted .argonyx/settings.yaml in the repository path is read, and a file that is absent returns defaults
      - The result carries a content hash that changes when the file's text changes and is stable when it does not
      - Invalid YAML and a schema violation are returned as typed errors naming the file and are never thrown
      - A settings file in a run's worktree is never read
    scope:
      - packages/argonyx/src/config/project-settings-reader.ts
      - packages/argonyx/test/config
  - id: settings-snapshot
    agent: builder
    description: Snapshot the run settings (setup, gates, protected paths, limits) at admission, store the text as a payload, record its hash on the run through an additive migration, and make every later read in the run use the snapshot.
    dependencies: [project-settings-disk]
    acceptance_criteria:
      - A run keeps the run settings it was admitted with when the file is edited during the run, and the next run uses the edit
      - Two runs admitted before and after an edit hold different gates and each uses its own
      - The run records the settings hash and the payload holds the snapshot text
      - A resumed run uses the snapshot taken at admission for its gates and setup
      - No module under packages/argonyx/src reads project settings through git
    scope:
      - packages/argonyx/src/watcher
      - packages/argonyx/src/runs
      - packages/argonyx/src/db
      - packages/argonyx/test
  - id: live-settings
    agent: builder
    description: Reload the user settings and read the project's live settings on every poll so concurrency, polling, routing, labels and providers apply to the next admission without a restart, keeping the last good settings when a reload is invalid.
    dependencies: [settings-snapshot]
    acceptance_criteria:
      - Lowering concurrency.per_project in the project settings file limits the next admission without a restart and does not cancel or pause a run in progress
      - Lowering concurrency.global in the user settings does the same
      - An invalid edit keeps the last good settings, logs one warning naming the file and the error, and the next valid edit takes effect
      - Editing the file twice between polls uses the last text
    scope:
      - packages/argonyx/src/cli/watch.ts
      - packages/argonyx/src/watcher
      - packages/argonyx/src/runs/scheduler.ts
      - packages/argonyx/test
  - id: library-from-disk
    agent: builder
    description: Load the user library from the config repo's working tree, remove the config-repo-dirty check and warning, and warn on resume when a definition's content hash changed.
    dependencies: [live-settings]
    acceptance_criteria:
      - An uncommitted agent in the config repo's agents directory is found by validate and by a run
      - Admitting a run on a config repo with uncommitted changes logs no dirty-repo warning
      - A definition edited while a run is paused is logged as changed on resume and the run continues
    scope:
      - packages/argonyx/src/config/library.ts
      - packages/argonyx/src/runs
      - packages/argonyx/src/cli/validate.ts
      - packages/argonyx/test
  - id: messages-and-validate
    agent: builder
    description: Reword every notice, warning and command message that says settings or gates must be committed to the default branch.
    dependencies: [library-from-disk]
    acceptance_criteria:
      - project add reports that the settings file takes effect at once and does not tell the user to commit it
      - No source file contains the text "default branch" in a message about where settings or gates are read from
    scope:
      - packages/argonyx/src
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Replace the default-branch rule in AGENTS.md and the docs with the disk rule and its worktree protection.
    dependencies: [messages-and-validate]
    acceptance_criteria:
      - AGENTS.md states that settings and gates come from the registered repository on disk and never from a run's worktree
      - No document says that gates must be committed to the default branch for a run to use them
    scope:
      - AGENTS.md
      - README.md
      - GLOSSARY.md
      - docs
```

## 9. Validation

The standard gate: `pnpm check` and `pnpm audit --audit-level=high`. Then, by hand, edit `.argonyx/settings.yaml` in a registered repository without committing, start a run, and see the edit in the run's recorded settings. Then edit it again during the run and confirm the run keeps the first text.

## 10. Stage criteria

Advances none directly. It is enabling work that removes friction from running the workflow. The guardrail it keeps, that settings and gates never come from the worktree a run changes, is the one S4.2 relies on, and the implementing PR must show that no stage document is contradicted.

## 11. Risks and notes

- A concurrency or polling change does not reach a poll already in flight. It applies from the next tick, at most `poll_interval_minutes` later for a project.
- The settings now follow the checkout. A project whose working copy is on a feature branch, or has uncommitted edits, runs with those settings. That is what this spec asks for.
- An agent shell runs as the user with no sandbox (spec 10 D6). It can edit the registered repository's file if it tries. The worktree separation prevents accidents and not deliberate action. A real sandbox is issue 55.
- A run that starts from a snapshot and a project whose settings file is invalid: the invalid file is returned as a typed error at admission and the issue is failed with a notice, as invalid settings are today.
- The user library can change under a paused run. Resume warns and does not stop (Design, Resume).
