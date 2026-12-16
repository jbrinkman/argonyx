# Write every Argonyx issue comment in plain language

## Goal
Every comment Argonyx posts on an issue is one of three kinds (punch-out, failure, information note). Its first line says which kind it is. A plain explanation and the next step come before a separated details section, and the trailer line stays last. This advances the maturity-model requirement that a human can tell what a run needs from them. The builder reads `docs/maturity-model` first, as AGENTS.md requires.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Original-issue comment explanation | t2 |
| AC2 | Kind stated in every comment's first line | t1, t2, t3 |
| AC3 | `plan_questions` kind, `plan_summary` gone, no accepted-plan comment | t2 |
| AC4 | Failure comments open with plain prose, with codes only in the details | t1, t3 |
| AC5 | Retry instruction and generic fallback for an unknown reason | t1, t3 |
| AC6 | Pause comment: message and next step first, punch-out name in the details | t3 |
| AC7 | Trailers unchanged | t2, t3 |
| AC8 | `docs/runs.md` lists every comment kind | t4 |
| SC1 | Same shape across comments.ts, manager.ts, notices.ts | t1, t2, t3 |
| SC2 | `ORIGINAL_ISSUE_INTRO` | t2 |
| SC3 | Rename, punch-out shape, remove the accepted-plan branch, update the workflow and docs, refuse the old name | t2, t4 |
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
- **Shared shape.** A new module `packages/argonyx/src/actions/comment-shape.ts` exports a `CommentKind` type (`punch_out`, `failure`, `note`), a header constant per kind, and `composeComment({kind, explanation, next, details})`. It builds the header line, a blank line, the explanation, the next step, a blank line, then a `Details` heading with the detail lines.
  - Headers: punch-out "Argonyx paused this issue and needs you to act."; failure "Argonyx run failed."; note "Information from Argonyx, nothing to do."
  - The trailer is not added here. `postCommentIntent` (`src/runs/projection.ts`) appends `argonyx-run:` and redacts the body. `admissionNotice` appends `argonyx-admission:`.
- **Failure reasons.** The same module holds the known-failure-reason table, mapping each reason to `{sentence, next}`, with a generic fallback for an unknown reason.
  - It covers every reason the code can produce, found by grepping `reason:` and `failure(` in `src/engine`, `src/guards`, `src/plan` and `manager.ts`.
  - A prefixed reason is matched on its prefix and the rest goes to the details.
  - Every failure "next" says to re-add the trigger label (`docs/watcher.md`).
  - Failure prose never contains a reason code, step path or run id. Those go only in the details.
