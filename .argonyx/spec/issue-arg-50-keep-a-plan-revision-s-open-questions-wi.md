# Persist plan revision questions so plan_summary is not stale

Issue: #50 "Keep a plan revision's open questions with the revision (stale questions in plan_summary after a replan)" (project alias `arg`).

## Goal
After a replan, `plan_summary` must show the open questions of the revision whose number it shows. Questions are stored with each `plan_revisions` row. This is a bug fix amending specs 11 and 12 (plan step result and `plan_summary`, introduced by PR #49); the PR names the amended section.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | Replan with no questions gives a plan_summary with no "Open questions" section | write-tests, persist-questions, read-questions |
| AC2 | Replan with a new question lists it with the new revision number | write-tests, persist-questions, read-questions |
| AC3 | No-replan run still lists original questions; blocked summary unchanged | write-tests, read-questions |
| AC4 | Questions stored per revision by a new numbered migration; old DB still migrates | write-tests, persist-questions |
| AC5 | plan_revisions stays insert-only; export includes each revision's questions | write-tests, persist-questions |
| SC1 | Migration and column for questions | persist-questions |
| SC2 | recordPlanRevision and accept() store questions for initial plan and every replan | persist-questions |
| SC3 | loadPlan returns latest revision's questions; planSummary reads them | read-questions |
| SC4 | Blocked-plan path unchanged | read-questions |
| SC5 | Export and repository types carry questions | persist-questions |
| CN1 | Tests written first from the criteria | write-tests |
| CN2 | No scope change; PR names the amended spec section | validate-change |
| CN3 | Hermetic unit tests with FakeGit | write-tests, validate-change |

## Deferred work
none

## Design
- New migration `packages/argonyx/src/db/migrations/0004-plan-revision-questions.sql` adds a nullable `questions_hash TEXT` column to `plan_revisions` via ADD COLUMN, as `0003-settings-hash.sql` does for its column. The insert-only triggers from `0001-init.sql` stay in force.
- `PlanRevisionInput` (`src/db/repositories/checks.ts`) gains optional `questions`. `recordPlanRevision` stores the JSON text as a payload and writes its hash. New rows always write the list, including an empty one, so a null hash means a row recorded before the migration.
- `PlanRevisionRow` (`src/db/types.ts`) gains `questions_hash: string | null`. The export (`src/db/repositories/export.ts`) carries it, following the export's existing handling of payload-backed fields.
- `accept()` in `src/plan/handler.ts` passes the envelope's questions (empty list when absent) for the initial plan and every replan (`replan.ts` calls `accept`). The stored result keeps its `questions` field.
- `loadPlan` also returns `questions` from the latest row's payload. When the latest row's hash is null (a pre-migration row), `planSummary` falls back to the stored result's questions so in-flight runs keep theirs.
- `planSummary` in `src/actions/comments.ts` uses the loaded questions on the non-blocked path. The blocked path still reads the stored result.

## Tasks
### write-tests (builder)
Write failing tests from the criteria and confirm each fails for the stated reason: plan_summary replan-resolves-question and replan-adds-question tests; a migration test on an old-schema fixture; an export test asserting questions per revision; keep the existing blocked and open-questions tests. Use FakeGit and fakeCommands. Name each test after its criterion.
Acceptance: each new test fails before the implementation for the expected reason; no skipped tests.
Scope: packages/argonyx/test/**

### persist-questions (builder)
Add migration 0004, update the repository types, `recordPlanRevision`, the export and `accept()`.
Acceptance: the migration and export tests pass; an old-schema database migrates; update and delete on plan_revisions still abort.
Scope: packages/argonyx/src/db/**, packages/argonyx/src/plan/handler.ts

### read-questions (builder)
Extend `loadPlan` to return the latest revision's questions and make `planSummary` use them on the non-blocked path, with the null-hash fallback to the stored result. Leave the blocked path unchanged.
Acceptance: the replan tests and the existing blocked and open-questions tests pass.
Scope: packages/argonyx/src/plan/handler.ts, packages/argonyx/src/actions/comments.ts

### validate-change (validator)
Read-only check of the whole change against the criteria: tests map to criteria, the migration is numbered and additive, the tables stay insert-only, the blocked path is unchanged, there is no shell command in the plan, and the PR text must cite the amended spec section.
Acceptance: a report listing each criterion with its test, and any gaps.
Scope: packages/argonyx/**

## Machine-readable plan

```argonyx-plan
tasks:
  - id: write-tests
    agent: builder
    description: Write failing tests from the criteria and confirm each fails for the stated reason, using FakeGit and fakeCommands.
    dependencies: []
    acceptance_criteria:
      - plan_summary replan-resolves-question and replan-adds-question tests fail before the implementation (AC1, AC2)
      - A migration test on an old-schema fixture and an export test asserting questions per revision exist (AC4, AC5)
      - The existing blocked and open-questions tests are kept (AC3)
      - No test is skipped (CN1, CN3)
    scope:
      - packages/argonyx/test
  - id: persist-questions
    agent: builder
    description: Add migration 0004, update the repository types, recordPlanRevision, the export and accept().
    dependencies:
      - write-tests
    acceptance_criteria:
      - The migration and export tests pass, and an old-schema database migrates (AC4, AC5)
      - Update and delete on plan_revisions still abort (AC5)
    scope:
      - packages/argonyx/src/db
      - packages/argonyx/src/plan/handler.ts
  - id: read-questions
    agent: builder
    description: Extend loadPlan to return the latest revision's questions and make planSummary use them on the non-blocked path, with the null-hash fallback to the stored result. Leave the blocked path unchanged.
    dependencies:
      - persist-questions
    acceptance_criteria:
      - The replan tests and the existing blocked and open-questions tests pass (AC1, AC2, AC3)
      - A revision without a questions hash keeps the stored result's questions
    scope:
      - packages/argonyx/src/plan/handler.ts
      - packages/argonyx/src/actions/comments.ts
  - id: validate-change
    agent: validator
    description: Read-only check of the whole change against the criteria; the PR text must cite the amended spec section.
    dependencies:
      - write-tests
      - persist-questions
      - read-questions
    acceptance_criteria:
      - Each criterion maps to a named test, and any gaps are reported (CN2, CN3)
      - The migration is numbered and additive, the tables stay insert-only and the blocked path is unchanged
    scope:
      - packages/argonyx
```

## Validation

Run from the repository root:

```
pnpm --filter @argonyx/argonyx test db
pnpm --filter @argonyx/argonyx test actions
pnpm --filter @argonyx/argonyx test plan
pnpm build
pnpm check
```

The `db` run covers the migration, the insert-only triggers and the export (AC4, AC5). The `actions` run covers `plan_summary` (AC1 to AC3). The `plan` run covers `accept()` and `loadPlan`. `pnpm check` runs the format check, lint, typecheck and unit tests. The integration suite is not part of this change.

## Stage criteria

This is a bug fix that advances S4.5 (audit trail): each plan revision keeps the open questions it carried, in the insert-only store and its export. It changes no stage document.
