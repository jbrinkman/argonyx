# Derive the PR title from the issue and the changed files

## Goal

The PR title describes the change as delivered. An existing agent (the validator) returns the whole title as a structured field, written from the issue text and the PR's changed files only. The engine validates it and applies the existing fallback. The plan's `commit_type` and the run's commit messages stop affecting the title. This follows the AGENTS.md rule "The engine is deterministic": judgment lives in the agent and reaches the engine as a structured result field.

## Scope Coverage

| # | Requirement | Delivered by |
|---|-------------|--------------|
| AC1 | The title is written from the issue text and the file changes of the whole PR, and from nothing else. | add-pr-changes-guard, add-title-step |
| AC2 | The title reaches the engine as a structured result field. A valid Conventional Commit title of at most 72 characters is used as is. A missing or invalid title returns the fallback `chore: <issue subject>`, and the run continues. | use-title-in-pull-request, add-title-step |
| AC3 | The plan's `commit_type` and the run's commit messages no longer affect the title. | use-title-in-pull-request |
| AC4 | The docs describe where the title comes from. | update-docs |
| SC1 | A step before the PR opens, run by an existing agent, returns the whole title from the issue text and the PR's file changes. | add-pr-changes-guard, add-title-step, use-title-in-pull-request |
| SC2 | Plan `commit_type` stops being the title's source. | use-title-in-pull-request |
| SC3 | Architect instructions no longer tie `commit_type` to the spec-file commit. | add-title-step |
| SC4 | `docs/actions.md` and `docs/library.md` describe where the title comes from. | update-docs |
| CN1 | The engine does not write the title; it only validates and applies the fallback. | use-title-in-pull-request |
| CN2 | No new agent is added. | add-title-step |

## Deferred work

none

## Design

**Decision on `commit_type`.** The field stays in the plan schema (`src/plan/schemas.ts`, `src/plan/handler.ts`) and in the architect result, unused by the title. The architect line in `library/agents/architect/agent.md` is reworded so it no longer ties the field to the spec-file commit or the PR title.

**Agent.** The `validator` (read-only) is used. In `library/agents/validator/agent.md`, add an optional `title` string to the result schema and a third mode: when the inputs include `changed_files` and no `plan` or `spec`, return `status: pass` and `title`, a Conventional Commit header of at most 72 characters, written from the issue and the changed files only. No agent definition is added.

**Input.** The step declares no `inputs`. A new built-in pre guard `pr_changes` (`src/guards/pr-changes.ts`) returns `addInputs: { changed_files }` from `changedSinceBase(worktreePath, ctx.baseSha, git)` in `src/gates/snapshot.ts`, one path per line, using the injected `Git` only. Register it in `src/guards/registry.ts` and `KNOWN_GUARDS` in `src/definitions/known-names.ts`. In `engine/agent-step.ts` the task prompt is `buildTaskPrompt(ctx.input, named)`, where `named` includes guard `addInputs`; the run input (issue title, body, comments) is in every prompt. An engine-level test proves what the agent receives.

**Workflow.** In `library/workflows/issue-to-pr/workflow.yaml`, add step `pr-title` after the `qa` loop and before `deliver`: agent `validator`, pre guard `pr_changes`, post guard `schema`. `open_pull_request` gets `from: pr-title`.

**Engine.** `open_pull_request` in `src/actions/pull-request.ts` reads the stored result of the `from` step (default `pr-title`). It no longer reads `commit_type`. It validates `title` as a redacted string matching the Conventional Commit header form (type from feat, fix, refactor, docs, test, perf, build, ci, chore; optional scope; optional `!`; `: `; non-empty subject) of at most 72 characters. Valid: used as is. Missing, non-string or invalid: `prTitle("chore", issueTitle, issueKey)`. Nothing throws. The body still uses the plan.

**Tests that change.** `test/actions/pull-request.test.ts` and `test/actions/rig.ts`; library and definition tests accept the new step, guard and field; `test/guards/**` gets the guard test; `test/engine/**` gets the prompt-content test (scripted agents in `test/support/engine/scripted-agents.ts` capture `AgentRunSpec.task`).

