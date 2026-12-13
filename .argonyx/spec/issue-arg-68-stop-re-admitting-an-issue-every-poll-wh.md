# Stop re-admitting an issue every poll when the failed marker is unset

## Goal
When a run fails and the `failed` marker cannot be confirmed, the watcher must not start a new run on every poll, and one provider outage must produce one failure comment. This reuses the crash-loop hold pattern in `packages/argonyx/src/watcher/eligibility.ts` and keeps the AGENTS.md rules that runs are disposable and every external write goes through an intent row.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | After a run fails and its `failed` marker is not confirmed, the next poll does not start a new run until the back-off has passed. | settings, store-count, eligibility-hold |
| AC2 | After the cap on consecutive unconfirmed failures, the issue is held with one notice and is not re-admitted. | settings, store-count, eligibility-hold |
| AC3 | Several runs failed by the same provider outage produce one failure comment, not one per run. | single-comment |
| AC4 | A human removing the hold, or re-applying the trigger, starts a run with a fresh count. | eligibility-hold |
| SC1 | Eligibility check: hold an issue whose last run failed but whose `failed` marker was never confirmed (count consecutive such runs, back off between starts). | settings, store-count, eligibility-hold |
| SC2 | Failure hold: after the hold is reached, one notice says why; released like the crash-loop hold. | eligibility-hold, docs |
| SC3 | `endFailed`: a run failed only by a provider outage does not post a new failure comment for each run. | single-comment |
| CN1 | The hold state survives a watcher restart (derived from the store). | store-count, eligibility-hold |
| CN2 | Unit tests use `FakeGit` and a fake issue source, and run no real `gh`. | store-count, eligibility-hold, single-comment, validate |

## Deferred work
none

## Design
- **Unconfirmed failure**: a run in state `failed` whose intent keyed `markerKey("set","failed")` (`src/runs/projection.ts`) is absent or not `done`.
- **Count**: new store method `consecutiveUnconfirmedFailedRuns(projectId, issueRef)` in `src/db/repositories/runs.ts`, added to the `Store` pick list in `src/db/store.ts`. It follows `previous_run_id` back from the last run, like `consecutiveInterruptedRuns`, and stops at the first run that is not failed-and-unconfirmed. It reads the DB, so it survives a restart (CN1).
- **Settings** (additive, code defaults, `src/config/user-settings.ts`): `max_consecutive_unconfirmed_failures` (int, min 0, default 3) and `unconfirmed_failure_backoff_minutes` (int, min 1, default 5).
- **Back-off**: with n consecutive unconfirmed failures and 1 <= n < cap, the issue is eligible only when `now` >= `runStateAt(last)` + backoff x 2^(n-1) minutes (5, then 10 by default). `EligibilityInput` gains `now: Date` (from `nowDate` in `admission.ts`) and the two settings. Time is injected.
- **Hold**: at n >= cap, if the issue carries `needs-human`, return not eligible. Otherwise post one `failure_loop` admission notice (new `NoticeReason` in `src/watcher/notices.ts` with title and next step, mapped to the `needs-human` marker, keyed by the last run id). Release mirrors the crash loop: a confirmed `marker:needs-human:failure_loop:<lastRunId>:` intent with `needs-human` gone means a human cleared it, so the count restarts. A trigger applied after the last run finished (`triggerIsNewer`) also starts a run with a fresh count. In both cases no `previousRunId` is passed, which cuts the chain.
- **Single comment per outage**: in `failedPath`/`endFailed` (`src/runs/manager.ts`), when the reason is `provider_unavailable` and the previous run in the chain also failed as `provider_unavailable` with an unconfirmed `failed` marker and a failure comment already attempted, the new run skips its failure comment. It still records its own state.
- Out of scope: which failures set which marker, and retrying individual `gh` calls.

## Tasks
1. **settings** (builder): add `max_consecutive_unconfirmed_failures` (int, min 0, default 3) and `unconfirmed_failure_backoff_minutes` (int, min 1, default 5) with defaults and shape entries, following `max_consecutive_interruptions`. Tests first.
   - Acceptance: defaults load as 3 and 5 when absent; -1 for the cap and 0 for the back-off are rejected like other int settings; an unknown key still loads with a warning.
   - Scope: `packages/argonyx/src/config/user-settings.ts`, `packages/argonyx/test/config/**`.
2. **store-count** (builder): add `consecutiveUnconfirmedFailedRuns` to the runs repository and `Store`, plus any lookup the manager needs for the previous run's reason and comment intent. Tests first.
   - Acceptance: a chain of 3 failed runs with no done failed-marker intent returns 3; counting stops at a run whose failed-marker intent is done or whose state is not failed; a new store over the same database returns the same count.
   - Scope: `packages/argonyx/src/db/**`, `packages/argonyx/test/db/**`.
3. **eligibility-hold** (builder, after settings, store-count): implement back-off, hold, the `failure_loop` notice, release, and admission wiring. Tests first, using FakeGit and a fake issue source.
   - Acceptance: with defaults a poll 4 min 59 s after the first failure is not eligible and one at 5 min is; after 3 unconfirmed failures exactly 1 notice is posted across 3 polls and the issue is never eligible; removing `needs-human` after a confirmed hold, or a newer trigger, makes the issue eligible with a count of 0; a new store and watcher over the same database still hold without a second notice; no real gh or git runs.
   - Scope: `packages/argonyx/src/watcher/**`, `packages/argonyx/test/watcher/**`.
4. **single-comment** (builder, after store-count): change `failedPath`/`endFailed` so provider-outage repeats post one failure comment. Test first with a fake issue source.
   - Acceptance: 3 consecutive `provider_unavailable` runs on one issue produce exactly 1 failure comment; a first outage failure still posts; a failure with another reason after an outage still posts.
   - Scope: `packages/argonyx/src/runs/**`, `packages/argonyx/test/runs/**`.
5. **docs** (documenter, after settings, eligibility-hold, single-comment): document the settings, defaults, back-off schedule, failure-loop hold and release rule wherever `max_consecutive_interruptions` is documented.
   - Acceptance: each new setting name and default appears in the same docs that list `max_consecutive_interruptions`; the release rule (remove `needs-human` or re-apply the trigger) is stated.
   - Scope: `docs/**`, `README.md`, `packages/argonyx/README.md`.
6. **validate** (validator, after docs): read-only check of the whole change against every requirement and AGENTS.md rules.
   - Acceptance: AC1-AC4, SC1-SC3, CN1, CN2 each map to a named test or file; no unit test spawns git or gh and none is skipped; findings are reported with none unresolved.
   - Scope: `packages/argonyx/**`, `docs/**`.
