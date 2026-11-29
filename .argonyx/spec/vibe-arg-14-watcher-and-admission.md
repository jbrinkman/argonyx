# vibe-arg-14: Watcher and admission

Status: draft for owner review
Issue: #15
Epic: mvp
Depends on: vibe-arg-11, vibe-arg-13
Read first: `.argonyx/spec/README.md`

## 1. Goal

Build the long-running process that watches every registered project and decides which issues become runs: `argonyx watch`. It polls each project's issue source on an interval, reconciles human actions on active runs (approve, reject, cancel), applies the admission rules (re-entry eligibility, `Dependencies:`, routing, capacity), backs off per issue and per project, and hands admitted issues to the `RunManager`. Because dependency waits and cap waits write nothing to the tracker, the watcher logs every wait, block, limit, and unavailable transition with a clear message and records it in the DB, where a later status command or the TUI can read it. There are no status or poll commands in the MVP (owner decision).

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Polling only, no webhooks (they need a public endpoint, a secret, and a daemon). One loop in a single long-running process visits each available project. There is no daemon or IPC in the MVP: management commands operate on files and the DB directly. |
| D2 | `poll_interval_minutes` (integer, at least 1, default 1) and `poll_max_backoff_minutes` (integer, at least the interval, default 15), set in user settings and overridable per project. |
| D3 | The poll only admits issues. Before spawning a run, the manager does a fresh per-issue read, so a stale poll result never starts work. A failed read means nothing is spawned. |
| D4 | The admission order within a project is oldest trigger first, using the trigger's applied time where the provider supplies it and issue creation time otherwise. Across projects the loop is round-robin, so one busy project cannot starve the others. Both caps apply at admission. An issue blocked by a cap is picked up on a later poll; nothing is queued in the DB. |
| D5 | Admission honors the `Dependencies:` line. If any listed same-project issue is open, the issue is not admitted this poll, and no marker or comment is written; a `blocked` event records the open dependencies. A bad reference (two or more lines, a bare number, a bullet form, an unresolved placeholder, a dependency that does not exist or is in another project, or a cycle) fails the issue at admission with a comment and the `failed` marker. A transient read failure is retried with backoff and is never treated as a failure. |
| D6 | A waiting issue is rechecked on its own schedule that doubles after each check that still finds a dependency open (base interval, then 2x, 4x, and so on, up to the maximum), resetting to the base interval when the issue changes. Dependency states for all issues due a check are read in one batched lookup of the distinct references. The schedule is DB state, so a restart does not reset it. |
| D7 | Project-level backoff (rate limit, unavailable account or repository) uses the same doubling and maximum and resets on the first success. |
| D8 | A missing path, a non-git directory, or an unreachable provider marks the project `unavailable` with a reason and records an event. Other projects keep running. Each poll rechecks and a recovered project becomes available automatically. Argonyx never auto-removes a project. |
| D9 | Human control through markers. Approving a punch-out is removing `needs-human`; rejecting is removing the trigger; removing the trigger on a running run cancels it. A human re-adding the trigger after a failure or rejection creates a new run. The actor and time of each action are recorded. |
| D10 | Workflow selection by ordered routes in project settings (first match wins, a default route catches the rest). A route naming a missing workflow fails the issue at admission with a comment and never falls back. Routing is fixed at admission and recorded on the run. |
| D11 | A crash is not resumed. A run closed `interrupted` is re-admitted automatically as a new run while the trigger marker is present, capped by `max_consecutive_interruptions` (default 3); beyond that the engine sets `needs-human` with a comment, and a human who removes `needs-human` (or re-applies the trigger) starts a new run with a fresh count. |
| D12 | One watcher process per installation, enforced by a lock file in the data directory. The DB has a single writer. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `argonyx watch` with the lock, startup sweep, tick loop, round-robin, graceful shutdown, and `--once` | `watch-loop` |
| R2 | Per-project poll schedule, backoff, unavailable and recovery handling | `project-poll` |
| R3 | Reconciliation of active runs: approve, reject, cancel, with actor and time | `reconcile` |
| R4 | Re-entry eligibility and the crash-loop cap | `eligibility` |
| R5 | `Dependencies:` admission: parse, batched state check, cycles, bad references, `blocked` events, waiting schedule | `dependencies` |
| R6 | Routing and workflow existence | `routing` |
| R7 | Admission notices (idempotent comment and marker for admission-time failures) | `notices` |
| R8 | Visibility: every wait, block, cap, and unavailable transition is logged with a clear message and recorded in the DB | `admission-wiring-and-commands` |
| R9 | End-to-end tests with the file provider | `e2e` |

