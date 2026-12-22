# MVP spec set (epic: mvp)

Status: draft for owner review. Written from the closed tickets in `.argonyx/map/`. A spec is self-contained for its decisions; this README holds what every spec shares so the specs do not repeat it. Read this file before any spec in the set.

Project alias: `arg`. Specs are `vibe-arg-<nn>-<slug>.md` (produced by a process other than Argonyx). Each spec's mirrored GitHub issue is created after review, labelled `epic:mvp` and without the `argonyx` label, and the spec header's `Issue:` line is filled in then.

## The set

| # | Spec | Advances |
|---|---|---|
| 01 | [scaffolding](vibe-arg-01-scaffolding.md) | none (enabling) |
| 02 | [subagents runner](vibe-arg-02-subagents-runner.md) | S4.5 |
| 03 | [observability store](vibe-arg-03-observability-store.md) | S4.5, S4.4 |
| 04 | [definitions](vibe-arg-04-definitions.md) | S4.1; enabling for S3.3 |
| 05 | [provider interfaces](vibe-arg-05-provider-interfaces.md) | none (enabling) |
| 06 | [local file provider](vibe-arg-06-file-provider.md) | none (enabling) |
| 07 | [gh provider](vibe-arg-07-gh-provider.md) | none (enabling) |
| 08 | [settings and registry](vibe-arg-08-settings-and-registry.md) | none (enabling) |
| 09 | [engine core](vibe-arg-09-engine-core.md) | S4.1, S4.3, S4.5 |
| 10 | [guards and gates](vibe-arg-10-guards-and-gates.md) | S4.2, S4.3 |
| 11 | [plan step](vibe-arg-11-plan-step.md) | S4.1, S4.2 |
| 12 | [execute plan](vibe-arg-12-execute-plan.md) | S4.1, S4.2 |
| 13 | [run lifecycle](vibe-arg-13-run-lifecycle.md) | S4.5, S4.3 |
| 14 | [watcher and admission](vibe-arg-14-watcher-and-admission.md) | S4.3, S4.4 |
| 15 | [delivery actions](vibe-arg-15-delivery-actions.md) | none (enabling) |
| 16 | [built-in library](vibe-arg-16-builtin-library.md) | S3.1, S4.1 |

Build in numeric order. Every `vibe-` spec is built by hand under `AGENTS.md`, one PR per spec with `Closes #<n>`, never by Argonyx. Self-hosting begins after spec 16 merges. Spec 06 is built before spec 07 on purpose: the file provider is the cheap second implementation that tests the interface before `gh` fixes its shape.

Stage criteria are named as S3.1 to S3.3 (`docs/maturity-model/stage-3.md`: prompt design, evaluation, iteration) and S4.1 to S4.5 (`stage-4.md`: workflow definition, guardrails, punch-out evidence, end-to-end success rate, audit trail). "Advances" means the spec builds a capability the criterion depends on, not that the criterion is met. The MVP does not meet S3.2, S3.3, S4.2's adversarial review agents, hooks and sentinel files, S4.3's tested bypass, S4.4's trended number, or the S3.1 load-bearing mapping. Those are charted after the MVP runs.

## Spec format

Every spec has: a header, Goal, Decisions, Scope Coverage (each requirement traced to plan tasks), Deferred work (must be `none` or non-goals), Design, Relevant Files, Step-by-step breakdown, a machine-readable plan block, Validation, Stage criteria, and Risks. The plan block is a fenced `argonyx-plan` YAML block with tasks carrying `id`, `agent`, `description`, `dependencies`, `acceptance_criteria`, and `scope` (paths the task may change). It carries no commands. Validation commands are human-written in the Validation section.

If a spec appears wrong, too large, or conflicts with a stage document or another spec, stop and report it. Do not narrow or reinterpret scope (`AGENTS.md`).

## Shared conventions

