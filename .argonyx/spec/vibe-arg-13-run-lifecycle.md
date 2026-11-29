# vibe-arg-13: Run lifecycle

Status: draft for owner review
Issue: #14
Epic: mvp
Depends on: vibe-arg-03, vibe-arg-08, vibe-arg-09, vibe-arg-10, vibe-arg-11, vibe-arg-12
Read first: `.argonyx/spec/README.md`

## 1. Goal

Build the `RunManager`: everything between "this issue is admitted" and "this run is finished". It claims the single active-run slot for an issue, creates the run's worktree from a fresh default branch, loads and validates definitions from that worktree, records provenance, assembles the engine, runs it under the global and per-project concurrency caps, projects run state onto the tracker through idempotent intents, handles pause, resume, reject, cancel, and shutdown, closes runs lost to a crash, and prunes leftover worktrees. After this spec, a run can be started and driven by calling the manager; the watcher (spec 14) only decides what to admit.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | All work happens in git worktrees at `<repo>/.argonyx/worktrees/<alias>-<n>-r<seq>`, excluded through `.git/info/exclude`. Argonyx never touches a user's working copy and never keeps a managed clone. Nested worktrees are intentional. |
| D2 | A branch is `argonyx/<alias>-<n>-<slug>` for the first run of an issue and `argonyx/<alias>-<n>-<slug>-r<seq>` for later runs, created from a fresh `origin/<default>` with no tracking. |
| D3 | One active run per issue. The store enforces it (`active_runs`). A second admission is skipped, not queued. |
| D4 | Project-layer definitions (agents, skills, workflows, prompts) execute from the run's own worktree (branched from the default branch, so they are frozen at creation and auditable); built-in definitions are read in place from the running Argonyx version. The user library is read from the config repo's default branch through git; its commit SHA is recorded, and a dirty config repo records a warning on the run. Settings the watcher needs are read from the default branch (spec 08). |
| D5 | Every external write (marker, comment, push, PR, issue creation) is an engine action with an intent row (`pending`, then `done`) keyed by run and action. Recovery checks the provider before redoing a pending intent. |
| D6 | There is no mid-run crash recovery. On startup, any run left `running` is closed with the terminal outcome `interrupted` (or `success` if its PR intent is `done`), and its worktree and unpushed branch are removed. A graceful shutdown closes active runs the same way (`interrupted`, reason `shutdown`). Re-admission as a new run, capped by `max_consecutive_interruptions`, is the watcher's job. |
| D7 | Two concurrency caps: a global cap across all projects and a per-project cap, which a project's settings may lower but never raise above the global cap. A paused run holds no slot. |
| D8 | Run state is projected onto markers: `running` while active; `needs-human` plus a comment at a punch-out; `done` or `failed` set by the workflow's actions; terminal runs clear `running` and `needs-human`. The labels are a projection of SQLite state, not the source of truth. |
| D9 | Terms: resume (a human approves a punch-out) continues the same run and worktree; a new run (trigger re-added after failure or rejection, or automatic re-admission after an interruption) plans from scratch in a fresh worktree with fresh budgets and carries `previous_run_id`. |
| D10 | A failed or cancelled run's worktree is kept until pruned so it stays inspectable. A successful run's worktree is removed after delivery (the branch remains). |
| D11 | LLM provider auth and the model catalog stay with Pi: the manager builds one `ModelRuntime` from Pi's standard credential and model files and nothing else from the machine's Pi setup. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Worktree creation from a fresh default branch, naming, exclusion, base SHA | `worktrees` |
| R2 | `RunManager.start` claims the slot, creates the worktree, loads and validates definitions from the worktree, records provenance, and runs the engine | `run-start` |
| R3 | `withIntent` and the marker and comment projection helpers with provider probes | `intents` |
| R4 | Pause, terminal, and rejection handling that projects markers and comments idempotently | `run-end` |
| R5 | Resume of a paused run and reject | `run-end` |
| R6 | Global and per-project caps | `scheduler` |
| R7 | Cancel a run, graceful shutdown | `cancel-shutdown` |
| R8 | Startup sweep and `argonyx prune` | `sweep-prune` |
| R9 | Run input assembly including the previous run's context | `run-input` |
| R10 | Engine assembly (model runtime, deps, tool policy, snapshots) | `engine-wiring` |
| R11 | The project's `setup` commands run once in each new worktree before the engine starts, with `setup_failed` handling | `run-start` |

## 4. Deferred work