## 4. Deferred work

none. Non-goals: webhooks, a TUI, fairness or priority scheduling beyond oldest-first and round-robin, an allowed-approvers list, a control channel to the running process.

## 5. Design

**Location.** `packages/argonyx/src/watcher/{watch.ts,lock.ts,poll.ts,schedule.ts,reconcile.ts,eligibility.ts,admission.ts,dependencies.ts,routing.ts,notices.ts}`, `src/cli/watch.ts`. New dependency: `proper-lockfile` (MIT) for the lock, justified in the PR.

**Process (`watch.ts`).** `argonyx watch [--once]`:

1. Acquire the lock (`<dataDir>/watch.lock`, `proper-lockfile` with stale detection, recording pid and start time); if held by a live process, exit with a message.
2. Open the store, load user settings, register the built-in providers, assemble each registered project's `ProjectRuntime` lazily on its first poll (a failure marks it unavailable).
3. `manager.sweep(projects)` (spec 13).
4. Loop: every 5 seconds a tick selects, round-robin from the project after the last served, the next project whose `poll_schedule.next_poll_at` is due and polls it, then continues until no project is due.
5. On `SIGINT` or `SIGTERM`, stop ticking, call `manager.shutdown(30000)`, release the lock, and exit 0. A second signal exits immediately.
6. `--once`: poll every project once ignoring the schedule, wait for the runs it started to settle, shut down cleanly, and exit (for tests and scripted use).

**Project poll (`poll.ts`).**

1. Rebuild the project's runtime pieces that can change: `git fetch origin <default>` (a failure is a warning), then `readProjectSettings` from the default branch (spec 08).
2. Preflight both providers. A failed preflight, a missing path, or a non-git directory records an `unavailable` project event (once per transition, with the reason), sets `poll_schedule` backoff by doubling up to the maximum, and ends the poll. A previously unavailable project that passes records `available` and resets backoff.
3. `listAdmittable()`. A `ProviderError` of kind `rate_limited` or `transient` doubles the project backoff (using `retryAfterMs` as a floor) and ends the poll; `unauthorized` or `unavailable` marks the project unavailable.
4. Reconcile active runs (below), then evaluate candidates (below).
5. On success set `next_poll_at = now + interval` and reset the backoff to the base interval.

Intervals: `interval = project settings value ?? user setting`; max backoff likewise; both validated by spec 08.

**Reconcile active runs (`reconcile.ts`).** For every run of this project in state `running` or `paused` (from the store, not from the poll list, because a human removing both markers drops the issue from `listAdmittable`), read the issue fresh (`getIssue`). Then:

| Run state | Issue condition | Action |
|---|---|---|
| `paused` | trigger present, `needs-human` absent | `manager.resume(approved)`; actor from `markerEvents(key, since: pausedAt)` (the latest `needs-human` removal), recorded on the run |
| `paused` | trigger absent | `manager.resume(rejected)`, reason `rejected`, actor likewise |
| `running` | trigger absent | `manager.cancel(runId, "trigger_removed")` |
| `running` or `paused` | issue closed or `null` | `manager.cancel(runId, "issue_closed")` |
| `paused` | trigger present, `needs-human` present | nothing |

A resume that returns `no_capacity` is left for the next poll. Each human action also records a `marker_changed` provider event with its actor (nullable).

**Eligibility (`eligibility.ts`).** For a candidate issue (open, trigger present, no active run): find `lastRunForIssue`. No last run: eligible. Last outcome `interrupted`: eligible if `consecutiveInterruptedRuns < max_consecutive_interruptions`; at the cap, post the admission notice `crash_loop` (a comment explaining it and setting `needs-human`) once and skip until a human removes `needs-human` and the count resets (a new trigger application after the last run also resets it). Last outcome `failed`, `cancelled`, or `success`: eligible only if the issue has neither `failed` nor `done` markers, or its `triggerAppliedAt` is later than the last run's finish time (a human re-added the trigger). The manager clears stale `failed`, `done`, and `needs-human` markers when it starts the new run.