- **comments.ts.** `ORIGINAL_ISSUE_INTRO` becomes a note with the four required statements. `plan_summary` becomes `plan_questions` with no alias. `planSummary` becomes `planQuestions`, handles only the blocked result, and returns `failure("no_questions")` otherwise. It has the punch-out shape, and its key stays `comment:plan_questions:<hash12>`. `intake_questions` becomes a punch-out; `follow_ups` and `text` become notes; `failure` uses the reason table.
- **Old kind name.** `definitions/validate.ts` reports an error for a `post_comment` step naming `plan_summary`, with a message naming `plan_questions`. At run time `post_comment` returns `unsupported_kind` naming `plan_questions`. The check is limited to this one kind; #100 may generalize it.
- **Manager.** `failedPath`, `endFailed` and the engine-error path use the shared builder, with callers passing reason and detail. The pause comment is: punch-out header, message and next step, then details (punch-out name, notices). The `outageCommentPosted` logic is untouched (#68).
- **Notices.** `watcher/notices.ts` keeps title, next step and detail text, and adds the kind line and a `Details` heading. `bad_dependency` and `missing_workflow` are failures. `crash_loop` and `failure_loop` are punch-outs.
- **Library and docs.** `ask-questions` in the `issue-to-pr` workflow uses `plan_questions`. `docs/runs.md` gets a section per comment kind. `docs/actions.md` and `docs/library.md` replace `plan_summary`.
- **Tests.** Written first, using `FakeGit` and fake sources only, each name carrying its criterion id.

## Tasks

### t1: Shared comment shape and failure-reason table (builder)
Description: Write failing tests first. Add `comment-shape.ts` with kind headers, `composeComment`, the reason table with a generic fallback, and a `failureComment` helper.
Acceptance criteria:
- The first line of each composed comment equals the constant for its kind.
- A failure body's text before the `Details` heading contains no reason code, step path or run id, for every known reason.
- An unknown reason code gives the generic sentence and the re-add-trigger next step.
- Every reason code produced in `src/` has a table entry, checked by a test.
- A secret-shaped detail value is redacted in the posted body.
Scope: `packages/argonyx/src/actions/comment-shape.ts`, `packages/argonyx/test/actions/comment-shape.test.ts`

### t2: Workflow comment kinds (builder, depends on t1)
Description: Update `comments.ts`, the `ask-questions` step and `validate.ts` as in the design, and update existing tests.
Acceptance criteria:
- The original-issue comment has all four statements and opens with the note header.
- `plan_questions` posts a comment whose first line says paused and needs answers, with summary, numbered questions, resume instruction, and the unchanged `argonyx-run:` trailer.
- `plan_summary` returns `unsupported_kind` and posts nothing; `WORKFLOW_COMMENT_KINDS` has no `plan_summary`; a non-blocked plan result posts nothing and returns a failure.
- A workflow naming `plan_summary` fails validation with a message containing `plan_questions`.
- The built-in `issue-to-pr` workflow validates and `ask-questions` posts `plan_questions`.
- Every workflow-posted kind's first line is its kind header.
Scope: `packages/argonyx/src/actions/comments.ts`, `packages/argonyx/src/definitions/validate.ts`, `packages/argonyx/library/workflows/issue-to-pr/workflow.yaml`, `packages/argonyx/test/actions/**`, `packages/argonyx/test/library/**`, `packages/argonyx/test/definitions/**`, `packages/argonyx/test/docs/**`

### t3: Manager failure and pause comments, admission notices (builder, depends on t1)
Description: Rework `manager.ts` failure and pause comments onto the shared builder and add the kind line and `Details` heading to admission notices.
Acceptance criteria:
- For worktree_failed, provider_unavailable, engine_error and a failed outcome with reason and origin, the text before `Details` has no reason code, step path or run id and says to re-add the trigger label.
- An unknown reason gets the generic explanation and next step.
- The pause comment's first line is the punch-out header, then message and next step, with the punch-out name only in the details.
- Run comments end with the unchanged `argonyx-run:` line; admission notices end with the unchanged `argonyx-admission:` line and open with their kind header.
- Recovery tests and one-comment-per-outage behaviour pass unchanged.
- A secret-shaped error detail is absent from the posted body.
Scope: `packages/argonyx/src/runs/manager.ts`, `packages/argonyx/src/watcher/notices.ts`, `packages/argonyx/test/runs/**`, `packages/argonyx/test/watcher/**`

### t4: Documentation (documenter, depends on t2, t3)
Description: Document each comment kind, the shared shape and trailers in `docs/runs.md`; replace `plan_summary` with `plan_questions` in `docs/actions.md` and `docs/library.md`.
Acceptance criteria:
- `docs/runs.md` has a section for each kind stating its meaning and the reader's action.
- `plan_summary` appears in no doc except one sentence stating it was renamed and is refused; `plan_questions` appears in `docs/actions.md` and `docs/library.md`.
Scope: `docs/runs.md`, `docs/actions.md`, `docs/library.md`

### t5: Validate the whole change (validator, depends on t4)
Description: Read-only review of the full diff against every requirement.
Acceptance criteria:
- Every AC, SC and CN maps to a named test or doc section.
- No model call exists in the comment builders.
- No `plan_summary` kind remains except the refusal.
- Trailer formats are unchanged.
- No hard-coded path separators were added.
Scope: `packages/argonyx/**`, `docs/**`