## Tasks

### add-pr-changes-guard
Add the `pr_changes` pre guard, register it, add to `KNOWN_GUARDS`. Tests first with `FakeGit`.
- Acceptance: a unit test asserts `addInputs` has exactly the key `changed_files` with sorted, de-duplicated tracked and untracked paths, one per line.
- Acceptance: the registry resolves `pr_changes` and the known-guard set contains it.
- Acceptance: with no changes the guard passes with an empty `changed_files`.
- Scope: `packages/argonyx/src/guards/**`, `packages/argonyx/src/definitions/known-names.ts`, `packages/argonyx/test/guards/**`, `packages/argonyx/test/definitions/**`

### use-title-in-pull-request
Take the title from the `from` step's stored result, validate, fall back. Stop reading `commit_type`. Tests first from AC2 and AC3.
- Acceptance: a valid title of at most 72 characters is the PR title as is.
- Acceptance: an invalid (wrong type, over 72 characters, no subject, non-string) or missing title gives `chore: <issue subject>` via `prTitle`, and the action returns `ok: true` without throwing.
- Acceptance: with issue, changed files and step result fixed, varying `commit_type` over every allowed value and varying commit messages leaves the title unchanged.
- Acceptance: `pull-request.ts` has only validation and the fallback for the title, no code composing a title from the diff or plan.
- Scope: `packages/argonyx/src/actions/pull-request.ts`, `packages/argonyx/test/actions/**`

### add-title-step
Depends on the guard. Add the `title` field and third mode to the validator; add the `pr-title` step and `from: pr-title`; reword the architect `commit_type` line; update library and definition tests; add the AC1 prompt test.
- Acceptance: the workflow has step `pr-title` with agent `validator` between `qa` and `deliver`, no `inputs`, pre guard `pr_changes`, post guard `schema`.
- Acceptance: the validator schema accepts `title` as an optional string, and `pass` without `artifact` stays valid.
- Acceptance: the architect text no longer mentions the spec-file commit or the PR title in connection with `commit_type`.
- Acceptance: no new file exists under `packages/argonyx/library/agents/`.
- Acceptance (AC1): an engine test runs the `pr-title` step with the `pr_changes` guard and `FakeGit`, with a known issue and known changed paths, and a plan, spec and commit messages with known distinct marker strings present in the run. It captures `AgentRunSpec.task` and asserts the task contains the issue text and every changed path, and contains none of the commit message, plan or spec marker strings.
- Scope: `packages/argonyx/library/agents/validator/agent.md`, `packages/argonyx/library/agents/architect/agent.md`, `packages/argonyx/library/workflows/issue-to-pr/workflow.yaml`, `packages/argonyx/test/library/**`, `packages/argonyx/test/definitions/**`, `packages/argonyx/test/engine/**`, `packages/argonyx/test/support/engine/**`
- Dependencies: add-pr-changes-guard

### update-docs
In `docs/actions.md` ("Title") describe the `pr-title` step, the validator returning the title, the validation rule and the fallback; remove the claim that `commit_type` is the accepted plan's. In `docs/library.md` describe the `pr_changes` guard, the step and the validator mode. Correct the `commit_type` row in `docs/spec-format.md`.
- Acceptance: `docs/actions.md` and `docs/library.md` name the `pr-title` step.
- Acceptance: no doc describes `commit_type` as the accepted plan's or as used for the PR title.
- Scope: `docs/actions.md`, `docs/library.md`, `docs/spec-format.md`
- Dependencies: use-title-in-pull-request, add-title-step

### validate-change
Read-only check of the whole change.
- Acceptance: each of AC1 to AC4, SC1 to SC4, CN1 and CN2 is met, with a test named for each acceptance criterion.
- Acceptance: the diff stays inside task scopes and adds no agent definition.
- Scope: `packages/argonyx/**`, `docs/**`
- Dependencies: update-docs
