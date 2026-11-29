# vibe-arg-06: Local file provider

Status: draft for owner review
Issue: #7
Epic: mvp
Depends on: vibe-arg-05
Read first: `.argonyx/spec/README.md`

## 1. Goal

Implement the second concrete provider pair: a file-based `IssueSource` (module kind `file`) and a local `CodeHost` (module kind `local`). They need no network and no credentials, work offline, and give the engine tests a real issue-to-delivery loop. They are also the second, substantially different implementation that tests the interface from spec 05: no fresh-read race against a remote, no rate limits, a human editing the issue directly, and no pull request in the GitHub sense. The suites from spec 05 must pass unchanged.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Issues are Markdown files with YAML front matter in a provider-owned directory outside every repo and worktree. The default is `<dataDir>/issues/<project_id>/`; `ctx.localPath` overrides it (machine-local, supplied from `paths.json` by spec 08). |
| D2 | The project and its agents have no access to that directory. The engine reaches it only through `IssueSource`; agents get worktree-scoped file tools and never see the path. Scoped tools are not a sandbox; this caveat is documented. |
| D3 | Markers and comments are written straight to the files. There is no overlay. The issue body is untrusted data like any other, and its hash is recorded on the run. |
| D4 | The local `CodeHost` has no PR. "Open PR" verifies the branch exists in the project's checkout and writes a Markdown review record. `requiresPush` is false. |
| D5 | The file provider has no actor on human changes, so `MarkerEvent.actor` is empty for them. |
| D6 | The credentials policy holds: this provider needs none. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Module `file` implements `IssueSource` and passes `runIssueSourceContract` | `file-source` |
| R2 | Module `local` implements `CodeHost` and passes `runCodeHostContract` | `local-host` |
| R3 | The file format is documented and stable: front matter, body, comments | `format` |
| R4 | Human edits (adding or removing markers, closing, commenting) are visible through `listAdmittable`, `getIssue`, and `markerEvents` | `observed-events` |
| R5 | Safe concurrent creation and atomic writes | `file-source` |
| R6 | A malformed issue file is skipped with a warning, never a crash | `format` |
| R7 | The directory is outside every repo, created on first use, and never inside the registered checkout | `file-source` |

## 4. Deferred work

none. Non-goals: a CLI to create issues (a person writes the file), watching the directory for changes (the watcher polls), file locking across machines, import from other trackers.

## 5. Design

**Location.** `packages/argonyx/src/providers/file/{module.ts,format.ts,source.ts,observed.ts}` and `src/providers/local/{module.ts,host.ts}`; docs in `docs/providers/file.md`.

**Directory layout.**

```
<dir>/
  1-add-export.md         one file per issue: <key>-<slug>.md
  .observed/1.json        last observed markers and state for issue 1
  .observed/1.events.jsonl  marker change events for issue 1
  reviews/<branch-slug>.md  local CodeHost review records
```

`<key>` is a positive integer. `<slug>` is lowercase kebab-case from the title and may be anything a human types; only the leading integer matters when reading.

**Issue file format (`format.ts`).**

````
---
title: Add an export command
state: open            # open | closed
labels: [epic:mvp]
markers: [trigger]     # any of: trigger, running, needs-human, failed, done
created_at: 2026-11-20T10:00:00Z
updated_at: 2026-11-20T10:00:00Z
---
<issue body: the Kairon-derived structure, Markdown>

## Comments

### Comment 1 · 2026-11-20T10:05:00Z · argonyx
Plan summary ...
````

Parsing rules: front matter is YAML between the first two `---` lines; the body runs to the last line that is exactly `## Comments` outside fenced code blocks (backtick or tilde); if there is no such heading, the whole remainder is the body and there are no comments. Each comment starts at a line `### Comment <id> · <ISO time> · <author>`; its text runs to the next such line or the end of the file. `<author>` is optional text; a person may omit it. Unknown front matter keys are preserved on rewrite. A file is malformed when the front matter is missing, not valid YAML, lacks `title`, or has a `state` or `markers` value outside the allowed sets; the provider logs a warning naming the file, skips it in `listAdmittable`, reports it as `open` in `getIssueStates` (a dependency on an unreadable issue is never treated as satisfied), and throws `ProviderError` of kind `invalid` from `getIssue`.

