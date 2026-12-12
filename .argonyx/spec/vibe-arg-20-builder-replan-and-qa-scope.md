# vibe-arg-20: Builder back pressure on the plan's scope, and a scope for QA fixes

Status: draft for owner review
Issue: #52
Epic: mvp
Depends on: vibe-arg-12 (execute plan), vibe-arg-16 (built-in library)
Read first: `.argonyx/spec/README.md`

## 1. Goal

A builder that needs a file outside its task scope can say so in a typed result field and get a revised plan at once, without spending its attempt budget. The QA `fix` step gets an explicit boundary, the union of the accepted plan's task scopes, enforced before the commit.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Builder back pressure is a third builder status, `replan`, with two more result fields: `needed_paths` (a list of paths or globs the builder needs) and `reason` (text). It reuses the existing `replan` route of `execute_plan`: no attempt is used, the request counts against `max_replans`, and when `max_replans` is exhausted the step's `on_exhausted` applies. No new engine route is added. |
| D2 | The replan evidence carries `needed_paths` and `reason` as their own fields next to the existing `findings`, so the architect sees them as structured evidence. The request is evidence and never a grant: no code path copies `needed_paths` into a task's `scope`. A revised plan must still pass the plan rules and `completed_tasks_preserved`. |
| D3 | The post guards still run on a `replan` result. `scope` and `no_binaries` are unchanged, so a builder that edits outside its scope in the same attempt gets the scope retry, and the tool policy still denies the write. The `gates.*` list guards pass without running when the reported status is `replan`, because a builder that stops for a plan change has unfinished work and its failing gates are the reason for the request, not a defect to retry. |
| D4 | A QA fix scope is a workflow field on an agent step, `scope_from: <plan step id>`. The engine sets the step's `taskScope` to the union of the task scopes of the latest accepted revision of that plan, so the `scope` guard and the `write` and `edit` tool policy apply before the commit. The built-in `fix` step sets `scope_from: plan`. The name must be an earlier plan step, checked by `validate`. An agent step without the field behaves as before. |
| D5 | Evidence gathering stays a record in the issue and does not become a feature: the first run's counts are in the issue comments, and later counts are added there. The `replan` step event and the replan evidence already hold what a count needs (reason `agent_requested_replan`, with `needed_paths`). |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | A spec chooses one approach for builder back pressure and one for QA fix scope (criterion 1) | this file |
| R2 | A QA fix outside every task scope is rejected before the commit (criterion 2) | `qa-fix-scope` |
| R3 | A builder replan request uses no attempt (criterion 3) | `builder-replan` |
| R4 | The request names paths and a reason and the replan receives both (criterion 4) | `builder-replan` |
| R5 | The request counts against `max_replans` and then `on_exhausted` applies (criterion 5) | `builder-replan` |
| R6 | A builder cannot widen its own scope (criterion 6) | `builder-replan` |

## 4. Deferred work

Counting scope violations and `attempts_exhausted` replans across runs as a report. Changing how the architect chooses scopes is out of scope.

## 5. Design

`packages/argonyx/library/agents/builder/agent.md` gains `replan` in the status enum and the optional `needed_paths` and `reason` fields, with a prompt rule: report `replan` when the task cannot be finished inside its scope, naming the paths and the reason, and do not edit outside the scope.

`runTask` in `src/plan/execute.ts` already turns status `replan` into a `design` replan. It now also reads `needed_paths` (string list) and `reason` (string) from the validated result and puts them in the evidence. Nothing else in the file changes.

`gateListGuard` returns pass when `input.result.status === "replan"`.

`AgentStep` gains `scopeFrom?: string`. The interpreter resolves it, through `loadPlan`, to the union of the latest accepted plan's task scopes and passes it as `taskScope`, and `runAgentStep` builds the tool policy from it. A plan that cannot be loaded fails the step with `no_plan:<id>`.

## 6. Relevant Files

`packages/argonyx/library/agents/builder/agent.md`, `library/workflows/issue-to-pr/workflow.yaml`, `src/plan/execute.ts`, `src/guards/gate-guards.ts`, `src/definitions/schemas.ts`, `src/definitions/validate.ts`, `src/engine/interpreter.ts`, `src/engine/agent-step.ts`, and their tests under `test/`.

## 7. Step-by-step breakdown

1. Write the tests from the issue's criteria and see them fail.
2. Add the builder status and fields, the evidence fields and the gate-guard skip.
3. Add `scope_from`, its validation, and the engine wiring, and set it on the built-in `fix` step.
4. Update the docs that list agent step fields and builder statuses.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: builder-replan
    agent: builder
    description: Add the builder replan status with needed_paths and reason, carry both in the replan evidence, and skip the gate list guards for a replan result.
    dependencies: []
    acceptance_criteria:
      - A builder replan uses no attempt and counts against max_replans, then on_exhausted applies
      - The replan evidence holds needed_paths and reason
      - An out-of-scope edit in a replan attempt is still rejected by the scope guard
    scope:
      - packages/argonyx/library/agents/builder
      - packages/argonyx/src/plan/execute.ts
      - packages/argonyx/src/guards/gate-guards.ts
      - packages/argonyx/test
  - id: qa-fix-scope
    agent: builder
    description: Add scope_from to agent steps, enforce it with the scope guard and tool policy, and set it on the built-in fix step.
    dependencies: []
    acceptance_criteria:
      - A QA fix that edits outside every task scope of the accepted plan is rejected before the commit
      - scope_from naming an unknown or later plan step fails validation
    scope:
      - packages/argonyx/library/workflows
      - packages/argonyx/src/definitions
      - packages/argonyx/src/engine
      - packages/argonyx/test
```

## 9. Validation

`pnpm check`.

## 10. Stage criteria

Enabling. It advances S4 section 2 (guardrails: the QA fix boundary is enforced by the engine), section 4 (end-to-end success: fewer wasted attempts) and section 5 (audit trail: the request and its evidence are recorded).

## 11. Risks

A builder may report `replan` to avoid hard work. The cost is bounded by `max_replans`, and the architect's revision must pass the plan rules. A union scope for QA fixes is wider than any one task's scope by design.
