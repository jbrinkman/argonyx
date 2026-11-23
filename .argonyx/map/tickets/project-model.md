# Project model

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: none

## Question

Does Argonyx manage one project (repository) per installation or workspace, or several at once? Kairon used a single-project model; this version is open. Decide: what a "project" is (repository, workspace, or something broader), whether one running Argonyx instance watches several, where configuration lives (per project, per user, or both) and which wins, where the SQLite database file lives (per repository, per user, or one global file with `project_id`; the observability schema already carries `project_id` on every run), how worktrees and concurrency limits scale across projects, how workflows and agents are shared or scoped across projects, how GitHub credentials and repositories are mapped, and what the TUI shows (one project at a time or a cross-project view). Name which parts are MVP and which can wait; the MVP skeleton spec depends on the answer.

## Resolution

Closed. Argonyx is a standalone, multi-project application from day one. Decisions:

1. **Project.** One project is one Git repository. Identity is a generated, stable `project_id` (no natural key exists). The name, local path, an issue-source block, and a code-host block (each with a provider kind and typed settings; for GitHub, `owner/repo`) are attributes, so renames and moves keep history. See the amendment from the GitHub integration shape ticket.
2. **Multi-project from day one.** One running Argonyx process watches every registered project. Nothing may assume a single project or a global singleton for config, DB handle, or limits. Kairon's per-folder instance model was tried for months and rejected.
3. **Config split.** A private Git repository (the config repo, created by `argonyx init`) holds portable, non-secret content: the shared library (agents, workflows, skills), user settings (tier-to-model mappings, global concurrency cap, defaults), and the project list (`project_id`, name, `owner/repo`). Machine-specific absolute paths live outside the repo in `~/.local/state/argonyx/paths.json`, keyed by `project_id`. Each project repo holds its own `.argonyx/` (project settings, project-specific definitions, evals). Project overrides shared for same-named definitions. This also serves Stage 5 (definitions committed with history).
4. **No credentials by default.** Argonyx core stores no credentials, not even references. The `gh` provider delegates all GitHub access and auth to `gh`. Argonyx does not read `GH_TOKEN` and does not switch accounts. Preflight at `project add` and before each run goes through the provider and fails with a clear message if the account cannot reach the project. Single-account use is assumed; revisit if that changes. LLM provider auth stays with Pi. Unauthenticated providers are preferred; authenticated providers are allowed as extensions and never required. A provider that needs a secret stores a reference only, and building it reopens this decision. See the amendment from the GitHub integration shape ticket.
5. **Database.** One SQLite DB for the installation in the user data directory (`~/.local/share/argonyx/argonyx.db` or platform equivalent), every run carrying `project_id`. WAL mode, single writer process. Never inside a repo.
6. **No managed clone.** Argonyx uses the existing checkout registered at `project add`. All work happens in git worktrees at `<repo>/.argonyx/worktrees/<run-or-issue>`, excluded through `.git/info/exclude` (no tracked `.gitignore` change). Deleting the repo removes everything with it. Nested worktrees are intentional. A prune command and a startup sweep clean up after crashed runs.
7. **Where definitions are read.** (Applies to settings, gates, and definitions. Issue content is not read this way; it comes from the issue source.) Agents, skills, workflow steps, and prompts execute from the run's own worktree (branched from the default branch, so they are frozen at creation and auditable). Settings the watcher needs before a worktree exists (labels, poll interval, per-project cap, issue-to-workflow routing) are read from the default branch of the checkout using `git show origin/<default>:.argonyx/...`, never from the working tree. These two file sets stay separate in the format. The definition commit SHA is recorded on each run.
8. **Shared library reads.** At run start the library is read from the default branch of the config repo through git, not its working tree. The commit SHA is recorded on the run, and each resolved shared definition is stored by content hash in `payloads`. A dirty config repo at run start produces a warning recorded on the run. Argonyx never commits to the config repo itself; the user commits and pushes.
9. **Fork.** `argonyx fork <definition> --project <id>` copies a shared definition, its evals, and its iteration log into the project's `.argonyx/`. The copy records `forked_from` (name, source, content hash) and is independent afterward. Prior iterations are kept as read-only lineage. Upstream changes are never merged automatically.
10. **Evals.** Each definition (agent, workflow, skill) carries its own evals, rubric, cases, and iteration log next to it: shared ones in the library, project ones in the project's `.argonyx/`. Eval runs and iterations go in the same global DB, keyed by definition identity: `source` (shared or project), `project_id` (null for shared), name, and content hash of definition plus its evals. Pass status follows the hash, so an unmodified fork inherits the upstream's passing status and any edit to prompt or evals invalidates it, with no special rule. The eval framework itself (audit, judge, thresholds) stays with the Stage 3 ticket.
11. **No blocking in the MVP.** Each run records the eval status of every definition it resolves (passing, failing, never evaluated, against the current hash) and flags the run if any is not passing. Nothing blocks a run in the MVP. The user is assumed to change definitions on a feature branch and merge after evals pass. Enforcement is deferred to a tested Stage 4 guard.
12. **Concurrency.** Two caps in user settings: a global cap across all projects, and a per-project cap. A project's own `.argonyx/` settings may lower its cap, never raise it above the global cap.
13. **Registry commands.** `argonyx init`, `project add <path>` (validates git and `gh`, mints the ID), `project list`, `project remove <id>`, `project move <id> <path>` (keeps the ID), and `fork`. `add`, `remove`, and `move` edit the config repo files and leave them uncommitted.
14. **Remove.** `project remove` unregisters, prunes Argonyx worktrees, and removes the exclude entry. It leaves the committed `.argonyx/` alone. DB rows stay, marked inactive, because the audit trail is insert-only. A purge command is not MVP.
15. **Process model.** A long-running standalone process (`run` or `watch`) watches all registered projects. Management commands operate on the files and DB directly. There is no daemon or IPC in the MVP. The TUI later attaches as a reader of the DB.
16. **Unavailable projects.** A missing path, non-git directory, or unreachable `gh` repo marks the project `unavailable` with a reason and records an event. Other projects keep running. Argonyx rechecks each poll and recovers automatically, and never auto-removes a project.
17. **TUI.** Out of MVP (after Stage 3). It opens on a cross-project overview (status, active runs, recent outcomes) and drills into one project from the global DB filtered by `project_id`. No schema change is needed to support it.