**Writes.** Every write reads the file again, applies the change, writes a temporary file in the same directory, and renames it over the original, so a reader never sees a partial file and a human edit made between read and rename is the only lost-update risk (documented). `setMarker` and `clearMarker` edit only the `markers` list and set `updated_at`; they are no-ops when the marker is already in the requested state. `postComment` appends a comment with the next id and the author `argonyx`, creating the `## Comments` heading if absent. `updateBody` replaces only the body section (between the end of the front matter and the `## Comments` heading), keeps the front matter keys and the comments, sets `updated_at`, and is a no-op when the body is already identical. `createIssue` allocates `key = max(existing keys) + 1`, creates `<key>-<slug>.md` with the exclusive-create flag (`wx`), retrying with the next key on `EEXIST`, so twenty concurrent creates produce twenty distinct files. Created issues carry no markers.

**Reading.** `listAdmittable` scans `*.md` files directly in `<dir>`, parses each, and returns open issues with `trigger` or `needs-human`. `getIssue(key)` finds the file by leading integer. `updatedAt` is the later of the front matter `updated_at` and the file's modification time, so a plain human edit moves it forward. `getIssueStates` returns `missing` for a key with no file. `attributes.labels` come from front matter `labels`; `type` is front matter `type` if present.

**Marker events (`observed.ts`).** A human editing the file leaves no history, so the provider derives events by observation. On every read of an issue (`getIssue`, `listAdmittable`, `getIssueStates`) and on every write, `observe(issue, actor)` compares the current marker set with `.observed/<key>.json`; each difference appends an event line `{ marker, change, at: now, actor }` to `.observed/<key>.events.jsonl` and rewrites the snapshot. Changes made through `setMarker` and `clearMarker` are recorded at write time with `actor: "argonyx"`; changes found on read have no `actor`. `markerEvents(key, since)` returns the events with `at` after `since`, oldest first. `triggerAppliedAt` is the `at` of the latest `trigger` added event, falling back to the file's creation time. A newly seen issue starts a snapshot with its current markers and records `added` events for them at observation time. Documented limitation: a marker removed and re-added between two observations is invisible, which is the same race GitHub polling has.

**Local `CodeHost` (`host.ts`).** Constructed with the project's `repoPath` and the provider directory. `defaultBranch()` runs `git symbolic-ref --short refs/remotes/origin/HEAD` (stripping `origin/`), falls back to the first existing branch among `main` and `master`, and throws `ProviderError` of kind `unavailable` if none exists. `openPullRequest({ branch, base, title, body })` verifies `refs/heads/<branch>` exists (`git rev-parse --verify`) else throws `invalid`; throws `invalid` if a review record for the branch already exists; writes `<dir>/reviews/<branch-slug>.md` with front matter (`title`, `branch`, `base`, `tip_sha`, `created_at`) and the body; and returns `{ id: <branch-slug>, url: "file://<record path>", branch, state: "open" }`. `findPullRequest(branch)` returns the record if present, with `state: "merged"` when `git merge-base --is-ancestor <tip_sha> <base>` succeeds and `open` otherwise. `closingReference(key)` returns `Closes issue <key>`. All git calls use the injected `ExecFn` with an argument array and no shell. `preflight` checks that `repoPath` is a git repository with a usable default branch and that the directory is writable.

**Decision (owner).** A `CodeHost` stores a pull request in an external system, and the application neither knows nor cares where. The local provider's review records therefore live in the provider's own storage, outside every repository and worktree, and nothing outside the provider may read or depend on the location. The earlier idea of writing `.argonyx/reviews/<issue>.md` into the checkout is rejected. The storage location is configured the same way as the file issue source's (default under the data directory, overridable through `ctx.localPath` from `paths.json`), and could equally be a network path. The only repository access the local host needs is read-only git inspection of the project's checkout (does the branch exist, what is its tip, is it merged).

**Module wiring.** `fileModule` (`kind: "file"`, `createIssueSource`) and `localModule` (`kind: "local"`, `createCodeHost`) are exported and registered by `src/providers/builtin.ts`, which spec 08 and later specs import to register the MVP providers. Config schemas are empty objects for both.

## 6. Relevant Files

`packages/argonyx/src/providers/file/*`, `src/providers/local/*`, `src/providers/builtin.ts`, `packages/argonyx/test/providers/file/*.test.ts` (including the contract runs), `docs/providers/file.md`.

## 7. Step-by-step breakdown