**Candidate order and the fresh read (`admission.ts`).** For the eligible candidates that are due (below), call `getIssue` for each, sort ascending by `triggerAppliedAt ?? createdAt`, and process in that order. The fresh read is the body the run receives (its hash is recorded by the manager). A `null` or closed result skips the candidate and clears its waiting row.

**Dependencies (`dependencies.ts`).** For each fresh candidate:

1. `parseDependenciesLine(body)` (spec 11). A `not ok` result is a bad reference.
2. `legacyDependencyHint(body)`: if it returns a phrase, record one `dependency_hint` event per body hash.
3. No references means no dependencies. Otherwise `getIssueStates(distinct refs across all due candidates)` in one batched call. `missing` for any reference, a reference equal to the issue itself, or a reference that is not a plain same-project key is a bad reference (`missing_dependency`).
4. For references that are `open`, fetch each open dependency with `getIssue` and follow its own `Dependencies:` line transitively (at most 20 levels, no repeats); reaching the original issue is a bad reference (`dependency_cycle`). Dependencies whose own line is malformed are treated as plain open dependencies.
5. All references `closed`: admit. Any `open`: skip silently, record a `blocked` event (when the set of open dependencies changed since the last event), and update `waiting_issues` per D6.
6. A `ProviderError` of kind `transient` or `rate_limited` during these reads treats the issue as still waiting with backoff; it is not a failure.

**Waiting schedule (`schedule.ts`).** `waiting_issues(project, issue_ref, next_check_at, backoff_minutes, last_updated_at)`. An issue not yet in the table is checked immediately. On a check that finds an open dependency: `backoff = min(prev ? prev * 2 : base, max)`, `next_check_at = now + backoff`. An issue is "due" when `next_check_at <= now` or its fresh `updatedAt` differs from `last_updated_at` (which also resets the backoff to base). A row is cleared when the issue is admitted, closed, failed, or loses its trigger.

**Routing (`routing.ts`).** `chooseRoute(attributes, routing)`: walk `routes` in order; a route matches when every field in `match` matches (`labels`: all listed labels are in `attributes.labels`; `type`: equals `attributes.type`); the first match gives `{ workflow, rule: "routes[<i>]" }`; no match gives the `default` workflow (settings default `issue-to-pr`) with rule `default`. `workflowExists(project, name)` checks the three layers from the project's default branch (git ref source), the user library, and the built-ins. A missing workflow is the admission failure `missing_workflow`.

**Admission notices (`notices.ts`).** `admissionNotice(issueSource, issue, reason, detail)` is used for failures and holds before any run exists (bad dependency, missing workflow, crash loop). It computes `noticeKey = "<reason>:<bodyHash>"`, probes `findComment(key, "argonyx-admission: <noticeKey>")`, and posts a comment (ending with that line, so repeated polls do not repost) only when absent; it sets the `failed` marker for bad dependency and missing workflow, and `needs-human` for crash loop, both idempotent; and records an `admission_failed` provider event. After a notice the issue is skipped until its body or markers change (its `updatedAt` moves).

**Capacity visibility.** A cap is a limit the user must be able to see. When `manager.start` or a resume returns `no_capacity`, the watcher builds a limit notice (spec 09) for `concurrency_global` or `concurrency_per_project` naming the cap, its value and source setting, how many runs are running, and which issues are waiting. On each transition into the capacity-limited state for a project it records one `limit_events` row and logs one WARN line with the full notice; when capacity frees and the waiting issues start, it logs one INFO line. It is not repeated on every poll, and no comment is posted to the tracker for a cap wait (owner decision: a cap wait is a temporary delay, not a condition that stopped progress). The WARN line names each issue waiting for capacity together with the cap, its value, its source, and the setting to change.