**MVP.** Registry and commands, multi-project watching, global DB, worktrees under `.argonyx/worktrees`, both concurrency caps, `gh` preflight, unavailable handling, shared library with fork, run records of definition source, SHA, hashes, and eval status.

**Later.** TUI control channel, purge command, per-project `gh` account pinning, a branch override for testing definitions, commit-on-request for the config repo, fairness or priority scheduling, blocking guards for failing evals.

## Impact on other tickets

- **Node/TS stack and repo layout:** the AGENTS.md rewrite must drop harness-neutrality language and credential references (Argonyx stores no GitHub credentials; Pi owns LLM auth). Add the multi-project, config-repo, and worktree rules.
- **GitHub integration shape:** `gh` CLI only, so the `gh` versus Octokit question is closed. Worktree location is fixed (decision 6). Concurrency is two-tier (decision 12). Multi-project polling is in scope.
- **Workflow and agent definition format:** must separate watcher-time settings from run-time definitions, support shared and project sources with same-name override, carry `forked_from`, and co-locate evals with each definition.
- **Observability schema:** add `definition_source`, library commit SHA, definition commit SHA, and per-definition eval status to run records. Eval tables key on definition identity and content hash.
- **Stage 3 eval framework (not yet specified):** consumes decisions 9 to 11.
- **Issue mirroring and Projects layout:** boards and issues are per project; decide whether one board spans projects.

## Amendment (from the Node/TS stack and repo layout ticket)

Decision 3 described a "shared library" in the private config repo, and decision 13 had `argonyx init` create the config repo with a starter library. That changes. Definitions now resolve from three layers: the project's `.argonyx/`, then the user library (the config repo), then the built-in library shipped inside the running Argonyx version, with the closest layer winning. Built-ins are read in place and never copied, so `argonyx init` creates only settings and an empty user library, and updating Argonyx updates the built-ins without touching the config repo. Everything else in the resolution stands, including decision 8 (the run reads the user library from the config repo's default branch and records the commit SHA) and decision 9 (fork; `forked_from` can now point at a built-in).

## Amendment (from the GitHub integration shape ticket)

GitHub is the first implementation of two provider interfaces, `IssueSource` and `CodeHost`, so the project model is no longer GitHub-specific.

- **Decision 1.** A project carries an issue-source block and a code-host block, each with a provider kind and typed settings, instead of a GitHub `owner/repo`. For GitHub both blocks point at the same `owner/repo`. Core code never reads provider-specific settings.
- **Decision 4.** Replaced by "no credentials by default". Core stores none. The `gh` provider delegates auth to `gh`. Unauthenticated providers are preferred and authenticated ones are allowed as extensions. A provider needing a secret stores a reference only and reopens this decision when built.
- **Decision 7.** The default-branch read covers settings, gates, and definitions. Issue content comes through `IssueSource` (a fresh read before each spawn), and the body hash is recorded on the run.
- **Decision 13.** `project add` validates git and the configured providers through their preflight, not `gh` specifically. The file provider keeps its issues in a provider-owned directory outside every repo and worktree (default `<user data dir>/argonyx/issues/<project_id>/`), reached only through the interface.
- **Decision 16.** Unavailable also covers a provider preflight failure or rate limit, with per-project backoff.
- **Decision 12.** Unchanged. Concurrency admission order across projects is round-robin (see the GitHub integration shape resolution).
