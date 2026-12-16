# Prefix every Argonyx comment's first line with `[AI] `

## Goal
Every comment Argonyx posts through an `IssueSource` starts its first line with `[AI] `, so readers can tell the logged-in user did not write it. No maturity-stage criterion is affected.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | First line of every run comment starts with `[AI] ` + kind header | prefix-impl |
| AC2 | First line of every admission notice starts with `[AI] ` + title | prefix-impl |
| AC3 | Failure, pause and engine-error comments in `runs/manager.ts` start with `[AI] ` | prefix-impl |
| AC4 | A comment is never prefixed twice | prefix-impl |
| AC5 | Same prefix for `gh` provider and local file provider | prefix-impl |
| AC6 | `docs/runs.md` states every comment starts with `[AI] ` | docs-update |
| SC1 | Every IssueSource comment prefixed, one place adds the prefix | prefix-impl |
| SC2 | `docs/runs.md` states it and shows it in kind examples | docs-update |
| CN1 | `argonyx-run:` / `argonyx-admission:` formats unchanged | prefix-impl, validate-change |
| CN2 | Comment text from code, no model | prefix-impl, validate-change |
| CN3 | Secrets stay redacted | prefix-impl, validate-change |
| CN4 | Tests written first and seen failing | prefix-impl |

## Deferred work
none

## Design
- Add the constant `AI_PREFIX = "[AI] "` and an idempotent function `withAiPrefix(body)` in a neutral module under `packages/argonyx/src/providers/`, so providers do not import from the actions layer. It returns the body unchanged if it already starts with `[AI] `, otherwise it prepends the prefix. It touches only the start of the first line, so trailer lines are untouched.
- Call `withAiPrefix` inside `postComment` of both `providers/github/source.ts` and `providers/file/source.ts`. All comment paths reach a provider only through `postComment`: `postCommentIntent` in `runs/projection.ts` (used by `actions/comments.ts`, `actions/update-issue.ts` and the failure, pause and engine-error paths in `runs/manager.ts`) and `watcher/notices.ts`. So no builder can forget the prefix, and idempotence prevents a double prefix. Composers and callers stay unchanged.
- `findComment` matches on trailer lines, so recovery and the watcher are unaffected.
- Redaction stays in `postCommentIntent`. The prefix is a constant.
- Not changed: PR titles and bodies, the issue body rewrite, configurability.

## Tasks
### prefix-impl (builder)
Write tests first from the criteria and watch them fail for the missing prefix, then implement. Tests cover: each comment kind (failure, punch-out, note) has first line `[AI] ` + header; admission notice prefix and notice detection by trailer; manager failure, pause and engine-error comments; recovery still finds its comment by the run line; redaction test still passes; no double prefix; same prefix against both gh and file provider fixtures.

Acceptance criteria:
- Named tests exist for AC1–AC5 and failed before the change because the prefix was missing.
- A body that already starts with `[AI] ` is posted unchanged by both providers.
- `argonyx-run:` and `argonyx-admission:` line formats are unchanged.
- The prefix is added in one function only, called from both providers' `postComment`.
- No model call is added to comment builders.

Scope: `packages/argonyx/src/**`, `packages/argonyx/test/**`

### docs-update (documenter)
In `docs/runs.md`, section "Comments": state that every comment's first line starts with `[AI] `, and show `[AI] ` before the header in the failure, punch-out and note examples.

Acceptance criteria:
- The section states that every comment starts with `[AI] `.
- The failure, punch-out and note examples each begin with `[AI] `.
- Trailer line descriptions are unchanged.

Scope: `docs/runs.md`

### validate-change (validator)
Read-only check of the whole change against the plan and all requirements.

Acceptance criteria:
- Every requirement AC1–AC6, SC1–SC2, CN1–CN4 is verified against the diff, with file references.
- Confirmed that only one function adds the prefix and no model call exists in the builders.
- Confirmed that the docs match the behavior.

Scope: `packages/argonyx/**`, `docs/runs.md`