**Capacity and starting.** For each admissible candidate: `manager.start(project, { issue, workflowName, routeRule, previousRunId })`. A `no_capacity` result stops the project's admission for this poll (leave the rest for the next poll); `active_run_exists` is ignored; other failures are logged and recorded. The project-level admission is oldest-first, and the tick's round-robin keeps projects fair.

**Visibility instead of commands.** The MVP has no `status` or `poll --now` command (owner decision). Everything an operator needs to see is logged by the watcher and recorded in the DB. Logged: an INFO line when an issue becomes blocked or its set of open dependencies changes (naming the open dependencies and the next check time); a WARN line for an admission failure with its reason; a WARN line on a project's transition to unavailable with the reason, and an INFO line on recovery; the WARN and INFO lines for cap waits above. Recorded: the `blocked`, `admission_failed`, project, and `limit_events` rows (spec 03), so a later status command or the TUI can read them without a schema change. A waiting issue's maximum extra wait is `poll_max_backoff_minutes` (default 15), and it also resets whenever the issue changes.

## 6. Relevant Files

`packages/argonyx/src/watcher/*`, `src/cli/watch.ts`, `packages/argonyx/test/watcher/**` (file provider fixture, scripted agents, fake clock), `docs/watcher.md`.

## 7. Step-by-step breakdown

