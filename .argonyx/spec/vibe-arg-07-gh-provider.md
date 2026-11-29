# vibe-arg-07: `gh` provider

Status: draft for owner review
Issue: #8
Epic: mvp
Depends on: vibe-arg-05, vibe-arg-06
Read first: `.argonyx/spec/README.md`

## 1. Goal

Implement the GitHub provider (module kind `github`) as an `IssueSource` and a `CodeHost`, using the `gh` CLI only. It must pass the shared contract suites from spec 05 unchanged, the same suites the file provider already passes. Argonyx stores no GitHub credentials and does not read `GH_TOKEN`; all access and authentication belong to `gh`.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | `gh` CLI only. No Octokit, no HTTP client, no stored credentials, no account switching. A single account is assumed. |
| D2 | Markers map to labels: `trigger` to `argonyx`, `running` to `argonyx:running`, `needs-human` to `argonyx:needs-human`, `failed` to `argonyx:failed`, `done` to `argonyx:done`. Every name is configurable per project. Labels are a projection of run state held in SQLite, not the source of truth. |
| D3 | Polling cost: `listAdmittable` makes one `gh api graphql` call per poll in the normal case, returning trigger-labelled and `needs-human` issues together, and follows pagination only when a result set is larger than one page. |
| D4 | The issue body is read fresh through `getIssue` before each spawn; a failed read throws `ProviderError` and nothing is spawned. |
| D5 | All tracker writes are idempotent calls the engine records as intents. The provider itself never decides to write. |
| D6 | Every `gh` call goes through the injected `ExecFn` with an argument array and no shell. Bodies are passed on standard input, never as command-line arguments. No call logs a body or a token. |
| D7 | Preflight uses `gh` against the repository and fails with a clear, secret-free reason when the active account cannot reach it. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Module `github` provides `createIssueSource` and `createCodeHost`, config `{ owner, repo, labels? }` | `module` |
| R2 | Every `IssueSource` and `CodeHost` operation implemented with `gh` as specified | `issue-source`, `code-host` |
| R3 | Failure classification into `ProviderError` kinds from exit codes and messages | `errors` |
| R4 | Configurable marker-to-label mapping with lazy label creation | `issue-source` |
| R5 | A stateful fake `gh` lets the contract suites run offline in CI; an environment-gated run exercises a real scratch repository | `fake-gh`, `contract-wiring` |
| R6 | No credential is read, stored, logged, or passed on a command line | `exec`, `issue-source` |

## 4. Deferred work

none. Non-goals: Octokit, webhooks, GitHub Enterprise host selection beyond what `gh` already does, per-project `gh` account pinning, Projects v2 operations.

## 5. Design

**Location.** `packages/argonyx/src/providers/github/{module.ts,exec.ts,errors.ts,queries.ts,source.ts,host.ts,labels.ts}`; fake in `packages/argonyx/test/fixtures/fake-gh/fake-gh.mjs`; docs in `docs/providers/github.md`.

**Config.** `{ owner: string; repo: string; labels?: Partial<Record<Marker, string>> }`. `owner` and `repo` come from the project record; `labels` comes from the project's settings read from the default branch (spec 08 merges them). Defaults are the labels in D2.

**`gh` runner (`exec.ts`).** `runGh(ctx, args, { stdin?, timeoutMs })` calls `ctx.exec("gh", args, { input: stdin, timeout: timeoutMs (default 60000), maxBuffer: 16 MiB, env: process.env plus GH_PROMPT_DISABLED=1, NO_COLOR=1 })` and returns `{ stdout, stderr, code }`. The wrapper passes the inherited environment through unchanged and never reads, inspects, or logs token variables; `gh` uses them if present. The logger gets the subcommand (for example `api graphql`) and the exit code only. A missing `gh` binary (`ENOENT`) becomes `ProviderError("unavailable")` with the reason "gh is not installed or not on PATH".

