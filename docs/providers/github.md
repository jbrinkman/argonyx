# GitHub provider

The `github` provider is an `IssueSource` and a `CodeHost` that talk to GitHub through the `gh` CLI and nothing else. It passes the shared contract suites from `packages/argonyx/test/support/providers` unchanged, the same suites the [file and local providers](file.md) pass. Register it with `registerBuiltinProviders()` from `src/providers/builtin.ts`.

## Credentials

Argonyx stores no GitHub credentials, does not read `GH_TOKEN`, and does not switch accounts. All access and authentication belong to `gh`: log in with `gh auth login` and `gh` uses that account. The provider passes the inherited environment through unchanged, so `gh` still honors a token variable if you set one, but Argonyx never reads, inspects, or logs it. One account is assumed. There is no Octokit and no HTTP client.

Bodies go to `gh` on standard input and never on a command line. Logs carry the `gh` subcommand and the exit code only. Error messages are built from the failure kind and the operation name, never from `gh`'s own error text.

## Configuration

```
{ owner: string, repo: string, labels?: { <marker>: string } }
```

`owner` and `repo` come from the project record and may contain letters, digits, `.`, `_`, and `-`, but must not start with `-` and must not be `.` or `..`. `labels` comes from the project's settings file in the config folder and renames marker labels. A label name must not start with `-` or contain `,`, and two markers may not share one name, compared without regard to case and counting the default labels of markers you did not rename. A clash is reported as a configuration error, not thrown.

## Markers and labels

Markers are labels. They are a projection of run state held in SQLite, not the source of truth.

| Marker | Default label |
|---|---|
| `trigger` | `argonyx` |
| `running` | `argonyx:running` |
| `needs-human` | `argonyx:needs-human` |
| `failed` | `argonyx:failed` |
| `done` | `argonyx:done` |

To rename one, set it under `labels` in the provider block, for example `labels: { trigger: "ai-ready" }`. Unlisted markers keep their defaults. Marker labels are left out of an issue's `attributes.labels`.

The first marker write of a provider instance creates every marker label with `gh label create --force`, with a description saying Argonyx manages it. `--force` also resets the color and description of an existing label of that name. A write that reports a missing label ensures the labels again and retries once. Clearing a marker whose label is absent succeeds.

## Preflight

`preflight` runs `gh repo view <owner>/<repo>`. It is ok when the account has `WRITE`, `MAINTAIN`, or `ADMIN` permission. Otherwise it returns `ok: false` with a reason such as "the active gh account cannot write to owner/repo". A missing `gh`, a failed login, or an unreachable repository also returns a reason and never throws.

The account needs to read and write issues and labels, and to open pull requests. The branch must already be pushed (`requiresPush` is true).

## Polling cost

`listAdmittable` makes one `gh api graphql` call per poll, returning trigger-labelled and `needs-human` issues together. It follows pagination only for a set larger than 100 issues. `getIssueStates` batches 50 keys per call. `getIssue` follows comment pages up to 1000 comments, then logs a warning and truncates.

## Failure kinds

| `gh` signal | `ProviderError` kind |
|---|---|
| rate limit, HTTP 429, or 403 with a rate-limit header (a `Retry-After` becomes `retryAfterMs`) | `rate_limited` |
| HTTP 401, HTTP 403 that is not a rate limit, `gh auth login`, bad credentials, requires authentication | `unauthorized` |
| unknown repository, or HTTP 404 on a repository-level call | `unavailable` |
| unknown issue or pull request, or HTTP 404 on an issue path | `not_found` |
| HTTP 5xx, timeout, connection, EOF, network | `transient` |
| anything else that exits non-zero | `transient` |
| `gh` is not installed | `unavailable` |

A key that is not an issue number is treated as an issue that does not exist: `getIssue` returns `null`, `getIssueStates` says `missing`, and writes throw `not_found`, without calling `gh`.

## Testing

Tests run `packages/argonyx/test/fixtures/fake-gh/fake-gh.mjs`, a stateful fake of exactly the commands and GraphQL operations this provider issues. `FAKE_GH_FAIL="<kind>:<count>"` injects a classified failure. The fake is test code and never ships. Nothing in the test suite talks to GitHub.