1. Implement the lock and the tick loop with a fake clock.
2. Implement the poll schedule, project backoff, and unavailable handling.
3. Implement admission notices.
4. Implement eligibility and the crash-loop cap.
5. Implement the dependency check, the waiting schedule, and batched states.
6. Implement routing.
7. Implement reconcile.
8. Wire admission to the manager; implement `watch --once`.
9. Add the visibility logging for blocks, waits, caps, admission failures, and unavailable transitions.
10. Write end-to-end tests and docs.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: lock-and-loop
    agent: builder
    description: Implement the watcher lock, startup sweep, the 5-second tick loop with round-robin project selection, graceful shutdown, and watch --once, using an injectable clock.
    dependencies: []
    acceptance_criteria:
      - A second watcher exits with a message while the first holds the lock, and a stale lock from a dead process is taken over
      - Projects are served round-robin and a project that is not due is skipped
      - SIGINT triggers manager shutdown and releases the lock; a second signal exits immediately
      - watch --once polls every project once, waits for started runs, and exits
    scope:
      - packages/argonyx/src/watcher/watch.ts
      - packages/argonyx/src/watcher/lock.ts
      - packages/argonyx/test/watcher
  - id: project-poll
    agent: builder
    description: Implement the per-project poll with fetch, settings read, preflight, unavailable and available events, schedule and backoff, and ProviderError handling.
    dependencies: [lock-and-loop]
    acceptance_criteria:
      - A failing preflight records one unavailable event per transition and doubles the backoff up to the maximum
      - A recovered project records available and resets backoff to the base interval
      - rate_limited uses retryAfterMs as a floor; unauthorized marks the project unavailable
      - Other projects continue to be polled while one is unavailable
    scope:
      - packages/argonyx/src/watcher/poll.ts
      - packages/argonyx/src/watcher/schedule.ts
      - packages/argonyx/test/watcher
  - id: notices
    agent: builder
    description: Implement admissionNotice with the idempotent comment key, markers, and admission_failed events.
    dependencies: [lock-and-loop]
    acceptance_criteria:
      - Repeated polls of the same failing issue post one comment and set the marker once
      - The comment ends with the argonyx-admission line and contains no secrets
    scope:
      - packages/argonyx/src/watcher/notices.ts
      - packages/argonyx/test/watcher
  - id: eligibility
    agent: builder
    description: Implement re-entry eligibility including the interrupted re-admission rule and the crash-loop cap.
    dependencies: [notices]
    acceptance_criteria:
      - An issue whose last run failed with the failed marker and an older trigger is not admitted; re-adding the trigger makes it eligible
      - An interrupted last run is re-admitted automatically until max_consecutive_interruptions, then needs-human is set once with a comment
      - A new trigger application resets the interruption count
    scope:
      - packages/argonyx/src/watcher/eligibility.ts
      - packages/argonyx/test/watcher
  - id: dependencies
    agent: builder
    description: Implement dependency admission with the batched state lookup, cycle detection, bad references, blocked events, and the doubling waiting schedule.
    dependencies: [notices, project-poll]
    acceptance_criteria:
      - An issue with an open dependency is skipped with no comment or marker and a blocked event records the open references once per change
      - Waiting issues are rechecked at 1, 2, 4, 8 minutes up to the maximum and reset when the issue changes
      - Dependency states for all due issues are fetched in one getIssueStates call
      - Two lines, a bare number, a missing dependency, a self reference, and a cycle each fail the issue at admission with a notice
      - A transient provider error leaves the issue waiting with backoff and does not fail it
      - A legacy phrase without a Dependencies line records one dependency_hint event per body hash and blocks nothing
    scope:
      - packages/argonyx/src/watcher/dependencies.ts
      - packages/argonyx/test/watcher
  - id: routing
    agent: builder
    description: Implement chooseRoute and workflowExists across the three layers.
    dependencies: [notices]
    acceptance_criteria:
      - The first matching route wins, and default applies when none match, defaulting to issue-to-pr
      - A route naming a missing workflow fails the issue with a notice and does not fall back
      - The matched rule is passed to the manager and recorded on the run
    scope:
      - packages/argonyx/src/watcher/routing.ts
      - packages/argonyx/test/watcher
  - id: reconcile
    agent: builder
    description: Implement reconciliation of running and paused runs against fresh issue reads with actor lookup through markerEvents.
    dependencies: [project-poll]
    acceptance_criteria:
      - Each row of the reconcile table has a test, including a human removing both markers
      - The actor and time of an approval or rejection are recorded on the run
      - A resume that finds no capacity changes nothing and is retried on the next poll
    scope:
      - packages/argonyx/src/watcher/reconcile.ts
      - packages/argonyx/test/watcher
  - id: admission-wiring-and-commands
    agent: builder
    description: Wire admission to RunManager.start with oldest-first ordering and capacity handling, and add the visibility logging.
    dependencies: [eligibility, dependencies, routing, reconcile]
    acceptance_criteria:
      - Candidates are admitted oldest trigger first using triggerAppliedAt then createdAt, after a fresh getIssue each
      - no_capacity stops admission for the project for that poll without error; active_run_exists is ignored
      - Each transition into and out of the capacity-limited state records one limit event and logs one WARN or INFO line naming the cap, value, source, and setting to change, 
      - A newly blocked issue logs one INFO line naming its open dependencies and next check time, and the line repeats only when the set of open dependencies changes
      - An admission failure logs a WARN line with the reason, and a project's transition to unavailable logs a WARN line with the reason and recovery logs an INFO line
    scope:
      - packages/argonyx/src/watcher/admission.ts
      - packages/argonyx/src/cli
      - packages/argonyx/test/watcher
  - id: e2e-and-docs
    agent: documenter
    description: Write end-to-end tests using the file provider and scripted agents covering admission, dependency waiting and release, approve, reject, cancel, re-trigger, and crash-loop capping, and write docs/watcher.md.
    dependencies: [admission-wiring-and-commands]
    acceptance_criteria:
      - Each scenario in the scope coverage table has an end-to-end test using a fake clock
      - docs/watcher.md documents polling settings, backoff, the marker controls, and how to see why an issue is waiting
    scope:
      - packages/argonyx/test
      - docs/watcher.md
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
node packages/argonyx/bin/argonyx.js watch --help
```

## 10. Stage criteria

Advances S4.3 (the human approve, reject, and cancel mechanism is explicit, recorded with actor and time, and keeps `fail` separate from a punch-out) and S4.4 (admitted runs, outcomes, and re-entries are recorded as the data the end-to-end rate needs). It does not test bypass attempts, and it does not compute or trend the rate.

## 11. Risks and notes

- Known weak points for the later bypass tests: a marker removal by someone with write access, and a remove-and-re-add between two polls. Neither is solved here; the actor and timestamps are recorded so a later test has evidence.
- A dependency that closes during maximum backoff can wait up to `poll_max_backoff_minutes` (default 15) This is the accepted latency tradeoff.
- `proper-lockfile` is a new dependency; if it cannot meet the stale-lock tests on Windows, report it and propose a replacement in the PR.
