# Providers

Argonyx talks to issue trackers and code hosts only through two interfaces in `packages/argonyx/src/providers/`: `IssueSource` (where issues live) and `CodeHost` (where pull requests live). They are separate because the two can differ (Jira issues with a GitHub code host). Git operations (worktree, commit, push) stay plain `git` in the engine and are not provider concerns.

## Planned implementations

| Implementation | Spec | Role |
|---|---|---|
| Local file provider (`file` and `local`) | 06 | `IssueSource` and `CodeHost`, issue files outside every repo and worktree; see [providers/file.md](providers/file.md) |
| `gh` provider (`github`) | 07 | `IssueSource` and `CodeHost` through the `gh` CLI; see [providers/github.md](providers/github.md) |
| Remote tracker such as Jira | later | Stress test of the interfaces; out of scope for the MVP |

**The interfaces are provisional** until the second implementation (the file provider, spec 06) passes the shared contract tests. If it needs a change, amend spec 05 first, then update the implementations. The in-memory fixture in `test/support/providers/memory-fixture.ts` is a test double. It does not count as an implementation.

## Markers

The engine speaks only in abstract markers: `trigger`, `running`, `needs-human`, `failed`, `done` (`MARKERS`). A provider maps them to its own mechanism (GitHub uses labels). Epic labels (`epic:<name>`) are provider-neutral attributes (`Attributes.labels`), not markers.

## Rules for every provider

- Expected outcomes are values: a missing issue is `null`, a missing dependency is `"missing"` in `getIssueStates`.
- I/O failures throw `ProviderError` with a kind:
  - `transient` and `rate_limited` (optional `retryAfterMs`): the caller retries with backoff.
  - `unauthorized` and `unavailable`: the project is marked unavailable.
  - `not_found`: an operation on something that should exist (for example `setMarker` on a missing issue).
  - `invalid`: a bad argument (for example a second pull request for the same branch).
- Error messages pass through the shared redaction filter and never contain credentials or full command lines.
- `preflight` never throws for an unhealthy provider. It returns `{ ok: false, reason }` with a human-readable reason and no secrets.
- Marker and body writes are idempotent. Agents and the planner never write to the tracker: every write is an engine action recorded as an intent. `updateBody` exists only for `update_issue` (spec 15), which preserves the original text in a comment first.
- Issue content is untrusted data, read through `IssueSource` before each spawn.
- Providers spawn processes only through the injected `ExecFn` (`execFile` wrapper, no shell), so tests can fake it.

## Credentials policy

Argonyx core stores no credentials. The default configuration needs none, and unauthenticated providers are preferred. The `gh` provider delegates authentication to `gh`. An authenticated provider is allowed only as an extension: it stores a reference, never a value, and building one reopens the credentials decision.

## Registry

A provider is a `ProviderModule`: a `kind`, a typebox `configSchema` for its settings block, and `createIssueSource` and/or `createCodeHost` factories receiving a `ProviderContext` (`projectId`, `repoPath`, `dataDir`, optional `localPath`, `logger`, `exec`). Core code never reads a provider's block. `resolveIssueSource` and `resolveCodeHost` validate the raw block and return `{ ok: true, value }` or `{ ok: false, errors }` listing every problem. They never throw. Each instance serves one project.

## Adding a provider

1. Write a `ProviderModule` with a config schema and the factories it supports. Use no tracker-specific words in the interfaces; keep them inside the module.
2. Register it with `registerProvider`.
3. Add a fixture implementing `IssueSourceFixture` and/or `CodeHostFixture` (`human` actions simulate what a person does outside Argonyx; `failNext` injects a failure kind).
4. Run the shared suites from `test/support/providers/`:

   ```ts
   runIssueSourceContract("my provider", async () => myIssueSourceFixture());
   runCodeHostContract("my provider", async () => myCodeHostFixture());
   ```

   Provider tests must run unattended in CI: use a local stand-in or a service available without stored credentials. No skipped or environment-gated tests.
5. If the suites cannot express a behavior your provider needs, amend spec 05 before changing the interface.

## Contract suites

`runIssueSourceContract` and `runCodeHostContract` register Vitest tests from `issueSourceCases()` and `codeHostCases()`. The suites import no concrete provider. `contract-selftest.test.ts` runs them against the in-memory fixture, and against deliberately broken variants that must fail a named case, which proves the suites check what they claim.