1. Implement the front matter, body, and comments parser and serializer with round-trip tests, including a `## Comments` string inside a fenced block.
2. Implement the file `IssueSource` reads, atomic writes, and exclusive-create allocation.
3. Implement observed marker events.
4. Implement the local `CodeHost`.
5. Wire the modules and the contract fixtures; run both suites.
6. Add provider-specific tests and the documentation.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: format
    agent: builder
    description: Implement parse and serialize for the issue file format with comment handling and malformed-file reporting.
    dependencies: []
    acceptance_criteria:
      - Parsing then serializing an unmodified file yields the same bytes for a canonical file and preserves unknown front matter keys
      - A body containing a fenced block with a line "## Comments" is not split at that line
      - Each malformed case (no front matter, bad YAML, missing title, invalid state, invalid marker) returns a typed problem and never throws
    scope:
      - packages/argonyx/src/providers/file/format.ts
      - packages/argonyx/test/providers/file
  - id: file-source
    agent: builder
    description: Implement the file IssueSource with reads, atomic writes, idempotent markers, comments, createIssue allocation, getIssueStates, and preflight.
    dependencies: [format]
    acceptance_criteria:
      - Twenty concurrent createIssue calls produce twenty distinct keys and files with no markers
      - A write never leaves a partial file at the issue path
      - updateBody changes only the body, preserves front matter keys and comments, moves updatedAt forward, and is a no-op for an identical body
      - A malformed file is skipped by listAdmittable with a logged warning and getIssue throws ProviderError invalid
      - The default directory is under the data directory and never inside repoPath
      - preflight creates a missing directory and returns ok false with a reason when the directory is not writable
    scope:
      - packages/argonyx/src/providers/file
      - packages/argonyx/test/providers/file
  - id: observed-events
    agent: builder
    description: Implement observation snapshots and markerEvents with actor argonyx for own writes and no actor for observed changes, and triggerAppliedAt.
    dependencies: [file-source]
    acceptance_criteria:
      - A human adding then removing a marker between reads produces events in order after the next observation, with no actor
      - setMarker produces an added event with actor argonyx at write time
      - markerEvents honors since and returns oldest first
    scope:
      - packages/argonyx/src/providers/file/observed.ts
      - packages/argonyx/test/providers/file
  - id: local-host
    agent: builder
    description: Implement the local CodeHost with review records, merged detection, default branch discovery, and preflight, using the injected ExecFn.
    dependencies: [format]
    acceptance_criteria:
      - Opening a PR for a missing branch throws ProviderError invalid and opening twice for one branch throws invalid
      - findPullRequest reports merged after the branch tip is merged into the base
      - The review record is written outside the checkout and the checkout is unchanged
      - No git call uses a shell
    scope:
      - packages/argonyx/src/providers/local
      - packages/argonyx/test/providers/file
  - id: wiring-and-contract
    agent: builder
    description: Add the module definitions, providers/builtin.ts, and the fixtures that run both contract suites.
    dependencies: [observed-events, local-host]
    acceptance_criteria:
      - runIssueSourceContract passes for the file provider with human actions implemented by editing files directly
      - runCodeHostContract passes for the local provider with a temporary git repository fixture
      - The contract suites are unchanged from spec 05; if a case cannot pass, the work stops and the gap is reported as an amendment to spec 05
    scope:
      - packages/argonyx/src/providers/builtin.ts
      - packages/argonyx/test/providers/file
  - id: docs
    agent: documenter
    description: Write docs/providers/file.md covering the file format, directory layout, human workflow, the isolation caveat, and the limitations.
    dependencies: [wiring-and-contract]
    acceptance_criteria:
      - The document explains how a person creates and triggers an issue by writing a file
      - The scoped-tools caveat and the removed-and-re-added marker race are stated
    scope:
      - docs/providers/file.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26 and on Windows path semantics
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @argonyx/argonyx test
pnpm check
```

## 10. Stage criteria

Advances none (enabling work).

## 11. Risks and notes

- This is the first real test of the interface. A gap found here is fixed by amending spec 05 first and then updating this provider, not by special-casing the suites.
- Windows: file renames over an open file can fail; the atomic-write helper retries a few times with short delays and the test runs on Windows in CI.
- The isolation caveat is real: an agent holding a general shell tool could read the issue directory path. The mitigation in the MVP is the per-agent tool allowlists; the risk is accepted and a real sandbox is later work.
