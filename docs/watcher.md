# The watcher

`argonyx watch` is the long-running process that watches every registered project and decides which issues become runs. It polls each project's issue source (no webhooks), reconciles human actions on active runs, applies the admission rules, and hands admitted issues to the run manager.

```
argonyx watch          # run until SIGINT or SIGTERM
argonyx watch --once   # poll every project once, wait for the runs it started, exit
```

The watch logic lives in core (`createCore(...).watch` in `packages/argonyx/src/core/create-core.ts`). The CLI (`argonyx watch`, in `src/cli/watch.ts`) only parses arguments, installs signal handlers, prints the notices core emits, and maps the outcome to an exit code. Core never prints. See `docs/core-boundary.md`.

Only one watcher runs per installation. It takes a lock file (`watch.lock`) in the data directory; a second watcher exits with a message naming the holder. A lock that its owner stopped refreshing (a crash) is taken over after about ten seconds. A second SIGINT or SIGTERM while shutting down exits immediately.

## Settings and definitions are read once

When the watcher starts it reads the user settings, every project's settings and every definition from the config folder, prints each settings file it loaded with its hash, and holds them in memory for the life of the process. Nothing is re-read on a poll or a tick, so no run sees a half-written file or two versions of a setting, and every run of one watcher uses the same settings, caps and definitions. A change takes effect when the watcher is restarted. A project whose settings are invalid at start is marked unavailable with the reason and stays so until restart. If built-in definitions have changed upstream, the watcher prints one line, `N definitions have updates; run argonyx update list`, and continues; it never changes a definition file (see `argonyx update`). `argonyx update` refuses to run while the watcher holds its lock.

## Polling settings

| Setting | Default | Meaning |
|---|---|---|
| `polling.poll_interval_minutes` | 1 | How often a project is polled (at least 1) |
| `polling.poll_max_backoff_minutes` | 15 | The longest wait after failures or while an issue waits on a dependency (at least the interval) |

Set them in the user `settings.yaml`; a project's `projects/<alias>/settings.yaml` in the config folder may override both.

A tick runs every 5 seconds. It polls each project whose next poll time has come, starting after the project served last, so one busy project cannot starve the others.

## Backoff

- A project that fails a check (missing path, not a git repository, a failed provider preflight, `unauthorized` or `unavailable` from the provider) is marked **unavailable** with a reason. The wait before the next poll doubles on each failure (1, 2, 4, 8 minutes, then the maximum) and resets on the first success. A recovered project becomes available again by itself. Argonyx never removes a project.
- `rate_limited` and `transient` errors double the wait too. A `retryAfterMs` from the provider is a floor.
- An issue waiting on a dependency is rechecked on its own schedule: 1, 2, 4, 8 minutes, up to the maximum, starting over when the issue changes. The schedule is stored in the database, so a restart does not reset it. A dependency that closes during the longest wait delays the issue by at most `poll_max_backoff_minutes`.

## Controlling runs with markers

| You do | Result |
|---|---|
| Remove `needs-human` from a paused run (trigger still on) | Approves the punch-out; the run resumes |
| Remove the trigger from a paused run | Rejects it |
| Remove the trigger from a running run | Cancels it |
| Close the issue | Cancels the run |
| Re-add the trigger after a failure or rejection | A new run starts |

The actor is recorded when the provider reports who removed the marker (the file provider has no actor for edits made by hand). Each action is recorded when the watcher observes it; the provider's own time for the removal is kept as `marker_at` in the `marker_changed` event's detail.

An issue is admitted oldest trigger first. It is admitted only when it has the trigger, has no active run, is eligible to re-enter (a failed or finished run with a `failed` or `done` marker needs the trigger re-applied), and has no open dependency.

A run closed `interrupted` is re-admitted automatically as a new run while the trigger is present, up to `max_consecutive_interruptions` (default 3). After that the watcher comments once and sets `needs-human`; removing `needs-human` starts a new run with a fresh count.

A run that failed while its `failed` marker was not confirmed (the marker write failed, for example during a provider outage) is not re-admitted on every poll. Let n be the number of consecutive such failed runs for the issue, counted from the store. While 1 <= n < `max_consecutive_unconfirmed_failures` (default 3), the next start waits `unconfirmed_failure_backoff_minutes` x 2^(n-1) after the last run finished: 5 minutes after the first failure, then 10 minutes after the second with the defaults. At n = `max_consecutive_unconfirmed_failures` the issue is held: the watcher posts one comment explaining why and sets `needs-human`, and it does not start another run. The hold survives a watcher restart because it is derived from the database.

The hold is released when a human removes `needs-human`, or when the trigger is re-applied after the last run finished. Either starts a run with a fresh count. A hold counts as released only if its `needs-human` write was confirmed, so a notice that posted while setting `needs-human` failed does not release anything.

## Seeing why an issue is waiting

Dependency waits and concurrency waits write nothing to the tracker. The watcher logs them and records them in the database:

- **Blocked on a dependency.** An INFO line names the open dependencies and the next check time, and repeats only when that set changes. A `blocked` event is recorded in `provider_events`.
- **Waiting for capacity.** One WARN line when a project enters the limited state, naming the cap, its value, its source, the setting to change and the waiting issues. A `limit_events` row is recorded. One INFO line when capacity frees.
- **Admission failure.** A bad `Dependencies:` line (two lines, a bare number, a missing issue, itself, a cycle), a route naming a missing workflow, or a crash loop gets a WARN line, one tracker comment ending in `argonyx-admission: <reason>:<key>`, the `failed` (or `needs-human`) marker, and an `admission_failed` event. Each of those two writes goes through an admission intent (`admission_intents`), so a crash never posts a notice twice. The issue is skipped until it changes.
- **Unavailable project.** A WARN line with the reason on the transition, an INFO line on recovery, and `unavailable` and `available` project events.

A prose phrase such as "depends on issue #3" without a `Dependencies:` line blocks nothing; one `dependency_hint` event is recorded per issue body.

## Workflow routing

`routing.routes` in project settings are checked in order and the first match wins (`labels`: all listed labels are present; `type`: equal). `routing.default` (default `issue-to-pr`) catches the rest. A route that names a workflow no layer has fails the issue; there is no fallback. The matched rule is recorded on the run.