**Stack.** Node 24 floor for both packages, `.node-version` 26, pnpm workspace, ESM only, TypeScript strict with `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `erasableSyntaxOnly` (no enums, namespaces, constructor parameter properties), `module: NodeNext`, Vitest, Biome, pino, `typebox` for schemas, `yaml` for YAML, `commander` for the CLI, `node:sqlite` behind the repository layer. Pi packages (`@earendil-works/pi-coding-agent`, `pi-agent-core`, `pi-ai`, `pi-tui`) are pinned to an exact version. Every other dependency needs a one-line justification in the PR and an MIT, Apache-2.0, BSD, or ISC license.

**Commands, from the repo root.** `pnpm install`, `pnpm build`, `pnpm check` (format check, lint, typecheck, test; the single gate). Package scripts: `pnpm --filter @argonyx/argonyx test`, `pnpm --filter @argonyx/subagents test`.

**Layout.**

```
packages/subagents/            agent session runner (spec 02); depends only on the Pi SDK
packages/argonyx/
  bin/argonyx.js               CLI entry (spec 01)
  library/                     built-in agents, skills, workflows (spec 16)
  src/
    cli/                       commander wiring, one file per command group
    logger.ts                  the only module that imports pino
    paths.ts                   platform directories (spec 08)
    db/                        store and migrations (spec 03)
    definitions/               schemas, loader, hashing, validator (spec 04)
    providers/                 IssueSource and CodeHost interfaces, contract/, file/, github/ (specs 05 to 07)
    config/                    settings, registry, default-branch reads (spec 08)
    engine/                    workflow execution (spec 09)
    guards/  gates/            (spec 10)
    plan/                      plan step and execute plan (specs 11, 12)
    issues/                    issue-body validation and the Dependencies parser (spec 11)
    runs/                      worktrees, scheduler, intents, sweep (spec 13)
    watcher/                   polling and admission (spec 14)
    actions/                   engine actions (spec 15)
  test/                        shared fixtures and integration tests