none. Non-goals: admission, polling, routing, dependency checks (spec 14); the action implementations that deliver the PR (spec 15); mid-run recovery.

## 5. Design

**Location.** `packages/argonyx/src/runs/{manager.ts,worktrees.ts,intents.ts,projection.ts,scheduler.ts,sweep.ts,run-input.ts,engine-wiring.ts,model-runtime.ts,slug.ts}`, `src/cli/prune.ts`.

**`ProjectRuntime`.** The manager works with a per-project bundle assembled by spec 08 and used by spec 14: `{ record, repoPath, defaultBranch, issueSource, codeHost, userSettings, projectSettings (snapshot + commitSha), configRepoPath, alias }`. Nothing in the manager assumes one project.

**Worktrees (`worktrees.ts`).** `createWorktree({ repoPath, alias, issueKey, slug, seq, defaultBranch })`: fetch (`git fetch origin <default>` when an `origin` remote exists; failure is a warning and the local branch is used); base ref is `origin/<default>` when present else `<default>`; `branch = argonyx/<alias>-<n>-<slug>` plus `-r<seq>` when `seq > 1`; path `<repo>/.argonyx/worktrees/<alias>-<n>-r<seq>`; `git worktree add --no-track -b <branch> <path> <baseRef>`; `baseSha = git rev-parse <baseRef>`. Ensure the exclude entry (`git rev-parse --git-path info/exclude`). Refuse if the path or branch already exists unless it belongs to a terminal run with the same name (then remove it first). `removeWorktree(...)` runs `git worktree remove --force <path>` and `git branch -D <branch>` only when the branch is not on the remote (`git ls-remote --exit-code --heads origin <branch>` returns non-zero) or the caller says it is unpushed. All git calls use argument arrays.

**Slug (`slug.ts`).** Lowercase ASCII kebab-case from the issue title, non-alphanumerics collapsed to `-`, trimmed, at most 40 characters, never empty (falls back to `issue`).

**Intents (`intents.ts`).**

```ts
export async function withIntent<T>(store: Store, runId: string, actionKey: string, kind: string, opts: {
  probe(): Promise<{ done: boolean; effectRef?: string }>;   // has the effect already happened at the provider?
  perform(): Promise<{ effectRef?: string; value?: T }>;
}): Promise<{ status: "skipped" | "performed"; value?: T; effectRef?: string }>;
```

Behavior: if an intent for (`runId`, `actionKey`) has a `done` event, return `skipped`. Otherwise `beginIntent` (if not already begun), append `pending`, call `probe`; when `done`, append `done` with the effect reference and return `skipped`; else `perform`, append `done` with the effect reference, and return `performed`. If `perform` throws, append `failed` and rethrow. A new run never reuses an old run's intents (keys are scoped by run id).

**Projection helpers (`projection.ts`).** `setMarkerIntent`, `clearMarkerIntent`, and `postCommentIntent` wrap `withIntent` with the canonical action keys defined in spec 15 (`marker:set:<marker>`, `marker:clear:<marker>`, `comment:<kind>[:<detail>]`), so a marker or comment written by the manager and by a workflow action is the same intent and is never duplicated, and with probes: a marker probe reads `getIssue` and checks the marker set; a comment probe uses `findComment(key, "argonyx-run: <runId>/<actionKey>")`, and every comment the engine posts ends with the line `argonyx-run: <runId>/<actionKey>` so recovery can find it. Spec 15's actions reuse these helpers.

**Starting a run (`manager.ts`).**

```ts
class RunManager {
  constructor(deps: ManagerDeps);                                  // store, logger, clocks, runAgent, scheduler, newId
  start(project: ProjectRuntime, admission: Admission): Promise<StartResult>;
  resume(project: ProjectRuntime, runId: string, resolution: { kind: "approved" | "rejected"; actor?: string }): Promise<ResumeResult>;
  cancel(runId: string, reason: string): Promise<void>;
  shutdown(graceMs: number): Promise<void>;
  sweep(projects: ProjectRuntime[]): Promise<SweepReport>;
  onSettled(listener: (runId: string, outcome: RunOutcome) => void): void;
}
interface Admission { issue: Issue; workflowName: string; routeRule: string; previousRunId?: string; resolvedBy?: "poll" | "readmission" }
type StartResult = { ok: true; runId: string } | { ok: false; reason: "active_run_exists" | "no_capacity" | "definitions_invalid" | "worktree_failed" | "provider_unavailable"; detail?: string };
```

