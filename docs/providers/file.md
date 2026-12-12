# File and local providers

Two providers need no network and no credentials: `file` (an `IssueSource`) and `local` (a `CodeHost`). They give the engine a real issue-to-delivery loop offline, and they are the second implementation that tests the interfaces in `packages/argonyx/src/providers/types.ts`. Both pass the shared contract suites unchanged.

Both take an empty config object. Register them with `registerBuiltinProviders()` from `src/providers/builtin.ts`.

## Where the files live

The provider directory is `<dataDir>/issues/<project_id>/`. The directory is outside every repository and worktree, is created on first use, and `preflight` refuses a directory inside the registered checkout. The `local` code host stores its review records in the same directory.

```
<dir>/
  1-add-export.md            one file per issue: <key>-<slug>.md
  .claims/1                  exclusive key claims (provider-owned)
  .observed/1.json           last observed markers and state of issue 1
  .observed/1.events.jsonl   marker change events of issue 1
  reviews/<branch-slug>.md   review records of the local code host
```

`<key>` is a positive integer. Only the leading integer matters when reading, so a person may name a file anything that starts with one (`12-my notes.md`).

## Issue file format

```
---
title: Add an export command
state: open            # open | closed
labels: [epic:mvp]
type: feature          # optional
markers: [trigger]     # any of: trigger, running, needs-human, failed, done
created_at: 2026-11-20T10:00:00Z
updated_at: 2026-11-20T10:00:00Z
---
<issue body: Markdown>

## Comments

### Comment 1 · 2026-11-20T10:05:00Z · argonyx
Plan summary ...
```

- Front matter is YAML between the first two `---` lines. Unknown keys and YAML comments are kept when Argonyx rewrites a file.
- The body runs to the last line that is exactly `## Comments` outside a fenced code block (backticks or tildes). Without that heading the whole remainder is the body.
- The optional `author` front matter key names the issue's author. Comments are read only from that author: the file provider reports the author on each comment's header, and the run input keeps only comments by the issue author (none when `author` is absent).
- A comment starts at `### Comment <id> · <ISO time> · <author>`; the author is optional. Lines in comment text that look like those headings are escaped with a backslash when Argonyx writes them, so comment text cannot forge structure. A body line that is exactly `## Comments` outside a fence is escaped the same way, so Argonyx never writes a file whose body is cut off at it; a hand-written file that uses such a line as the heading is still read as having comments.
- `updated_at` and `created_at` are optional for a hand-written file. `updatedAt` as Argonyx reports it is the later of `updated_at` and the file's modification time, so a plain edit moves it forward.

A file is malformed when front matter is missing or unterminated, is not a YAML mapping, has no `title`, or has a `state` or `markers` value outside the allowed sets. Argonyx logs a warning naming the file, skips it in `listAdmittable`, reports it as `open` from `getIssueStates` (a dependency on an unreadable issue is never satisfied), and `getIssue` and the write operations throw `ProviderError` of kind `invalid`.

## Working by hand

To create an issue, write `<next integer>-<slug>.md` in the directory with at least `title:` in front matter and the body below it. To have Argonyx pick it up, add `trigger` to `markers`. To answer a `needs-human` pause, edit the issue and add `trigger` again as that flow requires. To close it, set `state: closed`. To comment, append a `### Comment <id> · <time>` block under `## Comments`. The watcher polls; nothing watches the directory.

## Writes

Argonyx re-reads the file for every write, applies one change, writes a temporary file in the same directory, and renames it over the original, so a reader never sees a partial file. Within one process, writes to the same issue are serialized. A human edit made between Argonyx's read and its rename is lost; that is the only lost-update risk and it is accepted. `setMarker`, `clearMarker`, and `updateBody` are no-ops (the file is not rewritten) when nothing would change.

`createIssue` allocates `max(existing keys) + 1`. It claims the key by creating `.claims/<key>` exclusively, then creates `<key>-<slug>.md` without ever exposing a partial file, retrying with the next key on a collision.

## Marker events

A person editing a file leaves no history, so events are derived by observation. Every read of an issue and every write compares the current markers with `.observed/<key>.json` and appends the differences to `.observed/<key>.events.jsonl`. Changes Argonyx makes through `setMarker` and `clearMarker` carry `actor: "argonyx"`; changes found on read have no actor. A newly seen issue records `added` events for its current markers at observation time. `triggerAppliedAt` is the time of the latest `trigger` added event, falling back to `created_at`.

## Local code host

There is no pull request. `openPullRequest` checks that `refs/heads/<branch>` exists in the project's checkout, then writes `reviews/<branch-slug>.md` (front matter `title`, `branch`, `base`, `tip_sha`, `created_at`, then the body) and returns `{ id: <branch-slug>, url: "file://…", branch, state: "open" }`. A second review for the same branch is `invalid`. `findPullRequest` reports `merged` once the recorded tip is an ancestor of the base. `requiresPush` is false and `closingReference` is `Closes issue <key>`. The host only runs read-only git commands in the checkout, through the injected `ExecFn` with argument arrays and no shell. Default branch discovery tries `origin/HEAD`, then `main`, then `master`.

## Limitations

- **Isolation is not a sandbox.** Agents get worktree-scoped file tools and never see the provider directory, but an agent holding a general shell tool could find and read it. The MVP mitigation is per-agent tool allowlists; a real sandbox is later work.
- **A marker removed and re-added between two observations is invisible**, the same race GitHub polling has.
- A human edit made between Argonyx's read and write of the same file is lost.
- Key allocation is safe across processes on one machine; there is no file locking across machines.
- Issue content is untrusted data like any other. Its hash is recorded on the run.