**Error classification (`errors.ts`).** `classifyGhFailure({ code, stderr })` returns a `ProviderError` kind from the exit code and message text:

| Signal | Kind |
|---|---|
| stderr contains `rate limit` (primary or secondary) or HTTP 429, or HTTP 403 with a rate-limit header; a `Retry-After` value, if shown, becomes `retryAfterMs` | `rate_limited` |
| HTTP 401, `authentication`, `gh auth login`, `bad credentials`, or `requires authentication` | `unauthorized` |
| `Could not resolve to a Repository`, or HTTP 404 on a repository-level call (`repo view`, `label create`, `pr list`) | `unavailable` |
| HTTP 404 on an issue or comment REST path (`repos/<o>/<r>/issues/<n>/...`) | `not_found` |
| `Could not resolve to an Issue` or `Could not resolve to a PullRequest` | `not_found` |
| HTTP 5xx, `timeout`, `timed out`, `connection`, `EOF`, `no such host`, `network` | `transient` |
| anything else with a non-zero exit | `transient` (conservative: retried with backoff, then surfaced) |

Messages are built from the classification and the operation name, never from stderr verbatim, so they cannot leak a token echoed in an error.

**Queries (`queries.ts`).** Each GraphQL document starts with a named operation (`query ListAdmittable(...)`, `query GetIssue(...)`, `query IssueStates(...)`, `query MarkerTimeline(...)`) so the fake can dispatch on the operation name. Variables are passed with `-f` and `-F`; the document is passed with `-f query=<document>`.

- **`ListAdmittable`.** One document with two aliased connections, `triggered` and `needsHuman`, each `repository(owner:$owner, name:$repo).issues(states: OPEN, labels: [<label>], first: 100, orderBy: {field: UPDATED_AT, direction: ASC})`, selecting `number`, `title`, `updatedAt`, `labels(first: 50) { nodes { name } }`, and `pageInfo { hasNextPage endCursor }`. If either `hasNextPage` is true, repeat that alias alone with `after: <endCursor>` until done. Merge by number. Markers come from the issue's labels via the inverse label map. `attributes.labels` are all label names that are not marker labels.
- **`GetIssue`.** `repository(...).issue(number: $n)` selecting `number title body state createdAt updatedAt labels(first: 50)`, `comments(first: 100) { nodes { databaseId body createdAt author { login } } pageInfo }`, and `timelineItems(itemTypes: [LABELED_EVENT], last: 50) { nodes { ... on LabeledEvent { createdAt label { name } } } }` for `triggerAppliedAt` (the latest labeled event whose label is the trigger label). Follow comment pagination until complete, capped at 1000 comments with a warning. A `NOT_FOUND` error for the issue returns `null`.
- **`IssueStates`.** One document with an alias per key, `i<key>: issue(number: <key>) { state }`, in batches of 50 keys. An alias that is `null` with a `NOT_FOUND` error is `missing`. `state` maps `OPEN` to `open` and `CLOSED` to `closed`.
- **`MarkerTimeline`.** `timelineItems(itemTypes: [LABELED_EVENT, UNLABELED_EVENT], first: 100)` selecting `createdAt`, `actor { login }`, and `label { name }`, paginated, filtered to marker labels and `createdAt > since`, oldest first. `actor` is the login when present.

**`IssueSource` operations (`source.ts`).**