docs/  .argonyx/               stay at the repo root
```

**Errors.** Expected outcomes (a guard verdict, a failed gate, a rejected plan, an invalid definition) are returned as typed values and never thrown. Exceptions are for programmer errors and unexpected I/O failures; the run boundary catches them and records the run as failed. Provider I/O failures throw `ProviderError` (spec 05).

**Logging.** pino, created only in `src/logger.ts`, with a child-logger helper binding `project_id`, `run_id`, and `step_id`. Logs go to stderr as JSON lines. They are separate from the audit trail in SQLite. `packages/subagents` receives a structurally typed logger as a parameter and never imports pino.

**Secrets.** Never log, print, or commit secrets and never put them in command-line arguments. Argonyx core stores no credentials. Anything written to logs or the DB passes through the redaction filter (spec 03) first.

**Tests.** Vitest. Tests that need an external tool or service (a real model, a real GitHub repo, an installed provider extension) are gated by an environment variable and skip with a clear message. A plain `pnpm test` starts none of them. Agent sessions are tested with the fake provider harness from spec 02.

**Commits.** Conventional Commits; every PR references an issue and names the stage criteria it advances.

## Cross-spec contracts

These names are fixed so specs written separately fit together. The spec that defines a contract is named; later specs import it unchanged.

| Contract | Defined in | Shape |
|---|---|---|
| `runAgent(spec, hooks, signal)` and `AgentRunSpec`, `RunHooks`, `AgentRunResult` | 02 | One in-process Pi session per agent step. |
| `Store` (repository layer) and the schema | 03 | All SQL lives behind `Store`. Insert-only audit tables; mutable operational tables (`active_runs`, `poll_schedule`, `waiting_issues`). |
| `AgentDef`, `SkillDef`, `WorkflowDef`, `DefinitionSet`, `loadDefinitions`, `validateDefinitions` | 04 | Layered, hashed, validated together. |
| `IssueSource`, `CodeHost`, `Marker`, `ProviderError`, contract test suites | 05 | Providers speak abstract markers. |
| `UserSettings`, `ProjectSettings`, `ProjectRecord`, `readProjectSettings` | 08 | User settings and registry in the config repo; project settings read from the default branch. |
| `Guard`, `GuardVerdict`, `GuardRegistry`, `StepHandlerRegistry` | 09 | Verdicts: `pass`, `retry`, `fail`, `punch_out`. The engine applies guards; spec 10 supplies them. |
| Built-in guards and `GateRunner` | 10 | `schema`, `scope`, `no_binaries`, gates, command guards. |
| `Plan`, `PlanTask`, plan rules | 11 | Plans carry no commands. |
| `RunManager`, `withIntent`, worktree paths | 13 | One active run per issue. |
| `ActionRegistry` and action names | 09 (registry), 15 (actions) | `set_marker`, `clear_marker`, `post_comment`, `commit_and_push`, `open_pull_request`, `create_issues`, `update_issue`. |

**Markers.** The engine speaks only in `trigger`, `running`, `needs-human`, `failed`, `done`. GitHub maps them to labels `argonyx`, `argonyx:running`, `argonyx:needs-human`, `argonyx:failed`, `argonyx:done` (names configurable per project). Epic labels (`epic:<name>`) are provider-neutral attributes, not markers.

**Run outcomes.** Terminal: `success`, `failed`, `cancelled`, `interrupted`. Non-terminal: `running`, `paused`. A human approving a punch-out resumes the same run; a human rejecting it ends the run `failed` with reason `rejected`; re-triggering after a terminal outcome creates a new run linked by `previous_run_id`. There is no mid-run crash recovery: a run lost to a crash is closed `interrupted` (or `success` when its PR intent is already `done`), its worktree is discarded, and it may be re-admitted as a new run.

**Names.** Issue key is `<alias>-<n>`. Branch: `argonyx/<alias>-<n>-<slug>` for the first run of an issue and `argonyx/<alias>-<n>-<slug>-r<seq>` for later runs. Worktree: `<repo>/.argonyx/worktrees/<alias>-<n>-r<seq>`.

## Choices made while writing the specs (for owner review)

The closed tickets settled the design. These details were not settled there, so each spec states a choice. Confirm or change them during review.

| # | Choice | Where |
|---|---|---|
| 1 | Decided with the owner: a `CodeHost` stores PRs in an external system and the application does not care where, so the local provider's review records live in provider-owned storage, never in a repo or worktree. | 06 |
| 2 | Default config repo location is the platform config directory (`argonyx`), overridable with `ARGONYX_CONFIG_REPO`. The owner accepted the defaults in spec 08 D14 except the maximum poll backoff, which is 15 minutes. Default caps and limits are in spec 08 D14 (global cap 10, per-project cap 10, step timeout 600 seconds, `max_step_executions` 200, ceilings 500, 5, 5, 5, 7200). Decided with the owner: caps of 10 (the value used in Kairon for months) and a 10-minute step timeout, with a very visible, clear notice whenever any step limit or cap is hit (spec 09 'Limit notices'). A cap wait is a temporary delay, not a stopped condition, so it is shown in the watcher log and recorded in the DB but never posted as a comment on the issue (owner decision). | 08 |
| 3 | `provider_extensions` user setting loads Pi provider extensions (for example a CLI-backed provider, non-certifying) into every agent session. | 08, 13 |
| 4 | Decided with the owner: gates (and agent shells) run in the user's normal environment and real `HOME`. No restricted environment, because it would be security theater with a performance cost; the risk is accepted and a real sandbox is later work. Gates keep a per-gate `timeout_seconds` (default 600), must come from the default branch, and may not modify the worktree: a gate that modifies a non-ignored file fails and is not reverted. | 08, 10 |
| 5 | Decided with the owner: every commit runs the project's git hooks (no `--no-verify`) and its message is written by the agent that made the change (Conventional Commit, following the project's conventions); a hook failure is a failed attempt whose output goes back to the agent as feedback. Commits use the fixed `Argonyx` identity with signing disabled. There is no engine-authored finalize commit: delivery requires a clean worktree. Install-time hooks (Husky) exist in a fresh worktree only after the install runs there, which the new project `setup` list (run once in each new worktree before any agent, from the default branch settings) does. | 08, 10, 11, 12, 13, 15, 16 |
| 6 | The architect returns a `commit_type`; the PR title is `<type>: <issue title>` with a lowercased first letter unless it starts an acronym, at most 72 characters. | 11, 15 |
| 7 | Decided with the owner: the engine extracts the issue's requirements and assigns ids (`AC1`, `SC1`, `CN1`); the architect returns each id with the requirement text (so a reader of the spec understands it without opening the issue); the check validates only that every id is covered by at least one existing task. | 11, 16 |
| 8 | One active run per issue is enforced by a mutable `active_runs` table, because the audit tables are insert-only and cannot carry an "active" flag. | 03 |
| 9 | Decided with the owner: question steps (intake, planning) sit in loops so the agent re-runs with the human's answers; counters inside a loop restart each iteration. The validator is read-only and cannot run commands, so acceptance criteria's `Verify:` lines are never executed by the engine; instead the builder prompt requires turning each into an automated test that the project's gates run. There is no per-task review loop by default; a project adds a `review` policy if wanted. | 09, 16 |
| 10 | Decided with the owner: Re-entry after a terminal run requires the trigger to be re-applied after the last run finished (or no `failed` or `done` marker); an interrupted run is re-admitted automatically up to `max_consecutive_interruptions`. | 14 |
| 11 | Decided with the owner: there is no `argonyx status` or `argonyx poll --now` in the MVP. Waits, blocks, limits, and unavailable transitions are logged with clear messages and recorded in the DB for a later status command or the TUI. | 14 |
| 12 | New dependencies named in the specs: `picomatch` (spec 10), `proper-lockfile` (spec 14), and possibly `typebox` in the runner package (spec 02, only if its spike requires it). | 02, 10, 14 |
| 13 | Decided with the owner: A successful run's worktree is removed after delivery; failed and cancelled worktrees are kept until `argonyx prune`. | 13 |
| 14 | Follow-up issues can be duplicated after an interrupted run, because the provider interface has no issue search. Accepted for the MVP. | 15 |
| 15 | The agent prompts in spec 16 are first drafts, and every early run is flagged `never_evaluated`. | 16 |

Added after review (owner decisions):

| # | Choice | Where |
|---|---|---|
| 16 | A human-written issue that is not in the standard structure is not rejected. A deterministic `issue_standard` check (a new `check` step type) detects it, a non-interactive `intake` agent rewrites it into the standard structure (or punches out with exactly the missing information), and the `update_issue` action replaces the issue body after posting the original text as a comment. This reverses the earlier rule that the issue body is never edited and adds `IssueSource.updateBody`. | 04, 05, 06, 07, 09, 11, 15, 16 |
| 17 | The library therefore has five agents (`architect`, `builder`, `validator`, `documenter`, `intake`). | 16 |

## Stage 3 foundation specs (epic: stage-3)

Status: draft for owner review. These four come first in the Stage 3 set because they change the architecture the rest of Stage 3 builds on: where the core ends and clients begin, and whether the store that will hold all eval evidence is backed up. Decided in `.argonyx/map/tickets/core-api-and-client-boundary.md` and `database-backup-and-restore.md`. The eval specs follow once these are reviewed.

| # | Spec | Depends on | Advances |
|---|---|---|---|
| 21 | [core boundary](vibe-arg-21-core-boundary.md) | the MVP | none (enabling) |
| 22 | [backup and restore](vibe-arg-22-backup-and-restore.md) | 21 | S4.5; protects S3.2 and S3.3 evidence |
| 23 | [core API](vibe-arg-23-core-api.md) | 21, 22 | none (enabling) |
| 24 | [HTTP adapter](vibe-arg-24-http-adapter.md) | 21, 23 | none (enabling) |

Build in numeric order. The backup spec waits for the boundary spec on purpose: the boundary spec creates the single composition root and the injected roots, clock and notice sink that backup, its watcher schedule and the pre-migration hook all use, so backup is written once instead of being rewired. Specs 23 and 24 each add the shared contract suite's second implementation, as AGENTS.md requires for an interface.

Each spec ends with "Choices for review" or lists decisions the owner should confirm; spec 21's open points are in its Decisions table (D8 and D9).
