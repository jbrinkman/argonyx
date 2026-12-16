# Write every Argonyx issue comment in plain language

## Goal
Every comment Argonyx posts on an issue is one of three kinds: punch-out, failure, or information note. Its first line says which kind it is. A plain explanation and the next step come before a separated details section, and the trailer line stays last. This advances the maturity-model requirement that a human can tell what a run needs from them. The builder reads `docs/maturity-model` first, as AGENTS.md requires.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Original-issue comment explanation | t2 |
| AC2 | Kind stated in every comment's first line | t1, t2, t3 |
| AC3 | `plan_questions` kind, `plan_summary` gone, no accepted-plan comment | t2 |
| AC4 | Failure comments open with plain prose, codes only in the details | t1, t3 |
| AC5 | Retry instruction and generic fallback for an unknown reason | t1, t3 |
| AC6 | Pause comment: message and next step first, punch-out name in the details | t3 |
| AC7 | Trailers unchanged | t2, t3 |
| AC8 | `docs/runs.md` lists every comment kind | t4 |
| SC1 | Same shape across comments.ts, manager.ts, notices.ts | t1, t2, t3 |
| SC2 | `ORIGINAL_ISSUE_INTRO` | t2 |
| SC3 | Rename, punch-out shape, remove accepted-plan branch, update workflow and docs, refuse the old name | t2, t4 |
| SC4 | Failure bodies rewritten | t1, t2, t3 |
| SC5 | Known-failure-reason table with generic fallback | t1 |
| SC6 | Docs updates | t4 |
| CN1 | Text built by code from typed fields and constants | t1, t2, t3, t5 |
| CN2 | Redaction in every section | t1, t3 |
| CN3 | Trailer formats unchanged | t2, t3 |
| CN4 | Tests written first and seen failing | t1, t2, t3 |

## Deferred work
none

## Design
- `src/actions/comment-shape.ts` (t1, done) holds the kind headers, `composeComment`, the failure-reason table with its generic fallback, and `failureComment`.
- `comments.ts` (t2, done) renames `plan_summary` to `plan_questions` with no alias. Validation (`retired_comment_kind`) and run time (`unsupported_kind`) refuse the old name and point to the new one.
- `manager.ts` failure and pause comments and the admission notices use the shared builder (t3). Trailers are unchanged.
- The pause comment carries the punch-out name under Details. The assertion in `test/library/e2e.test.ts` that pins the old pause text is therefore in t3's scope. It checks the punch-out header and the "Punch-out: plan-needs-input" detail line.
- `outageCommentPosted` logic is untouched (#68).

## Tasks

### t1: Shared comment shape and failure-reason table (done)
Scope: `packages/argonyx/src/actions/comment-shape.ts`, `packages/argonyx/test/actions/comment-shape.test.ts`

### t2: Workflow comment kinds (done)
Scope: `comments.ts`, `validate.ts`, the `issue-to-pr` workflow, tests under `test/actions`, `test/library`, `test/definitions`, `test/docs`.

### t3: Manager failure and pause comments, admission notices
Description: Rework the failure paths, the pause comment and the admission notices to the shared shape, and update the e2e pause-comment assertion.
Acceptance criteria:
- For each failure path, the text before Details has no reason code, step path or run id, and says to re-add the trigger label.
- An unknown reason gets the generic explanation and next step.
- The pause comment's first line is the punch-out header, then the message and next step, with the punch-out name only in Details.
- Every run comment ends with the unchanged argonyx-run line, every admission notice ends with its unchanged argonyx-admission line, and each notice's first line is its kind header.
- `test/library/e2e.test.ts` asserts the new pause shape and passes.
- Recovery tests and the one-comment-per-outage behaviour pass unchanged.
- A secret-shaped error detail is absent from the posted body.
Scope: `packages/argonyx/src/runs/manager.ts`, `packages/argonyx/src/watcher/notices.ts`, `packages/argonyx/test/runs/**`, `packages/argonyx/test/watcher/**`, `packages/argonyx/test/library/e2e.test.ts`

### t4: Documentation
Document each comment kind in `docs/runs.md`. Replace `plan_summary` in `docs/actions.md` and `docs/library.md`.
Scope: `docs/runs.md`, `docs/actions.md`, `docs/library.md`

### t5: Validate the whole change
Read-only review of the full diff against every requirement.
Scope: `packages/argonyx/**`, `docs/**`