| Operation | Implementation |
|---|---|
| `preflight` | `gh repo view <owner>/<repo> --json name,defaultBranchRef,viewerPermission`. ok when the permission is `WRITE`, `MAINTAIN`, or `ADMIN`; otherwise `ok: false` with a reason such as "the active gh account cannot write to owner/repo". Classified failures become the reason, never throws. |
| `listAdmittable` | The `ListAdmittable` query. |
| `getIssue` | The `GetIssue` query. |
| `getIssueStates` | The `IssueStates` query. |
| `setMarker` | Ensure labels (below) once per provider instance, then `gh issue edit <n> --repo <o>/<r> --add-label <label>`. |
| `clearMarker` | `gh issue edit <n> --repo <o>/<r> --remove-label <label>`; a missing label on the issue is not an error. |
| `postComment` | `gh api repos/<o>/<r>/issues/<n>/comments -X POST -F body=@-` with the body on stdin; returns `{ id, body, createdAt, author }` from the response. |
| `findComment` | `gh api --paginate repos/<o>/<r>/issues/<n>/comments` and the first whose body contains the text. |
| `createIssue` | `gh api repos/<o>/<r>/issues -X POST -F title=<title> -F body=@- -f labels[]=<label>...` with the body on stdin; no marker labels; returns `{ key: String(number) }`. |
| `updateBody` | `gh issue edit <n> --repo <o>/<r> --body-file -` with the new body on stdin; a body identical to the current one is skipped after a `GetIssue` read. |
| `markerEvents` | The `MarkerTimeline` query. |

Label ensure: on first use, `gh label create <name> --repo <o>/<r> --color <hex> --description <text> --force` for each configured marker label (colors and descriptions in `labels.ts`, descriptions say the label is managed by Argonyx). A write that still fails with a missing-label message retries once after ensuring.

**`CodeHost` operations (`host.ts`).** `requiresPush` is true. `defaultBranch`: `gh repo view <o>/<r> --json defaultBranchRef --jq .defaultBranchRef.name`. `findPullRequest(branch)`: `gh pr list --repo <o>/<r> --head <branch> --state all --json number,url,state,headRefName --limit 1`, mapping `OPEN`, `MERGED`, `CLOSED` to the contract states; `null` when empty. `openPullRequest`: if `findPullRequest` returns an open PR throw `invalid`; else `gh pr create --repo <o>/<r> --head <branch> --base <base> --title <title> --body-file -` with the body on stdin, parse the printed URL, then return the result of `findPullRequest`. `closingReference(key)` returns `Closes #<key>`. `preflight` reuses the repository permission check.

**Fake `gh` (`test/fixtures/fake-gh/fake-gh.mjs`).** A Node script that implements, against a JSON state file named by `FAKE_GH_STATE`, exactly the commands and GraphQL operations this provider issues: `repo view`, `label create`, `issue edit`, `pr list`, `pr create`, `api` for the REST paths above, and `api graphql` dispatching on the operation name. It exposes failure injection by reading `FAKE_GH_FAIL` (a kind and a count) and exiting with a classified stderr message. Test `ExecFn` maps `gh` to `node fake-gh.mjs`. Human actions in the contract fixture edit the state file directly. The fake is test code; it never ships.

**Gated real run.** If `ARGONYX_TEST_GH_REPO` (`owner/repo` of a scratch repository the tester controls) is set, a second run of both contract suites uses the real `gh` with a unique label prefix per run and cleans up the issues it creates (it closes them and removes the labels). It skips with a clear message otherwise, and a plain `pnpm test` never starts it.

## 6. Relevant Files

`packages/argonyx/src/providers/github/*`, `test/fixtures/fake-gh/fake-gh.mjs`, `test/providers/github/*.test.ts`, `docs/providers/github.md`, and the registration line in `src/providers/builtin.ts`.

## 7. Step-by-step breakdown

