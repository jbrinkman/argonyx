# Explain gh failures and retry PR creation before failing a run

## Goal

A failed `gh` call says what kind of failure it was (kind, exit code, HTTP status when stderr has one) without exposing stderr. `open_pull_request` retries a `transient` or `rate_limited` failure with exponential backoff before the run fails. A delivery failure after the push says the branch is pushed and names it. This advances the audit-trail and recoverability goals of the maturity stages without weakening the secret-redaction rule.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A failed `gh` call produces an error whose message includes the exit code and, when stderr contains one, the HTTP status, and contains no other stderr text | errors-diagnostic |
| AC2 | `open_pull_request` retries a `transient` failure up to `max_delivery_attempts` total tries with backoff; a success on a retry opens exactly one pull request | pr-retry |
| AC3 | When every try fails (default 3 tries), the run fails with the diagnostic message and the failure comment says the branch is pushed and names it | pr-retry |
| AC4 | A `rate_limited` failure waits the larger of the backoff and its `retryAfterMs` before the next try | pr-retry |
| AC5 | `max_delivery_attempts` defaults to 3; waits before the second and third tries are 2s and 4s for `transient`; no wait longer than 60s | limit-setting, pr-retry |
| SC1 | `ghError` / `classifyGhFailure`: message and run record state the failure kind using only a fixed secret-free vocabulary, never raw stderr | errors-diagnostic |
| SC2 | `openPullRequestAction` retries `transient` / `rate_limited` a bounded number of times with backoff, honouring `retryAfterMs` | pr-retry |
| SC3 | The failure comment for a delivery failure after the push says the branch is pushed and names it | pr-retry |
| SC4 | New `max_delivery_attempts` limit in the existing limits settings, total tries including the first, default 3 | limit-setting |
| CN1 | A secret in stderr never reaches a message, log, comment or the store | errors-diagnostic, pr-retry |
| CN2 | Tests use an injected `gh` runner and fake timers; no real `gh` or network | errors-diagnostic, pr-retry, final-validate |
| CN3 | Backoff base (2s) and cap (60s) are constants, not settings | pr-retry |

## Deferred work

none

## Design

- **errors.ts** (`packages/argonyx/src/providers/github/errors.ts`). `ghError` keeps the classification-based message and appends a diagnostic built only from a fixed vocabulary: the numeric exit code, and the HTTP status only when stderr matches `HTTP` followed by 3 digits (only the digits are taken). Example: `openPullRequest: gh call failed (exit 1, HTTP 502)`. No stderr text and no `cause`. `describeKind` is unchanged so preflight reasons stay the same. `classifyGhFailure` stays pure.
- **Setting.** `max_delivery_attempts` is a user setting beside `max_consecutive_interruptions` (`user-settings.ts`: type, default 3, schema int min 1). `limits.ts` adds it to `LimitKey` and resolves it with `fromUser`. `LIMIT_KEYS` in `src/engine/notices.ts` is a `Record<LimitKey, ...>` and needs an entry. The test harness defaults (`test/support/engine/harness.ts`) and `test/config/limits.test.ts` list gain the key.
- **Retry.** In `src/actions/pull-request.ts`, the `perform` of the existing `withIntent(..., "pr", ...)` loops around `env.codeHost.openPullRequest`. Total tries = `deps.limits.max_delivery_attempts.value`. Module constants `DELIVERY_BACKOFF_BASE_MS = 2000` and `DELIVERY_BACKOFF_CAP_MS = 60000`. Backoff before try n+1 is `min(cap, base * 2^(n-1))`, giving 2s then 4s. For `rate_limited` with `retryAfterMs`, the wait is `max(backoff, retryAfterMs)`; the cap applies to the backoff term only. Only `ProviderError` kinds `transient` and `rate_limited` are retried; others propagate at once. The wait uses `setTimeout` so fake timers control it. The `pr` intent probes for an existing PR first, so a retry cannot open a duplicate.
- **Failure message.** When tries are exhausted, the action throws a `ProviderError` of the same kind whose message is the diagnostic message followed by a sentence that the branch is pushed and its name. The run manager's engine-error path (`src/runs/manager.ts`, `crashed` and `failedPath`) already posts `Error: <message>` in the failure comment, so no manager change is needed. Both the message and the comment pass through `redact`.
- **Out of scope** (per requester): push retry, git error classification, other providers, raw stderr, auth.

## Tasks

### errors-diagnostic
Description: In `errors.ts`, add the exit-code and optional HTTP-status diagnostic to `ghError` messages. Write tests first in the existing github provider test files using an injected `gh` runner.
Acceptance criteria:
- A failure with exit code 1 and stderr containing `HTTP 502` gives a message containing `exit 1` and `HTTP 502`.
- A failure with no HTTP status in stderr gives a message with the exit code and no HTTP text.
- A stderr containing a token-like placeholder string never appears in the message, and the error has no `cause`.
- `describeKind` output is unchanged.
Scope: `packages/argonyx/src/providers/github/errors.ts`, `packages/argonyx/test/providers/github/**`

### limit-setting
Description: Add `max_delivery_attempts` (default 3, int min 1) to the user settings, limits and notice descriptions, and to test harness defaults. Tests first for the default and for override.
Acceptance criteria:
- Resolved limits with no user override give `max_delivery_attempts` = 3.
- A user value of 5 resolves to 5, and a value of 0 is rejected by the schema.
- `pnpm check` type-checks, so every `Record<LimitKey, ...>` includes the new key.
Scope: `packages/argonyx/src/config/limits.ts`, `packages/argonyx/src/config/user-settings.ts`, `packages/argonyx/src/engine/notices.ts`, `packages/argonyx/test/config/**`, `packages/argonyx/test/engine/notices.test.ts`, `packages/argonyx/test/support/engine/harness.ts`
Dependencies: none

### pr-retry
Description: Implement the retry loop, constants, and branch-pushed failure message in `pull-request.ts`. Write the tests first with a fake code host and fake timers: retry-then-success, retries-exhausted with the default 3 tries, rate-limit wait, backoff schedule, non-retryable kind fails at once.
Acceptance criteria:
- A transient failure followed by success calls `openPullRequest` twice and opens exactly one PR, with a 2000 ms wait before the second try.
- With 3 transient failures, waits are 2000 ms then 4000 ms, there are 3 calls in total, and the thrown message contains the diagnostic and says the branch is pushed and names it.
- A `rate_limited` failure with `retryAfterMs` 10000 waits 10000 ms; one with `retryAfterMs` 500 waits 2000 ms.
- With `max_delivery_attempts` set to 8, no wait exceeds 60000 ms.
- An `unauthorized` failure is not retried (1 call).
- No setting exists for the base or cap.
Scope: `packages/argonyx/src/actions/pull-request.ts`, `packages/argonyx/test/actions/**`
Dependencies: errors-diagnostic, limit-setting

### final-validate
Description: Read-only validation of the whole change against every requirement and AGENTS.md rules (no raw stderr, no hard-coded path separators, no skipped tests, tests hermetic).
Acceptance criteria:
- Each of AC1 to AC5 and CN1 to CN3 maps to at least one named test.
- No change touches push, other providers, or auth.
- Tests use fake timers and an injected runner, with no real `gh`.
Scope: `packages/argonyx/**`
Dependencies: pr-retry
