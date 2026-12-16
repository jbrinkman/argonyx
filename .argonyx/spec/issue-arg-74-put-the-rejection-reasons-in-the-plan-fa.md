# Put rejection reasons in the plan-failed punch-out comment

## Goal

When planning runs out of rounds and the run pauses at `plan-failed`, the pause comment lists the findings of the final rejected round, labelled by source (reviewer, plan rule, schema). The issue author can then fix the issue without querying the audit database. Engine code builds the comment from stored results. No LLM is involved.

Stage criteria advanced, from `docs/maturity-model/stage-4.md`, section 3 "Punch-Out Evidence": "Explicit human decision points where the workflow must stop for sign-off" (line 42) and "Clear separation of "fail workflow" (automated) vs "punch to human" (manual)" (line 44). The punch-out now carries the evidence a human needs to act. `stage-4.md` has no criterion that uses the word "operability", so these two section 3 bullets are the criteria cited.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | A `plan-failed` pause comment includes the findings of the final rejected round. | render-findings, wire-comment |
| AC2 | Reviewer findings appear before schema and rule findings, and each finding is labelled with its source. | record-sources, render-findings |
| AC3 | The plan text is not in the comment, and a long findings block is truncated at a stated size with a visible "truncated" marker. | render-findings |
| AC4 | A secret-shaped string in a finding is redacted in the posted comment. | render-findings |
| AC5 | When the final round recorded no findings, the comment says so and names the run id. | render-findings, wire-comment |
| AC6 | The comment still ends with the `argonyx-run:` line that recovery depends on. | wire-comment |
| SC1 | `plan-failed` pause comment (existing): after the explanation and limit details, list the findings from the final rejected round, with the round number and whether each came from the schema, a plan rule, or the reviewer. | record-sources, render-findings, wire-comment |
| SC2 | Reviewer findings are shown in full, up to a size cap, and listed before schema and rule findings. | render-findings |
| SC3 | Plan text (the `spec` field) is never included in the comment. | render-findings |
| SC4 | Findings pass through the shared redaction filter before posting. | render-findings |
| SC5 | If the final round has no findings recorded, the comment says so and names the run id so the reader can look the run up. | render-findings, wire-comment |
| CN1 | The comment text is produced by engine code from stored results; no LLM summarizes the findings. | render-findings, wire-comment |
| CN2 | Transcripts and logs pass through the shared redaction filter first. | render-findings |
| CN3 | Expected outcomes are returned as typed values, never thrown. A missing rejection payload is a normal case, not an error. | render-findings, wire-comment |
| CN4 | The work advances the stage criteria on punch-out evidence and operability; the spec must name the exact criteria from `docs/maturity-model/`. | validate |

## Deferred work

none

## Design

Current state: `recordRejection` in `packages/argonyx/src/plan/handler.ts` stores a `plan_rejection` payload (`Rejection`: `findings` string, optional `spec` and `plan`). A `retry` step event with reason `round-<n>` links to it. `lastRejection` in the same file finds the latest round, but it is private and does not return the round number. `findings` is one flat string, so the source shows only in the text. `handleOutcome` in `packages/argonyx/src/runs/manager.ts` (paused case) builds the comment with `composeComment` (`actions/comment-shape.ts`, the #72 shape) and posts it through `postCommentIntent`, which appends the `argonyx-run:` last line (`runs/projection.ts`). Redaction is `redact` in `db/redact.ts`.

Changes:
1. The payload gains an optional structured list `items: { source: "reviewer" | "rule" | "schema"; text: string }[]`. Older payloads without it still render: the whole `findings` string is shown as one rule item. The `findings` string given to the architect's next round is unchanged.
2. A new engine module renders the block. Inputs are the store, the run id and the plan step path. It reads the final round's payload and returns a typed value (a rendered block, or a "none recorded" notice). It orders reviewer, then rule, then schema, labels each item with its source, and includes the round number. It never reads `spec` or `plan`. It applies `redact`. It truncates the block at a named constant size cap, stated in the comment, with a visible "truncated" marker. A missing or unparsable payload returns the "no findings recorded" text naming the run id. Nothing is thrown.
3. `handleOutcome` adds the block to `details` only when the punch-out is `plan-failed`, after the limit notices. The last line stays the `argonyx-run:` line.

No agent session is used in this path.

## Tasks

### record-sources
Description: In `packages/argonyx/src/plan/handler.ts`, extend `Rejection` with optional `items`. Fill it where `recordRejection` is called: findings starting with `schema:` get source `schema`, other rule findings get `rule`, and each reviewer's findings text gets `reviewer`. Keep `findings` and the architect feedback unchanged. Export a function that returns the latest rejection with its round number for a run and plan step path.
Acceptance criteria:
- A round rejected by a reviewer stores an item with source `reviewer` containing the reviewer text.
- A schema-rejected round stores source `schema`, and one rejected by another rule stores source `rule`.
- Existing handler tests pass, and the `findings` string given to the next round is identical to before.
Scope: packages/argonyx/src/plan/**, packages/argonyx/test/plan/**

### render-findings
Description: Add a module that builds the findings block as in Design item 2. Write its unit tests from the acceptance criteria first, using the fake store and no agent.
Acceptance criteria:
- With one reviewer, one rule and one schema finding, the output lists reviewer, then rule, then schema, each with its source label, and carries the round number.
- With a payload whose `spec` is 20 KB, the spec text is absent. Findings longer than the named cap are cut at that cap and the output contains the word "truncated".
- A finding containing a known secret pattern does not appear in the output.
- With no payload, the output says no findings were recorded, contains the run id, and no exception is thrown.
- A legacy payload without `items` still renders its findings text.
Dependencies: record-sources
Scope: packages/argonyx/src/plan/**, packages/argonyx/test/plan/**

### wire-comment
Description: In `handleOutcome` (`packages/argonyx/src/runs/manager.ts`), for a paused outcome whose punch-out is `plan-failed`, append the rendered block to `details` after the notices. Add tests in `packages/argonyx/test/runs/manager.test.ts`.
Acceptance criteria:
- A test that exhausts planning with a stored rejection payload asserts the posted comment contains each finding text.
- A test with no rejection payload asserts the comment says none were recorded and names the run id, and the run is paused, not failed.
- A test asserts the comment's last line is the `argonyx-run:` line and that the recovery lookup (`runs/projection.ts`) still finds the comment.
- Comments for other punch-outs are identical to before.
Dependencies: render-findings
Scope: packages/argonyx/src/runs/manager.ts, packages/argonyx/test/runs/**

### validate
Description: Read-only review of the whole change against this spec, including that the Goal cites the stage-4.md criteria by identifier.
Acceptance criteria:
- Every AC, SC and CN in the coverage table is satisfied, and each Verify line has a named test.
- No change touches files outside the task scopes.
Dependencies: wire-comment
Scope: packages/argonyx/**