1. Implement the runner and error classification with table-driven tests.
2. Implement the queries and response parsers with fixture JSON.
3. Implement `IssueSource` operations and label management.
4. Implement `CodeHost`.
5. Build the fake `gh` and the contract fixtures; run both suites against the fake.
6. Add the gated real run and the documentation.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: exec-and-errors
    agent: builder
    description: Implement runGh and classifyGhFailure with the classification table and secret-free messages.
    dependencies: []
    acceptance_criteria:
      - Each row of the classification table has a test; unknown failures classify as transient
      - A missing gh binary produces ProviderError unavailable
      - Logged output contains the subcommand and exit code only, never a body or token text
    scope:
      - packages/argonyx/src/providers/github/exec.ts
      - packages/argonyx/src/providers/github/errors.ts
      - packages/argonyx/test/providers/github
  - id: queries
    agent: builder
    description: Implement the four named GraphQL operations and their response parsers, including pagination follow-up and NOT_FOUND handling.
    dependencies: [exec-and-errors]
    acceptance_criteria:
      - ListAdmittable makes one call when both result sets fit one page and follows pagination only for a set that does not
      - GetIssue returns null for a NOT_FOUND error and follows comment pagination up to the cap
      - IssueStates batches 50 keys per call and maps a NOT_FOUND alias to missing
      - Marker labels are mapped back to markers and excluded from attributes.labels
    scope:
      - packages/argonyx/src/providers/github/queries.ts
      - packages/argonyx/test/providers/github
  - id: issue-source
    agent: builder
    description: Implement every IssueSource operation, label ensure, configurable label mapping, and the module wiring.
    dependencies: [queries]
    acceptance_criteria:
      - Bodies, updated bodies, and comments are passed on standard input and never appear in any argument array
      - setMarker ensures labels once per instance and retries once when a write reports a missing label
      - clearMarker of an absent label succeeds
      - preflight returns ok false with a secret-free reason instead of throwing for an unreachable repo
    scope:
      - packages/argonyx/src/providers/github
      - packages/argonyx/test/providers/github
  - id: code-host
    agent: builder
    description: Implement the CodeHost operations and closingReference.
    dependencies: [exec-and-errors]
    acceptance_criteria:
      - openPullRequest throws ProviderError invalid when an open PR already exists for the branch
      - findPullRequest maps OPEN, MERGED, and CLOSED correctly and returns null when none exists
      - closingReference returns Closes # followed by the key
    scope:
      - packages/argonyx/src/providers/github/host.ts
      - packages/argonyx/test/providers/github
  - id: fake-gh
    agent: builder
    description: Build the stateful fake gh script with failure injection for the commands and operations this provider uses.
    dependencies: [issue-source, code-host]
    acceptance_criteria:
      - The fake supports exactly the commands in the design and exits with a clear error for anything else
      - FAKE_GH_FAIL injects each classified failure kind for a given number of calls
    scope:
      - packages/argonyx/test/fixtures/fake-gh
  - id: contract-wiring
    agent: builder
    description: Wire the fixtures to run both contract suites against the fake, add the environment-gated real run, and register the module in builtin.ts.
    dependencies: [fake-gh]
    acceptance_criteria:
      - runIssueSourceContract and runCodeHostContract pass unchanged against the fake
      - Without ARGONYX_TEST_GH_REPO the real run is skipped with a clear message and no gh process starts
      - If a suite case cannot pass, work stops and the gap is reported as an amendment to spec 05
    scope:
      - packages/argonyx/test/providers/github
      - packages/argonyx/src/providers/builtin.ts
  - id: docs
    agent: documenter
    description: Write docs/providers/github.md covering config, the label mapping, preflight, failure kinds, permissions needed, and the credentials stance.
    dependencies: [contract-wiring]
    acceptance_criteria:
      - The document states that Argonyx stores no credentials, does not read GH_TOKEN, and does not switch accounts
      - The label table and how to rename labels are documented
    scope:
      - docs/providers/github.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
```

Gated, run manually: `ARGONYX_TEST_GH_REPO=<owner>/<scratch-repo> pnpm --filter @argonyx/argonyx test`.

## 10. Stage criteria

Advances none (enabling work).

## 11. Risks and notes

- The fake `gh` encodes our understanding of `gh` output, so a mismatch with the real tool is possible; the gated real run is the check, and it must be run once before this spec's PR is merged.
- `gh` output formats change between versions. The provider uses `--json` and `gh api` only, never parsed human-readable output.
- GitHub GraphQL and REST rate limits apply to the authenticated account; `rate_limited` errors feed the watcher's backoff (spec 14).