`start` performs these steps in order:

1. `scheduler.tryAcquire(projectId)`; no capacity returns `no_capacity` and nothing else happens.
2. Compute `runId`, `seq = lastRunForIssue + 1`, branch, worktree path, `baseSha` (the fetch and rev-parse of `createWorktree`'s planning half, which has no side effect on the tree), the profile snapshot (spec 08), the config repo SHA and dirty flag, the `body_hash` (sha-256 of the issue body, stored as a payload), and `definition_commit_sha = baseSha`.
3. `store.createRun(...)` with all provenance columns. This claims the active slot; `active_run_exists` releases the scheduler slot and returns.
4. Create the worktree; on failure finish the run `failed` with reason `worktree_failed` and release.
5. Set the `running` marker through `setMarkerIntent`, and clear any stale `failed`, `done`, and `needs-human` markers left by an earlier run of the same issue through `clearMarkerIntent`.
6. Load definitions from the worktree's `.argonyx/` (project layer), the user library source (config repo default branch), and the built-in library; run `validateDefinitions` with the real tool, tier, action, and guard name sets and the active profile's tiers; any error finishes the run `failed` with reason `definitions_invalid` and a comment listing every error, and clears `running` and sets `failed` through intents. Record `run_definitions` (source layer, hashes, `eval_status` `never_evaluated` until Stage 3 adds eval tables) and a warning event when the config repo is dirty.
7. Run the project's `setup` commands (from the default branch settings snapshot) in the worktree, in order, through spec 10's gate runner with the setup rules (below), recorded under a step `setup`. A setup failure finishes the run `failed` with reason `setup_failed`, a comment naming the failing command with the redacted output tail, and the `failed` marker through intents; the worktree is kept for inspection.
8. Assemble the engine (below) and start `executeRun` without awaiting it; the returned promise is tracked so `shutdown` can wait.
9. When the promise settles, call `handleOutcome`.

**Handling outcomes (`run-end` in `manager.ts`).**

- `paused`: post the comment "Paused at punch-out `<name>`: `<message>`" (followed by the full limit notice text when the pause came from an exhausted limit) through `postCommentIntent` (action key `comment:pause:<punchOut>:<stepId>`), set `needs-human`, clear `running`, release the scheduler slot (D7). The run row remains in `active_runs`, so the issue stays claimed.
- `success`: remove `running` (the workflow's actions set `done`), remove the worktree (D10), release.
- `failed` (any reason, including `rejected`): clear `running` and `needs-human`; if the workflow's `on_failure` actions did not set `failed`, set it and post a comment with the reason and the origin step through intents; keep the worktree; release.
- `cancelled`: clear `running` and `needs-human` and leave the trigger alone (a human removed it); keep the worktree; release.
- Any thrown exception from the engine finishes the run `failed` with reason `engine_error` (message redacted) and follows the `failed` path.
- Every settled run calls `onSettled`.

`resume`: refuse when the run is not `paused`; read the issue fresh and collect the comments posted after the `paused` event (excluding comments ending in an `argonyx-run:` line) to pass as `resolution.comments`; acquire a slot (`no_capacity` returns without changes, so the next poll retries); for `approved`: clear `needs-human`, set `running`, call `resumeRun` with the engine rebuilt for the existing worktree (definitions are reloaded from that worktree, which is unchanged since the run began), and handle the outcome as above; for `rejected`: call `resumeRun` with `rejected`, which finishes the run `failed` with reason `rejected`, then the `failed` path.

**Run input (`run-input.ts`).** `buildRunInput(project, issue, previous?)` returns `{ issueKey: "<alias>-<n>", title, body, comments, previous }` where `comments` are the issue's comments excluding any ending in an `argonyx-run:` line, limited to those after the previous run's finish time when there is a previous run, and `previous` is `{ runId, outcome, reason, originStep }` read from the store. Prior artifacts are readable by reference through the store but are not placed in the input.

**Engine wiring (`engine-wiring.ts`).** `buildEngineDeps(...)` supplies the store, definitions, the profile and limits (spec 08 `ResolvedLimits` from user settings, workflow, and project, never above ceilings), `allowed_models`, `runAgent` from `@argonyx/subagents` with the `ModelRuntime`, the guard registry (spec 10), the step handler registry with `plan` (11) and `execute_plan` (12), the action registry (spec 15 fills it; until then a registry with the actions available at this point), `projectSettings`, `snapshot: snapshotWorktree`, and `toolPolicy` built per task from `protected_paths` and the task scope. The `provider_extensions` setting is passed as explicit extensions to every agent session. `RunContext` carries `baseSha` and `specFileName` (`issue-<alias>-<n>-<slug>.md`).

**Model runtime (`model-runtime.ts`).** Builds one `ModelRuntime` per process from Pi's standard credential and model-catalog locations (a spike task confirms the defaults and that nothing else from `~/.pi` is read: extensions, skills, context, prompts stay isolated by the subagents package). Provider credentials are never read, logged, or stored by Argonyx.

**Scheduler (`scheduler.ts`).** `RunScheduler({ globalCap, perProjectCap(projectId) })`. `tryAcquire(projectId)` and `release(projectId)` count runs in `running` state in this process; capacity is `running < globalCap` and `runningForProject < min(perProjectCap, globalCap)`. Admission order across projects is the watcher's responsibility; the scheduler only answers capacity.

**Cancel and shutdown.** `cancel` aborts the run's `AbortController`; the engine finishes the run `cancelled`. `shutdown(graceMs)` aborts every active run's controller with reason `shutdown`, waits up to `graceMs` for them to settle, then closes any still active with outcome `interrupted` (reason `shutdown`), removes their worktrees and unpushed branches, clears `running` through intents when the provider is reachable, and returns.

**Sweep and prune (`sweep.ts`, `src/cli/prune.ts`).** `sweep(projects)` runs at watcher startup: (1) every run in state `running` with no in-process owner is closed: `success` when its PR intent is `done`, else `interrupted` with its worktree and unpushed branch removed and `running` cleared through intents; (2) `active_runs` rows whose run is terminal are deleted; (3) worktrees under `.argonyx/worktrees/` whose run is unknown or terminal are listed in the report and removed, except `failed` and `cancelled` runs' worktrees, which are kept until `argonyx prune`; (4) `git worktree prune` runs. `argonyx prune [--project <id>] [--dry-run] [--include-failed]` removes worktrees of terminal runs (failed and cancelled only with `--include-failed`, otherwise only ones older than 7 days) and prints what it removed.

## 6. Relevant Files

`packages/argonyx/src/runs/*`, `src/cli/prune.ts`, `packages/argonyx/test/runs/**` (temporary repositories with a local bare `origin`, the file provider fixture, scripted agents), `docs/runs.md`.

## 7. Step-by-step breakdown

1. Implement slug and worktree creation and removal with a temporary repository and bare remote.
2. Implement `withIntent` and the projection helpers with the file provider.
3. Implement the scheduler.
4. Implement run input assembly and model runtime wiring (with the spike).
5. Implement `start` through the engine launch.
6. Implement outcome handling, resume, and reject.
7. Implement cancel and shutdown.
8. Implement sweep and prune.
9. Write end-to-end tests and `docs/runs.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: worktrees-and-slug
    agent: builder
    description: Implement slug, createWorktree, removeWorktree, and the exclude entry using git through execFile.
    dependencies: []
    acceptance_criteria:
      - The worktree is created at the specified path on the specified branch from origin/default with no tracking and the base SHA is returned
      - A rerun gets the -r<seq> branch suffix and a fresh worktree
      - removeWorktree deletes an unpushed branch and keeps a branch that exists on the remote
      - The exclude entry is added once and no tracked file changes
    scope:
      - packages/argonyx/src/runs/worktrees.ts
      - packages/argonyx/src/runs/slug.ts
      - packages/argonyx/test/runs
  - id: intents
    agent: builder
    description: Implement withIntent and the marker and comment projection helpers with provider probes and the argonyx-run comment line.
    dependencies: []
    acceptance_criteria:
      - A second call with the same run and action key performs nothing when the first is done
      - A pending intent whose effect already exists at the provider (marker present, comment with the run line present) becomes done without a second write
      - A throwing perform records failed and rethrows
    scope:
      - packages/argonyx/src/runs/intents.ts
      - packages/argonyx/src/runs/projection.ts
      - packages/argonyx/test/runs
  - id: scheduler
    agent: builder
    description: Implement RunScheduler with the global and per-project caps.
    dependencies: []
    acceptance_criteria:
      - Capacity honors the global cap and the lower of the project cap and the global cap
      - A paused run does not count against either cap
    scope:
      - packages/argonyx/src/runs/scheduler.ts
      - packages/argonyx/test/runs
  - id: run-input-and-model-runtime
    agent: builder
    description: Implement buildRunInput and the ModelRuntime construction, including the spike on Pi's default credential and catalog locations.
    dependencies: []
    acceptance_criteria:
      - Comments authored by the engine (ending in an argonyx-run line) are excluded and earlier comments are excluded when a previous run exists
      - The PR states which files the ModelRuntime reads and confirms that no Pi extension, skill, or context file is read
      - No credential value is logged or stored
    scope:
      - packages/argonyx/src/runs/run-input.ts
      - packages/argonyx/src/runs/model-runtime.ts
      - packages/argonyx/test/runs
  - id: run-start
    agent: builder
    description: Implement RunManager.start and the engine wiring through to launching executeRun.
    dependencies: [worktrees-and-slug, intents, scheduler, run-input-and-model-runtime]
    acceptance_criteria:
      - A second start for an issue with an active run returns active_run_exists and changes nothing
      - Definitions are loaded from the worktree and invalid definitions finish the run failed with every error in the comment
      - Setup commands run in order in the new worktree before the engine starts, a failing command finishes the run failed with setup_failed and the output tail in the comment, and setup is not repeated on resume
      - The run row records workflow, route rule, body hash, profile snapshot hash, library SHA, definition SHA, branch, and worktree path
      - A dirty config repo records a warning event
      - No capacity returns no_capacity with no run row created, and the result names which cap (global or per project), its current running count and value, and the setting that sets it
    scope:
      - packages/argonyx/src/runs/manager.ts
      - packages/argonyx/src/runs/engine-wiring.ts
      - packages/argonyx/test/runs
  - id: run-end
    agent: builder
    description: Implement outcome handling, resume, and reject with marker and comment projection.
    dependencies: [run-start]
    acceptance_criteria:
      - Pause posts one comment, sets needs-human, clears running, releases the slot, and keeps the issue claimed
      - Approved resume clears needs-human, sets running, and continues the same run in the same worktree; rejected resume ends the run failed with reason rejected
      - Success removes the worktree; failed and cancelled keep it
      - An engine exception finishes the run failed with engine_error and a redacted message
    scope:
      - packages/argonyx/src/runs/manager.ts
      - packages/argonyx/test/runs
  - id: cancel-shutdown
    agent: builder
    description: Implement cancel and shutdown.
    dependencies: [run-end]
    acceptance_criteria:
      - cancel finishes the run cancelled and leaves the trigger marker alone
      - shutdown closes runs that do not settle within the grace period as interrupted with reason shutdown and removes their unpushed worktrees
    scope:
      - packages/argonyx/src/runs/manager.ts
      - packages/argonyx/test/runs
  - id: sweep-prune
    agent: builder
    description: Implement sweep and the prune command.
    dependencies: [run-end]
    acceptance_criteria:
      - A run left running with no owner becomes interrupted and its worktree and unpushed branch are removed; one whose PR intent is done becomes success
      - Stale active_runs rows for terminal runs are deleted
      - prune --dry-run lists without removing; failed and cancelled worktrees are removed only with --include-failed or after 7 days
    scope:
      - packages/argonyx/src/runs/sweep.ts
      - packages/argonyx/src/cli/prune.ts
      - packages/argonyx/test/runs
  - id: e2e-and-docs
    agent: documenter
    description: Write end-to-end tests of start, pause, approve, reject, cancel, and sweep with scripted agents and the file provider, and write docs/runs.md.
    dependencies: [cancel-shutdown, sweep-prune]
    acceptance_criteria:
      - A scripted run completes from start to success through the manager and the file provider shows the markers at each stage
      - docs/runs.md documents naming, markers, caps, the sweep rule, and the resume versus new run terms
    scope:
      - packages/argonyx/test
      - docs/runs.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [e2e-and-docs]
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
node packages/argonyx/bin/argonyx.js prune --help
```

## 10. Stage criteria

Advances S4.5 (every run carries its provenance, and an interrupted or failed run is traceable to a run and step) and S4.3 (the pause, approve, and reject paths record who acted and when, and `failed` is distinct from `interrupted`). It does not test bypass attempts.

## 11. Risks and notes

- A crash between a provider write and its `done` intent is the reason the probes exist; the tests inject a failure at that exact point.
- Removing an unpushed branch on a sweep deletes local work by design (the worktree is disposable); a pushed branch is always kept.
- Windows: removing a worktree can fail while a process holds a file; `removeWorktree` retries briefly and then reports, leaving the directory for `prune`.
