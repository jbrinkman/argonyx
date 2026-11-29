# vibe-arg-12: Execute plan

Status: draft for owner review
Issue: #13
Epic: mvp
Depends on: vibe-arg-10, vibe-arg-11
Read first: `.argonyx/spec/README.md`

## 1. Goal

Implement the `execute_plan` step: run a validated plan's tasks in dependency order, each through its assigned agent with the description, acceptance criteria, scope, and upstream artifacts passed by reference, apply per-agent policies (attempt limits, post guards, an optional review loop, an optional diagnostic step before the final attempt), checkpoint each accepted task as a commit in the worktree, and adapt mid-run through an explicit, bounded replan when a task cannot be completed or a reviewer flags a design problem. After this spec the engine can build an issue end to end except for the run record, watching, and delivery.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | The engine runs the validated plan's tasks in dependency order, sequentially. Different issues get different task mixes because the planner assigns tasks from the agent catalog. |
| D2 | Each task agent receives its description, acceptance criteria, scope, and upstream artifacts by reference: exact stored content, not a paraphrase. Each task's agent session starts with fresh context, never a fork of another. |
| D3 | A workflow `policies` map sets per-agent execution policy: `max_attempts`, post guards, an optional review loop, and an optional diagnostic step before the final attempt. A policy on the `execute_plan` step overrides the workflow-level policy for the same agent. |
| D4 | Mid-run adaptation is an explicit, bounded replan: when a task exhausts its attempts or a reviewer flags a design problem, the engine returns to the planner with the evidence. The revised spec must pass the same plan rules, completed tasks are kept, and every revision is stored. Replans are bounded by `max_replans` (default 2); beyond that the step's `on_exhausted` applies. |
| D5 | Guards are engine code that the agent cannot name, skip, or reorder; gate results outrank an agent's own report. |
| D6 | Every task runs in the run's worktree. Accepted tasks are committed on the run branch, with the project's git hooks running and the agent's own commit message; a failed task's partial changes are discarded only at a replan, never silently. |
| D7 | Sequential tasks only. Parallel tasks need per-task isolation and wait for later work. |
| D8 | A punch-out reached through `on_exhausted` is resumable: approval grants the exhausted construct one fresh budget (spec 09 D9). For `execute_plan` the grant gives the failing task a fresh attempt budget and resets the replan counter. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Dependency-ordered task execution with stable tie-breaking | `ordering` |
| R2 | Per-task agent runs with inputs by reference and fresh context | `task-runner` |
| R3 | Policies: `max_attempts`, post guards, review loop, diagnostic before the final attempt | `policies` |
| R4 | Task acceptance rule (guards pass and status not failing) and feedback between attempts | `task-runner` |
| R5 | Checkpoint commit per accepted task | `checkpoints` |
| R6 | Replan: triggers, evidence, the same plan rules plus `completed_tasks_preserved`, stored revisions, remaining tasks continue | `replan` |
| R7 | Bounds, `on_exhausted`, resume grants, and the step result | `bounds` |
| R8 | An end-to-end test with scripted agents over a temporary repository | `e2e` |

## 4. Deferred work

none. Non-goals: parallel tasks, per-task worktrees, a diagnostic agent that edits files, replanning by anything other than the planner agent.

## 5. Design

**Location.** `packages/argonyx/src/plan/{execute.ts,order.ts,policies.ts,checkpoint.ts,replan.ts}`; the handler is registered for kind `execute_plan`.

**Ordering (`order.ts`).** `orderTasks(tasks)`: topological sort where ties are broken by the task's position in the plan, so the same plan always yields the same order. Tasks already completed (from earlier plan revisions) are skipped.

**Policy resolution (`policies.ts`).** For a task with agent `A`, the effective policy is the `execute_plan` step's `policies[A]` if present, else the workflow's `policies[A]`, else defaults: `max_attempts` from limits, post guards `[schema]`. A policy is `{ max_attempts, guards: { post: [...] }, review?: { agent, max_iterations }, diagnostic?: { agent } }`. The `scope` guard receives the task's `scope` globs as `taskScope`; the tool policy (spec 10) is created per task from the same scope and the project's `protected_paths`.

**Task runner (`execute.ts`).** For each ready task, in order:

1. Build inputs: `task` (id and description), `acceptance_criteria` (a numbered list), `scope` (the globs), `spec` (the stored spec Markdown), and for each dependency `upstream:<taskId>` set to that task's stored artifact, or, when it produced none, its result `summary`. Attach `run.input` as usual. Contents are the exact stored payloads.
2. Run the agent step (spec 09) with the effective policy's `max_attempts`, post guards, and `taskScope`. A step path is `<execute step path>/<taskId>/attempt<n>`.
3. **Acceptance.** A task attempt succeeds when every post guard passes and the result `status` is not one of `fail`, `failed`, `blocked`, `error`, `replan` (the library's builder statuses are `done` and `blocked`; its validator statuses are `pass`, `fail`, and `replan`). A result with status `replan` is not a failure and does not consume attempts: it is the agent saying the design is wrong, and it triggers a replan exactly as a review `replan` does (see Replan), with the result's `artifact` (or `summary`) as evidence. A non-succeeding attempt passes its reasons (guard reasons, or the agent's `summary` for a failing status) as `feedback` to the next attempt.
4. **Diagnostic.** If the policy has `diagnostic` and the next attempt is the final one, first run the diagnostic agent (read-only by its tools; fresh context) with the task, the accumulated feedback, and a diff of the worktree against the last checkpoint; its `artifact` (or `summary`) becomes the input `diagnosis` for the final attempt.
5. **Review loop.** If the policy has `review`, after the attempt passes its guards run the review agent (fresh context) with the task, acceptance criteria, the diff since the last checkpoint, and the builder's summary. Review `status`: `pass` accepts the task; `fail` sends the review's `artifact` (findings) to the builder as `feedback` for another attempt, counting against `review.max_iterations` (not against `max_attempts`); `replan` raises a design problem and triggers a replan with the review's findings as evidence. Exhausting `review.max_iterations` is an exhausted task.
6. An accepted task is checkpointed, recorded complete, and its artifact becomes available to later tasks.

**Commits (`checkpoint.ts`).** Decided with the owner: every commit must pass the project's lint, format, and commit-message checks, so commits run the project's hooks, and the commit message is written by the agent (which follows the project's conventions from `AGENTS.md`). A task agent (builder, documenter) that changes files includes `commit_message` in its result. After the attempt passes its post guards, the engine calls `deps.commitAccepted` (spec 10) with that message as the last part of acceptance. If it returns `skipped` (no changes) the task is accepted with no commit. If it fails (`no_message`, `invalid_message`, or `commit_failed` from a hook or git), the attempt fails and the helper's feedback, including any hook output, goes to the next attempt as `feedback`; the changes stay in the worktree for the agent to fix. On success the commit SHA is recorded in the task's step finished event. The spec file is committed earlier, by the plan step (spec 11), so it is not part of the first task's commit. Identity is the fixed `Argonyx` identity with signing disabled (spec 10).

**Replan (`replan.ts`).** Triggers: a task exhausts its attempts (or its review iterations), or a task result or a review returns `replan`. If `replans < max_replans` (default 2, lowered by the step's `max_replans`): discard the failed task's uncommitted changes (`git reset --hard` to the last checkpoint and `git clean -fd`), then call `runPlanRound` (spec 11) with `previous_plan`, `previous_spec`, `completedTasks` (their final definitions and stored artifacts), and `evidence` (the failing task id, its attempt history, guard verdicts, the last diff summary, and any review findings, all stored payloads passed by reference). The revised plan must pass every plan rule plus a new rule, `completed_tasks_preserved`: every completed task appears in the revision with identical `id`, `agent`, `description`, `dependencies`, `acceptance_criteria`, and `scope`, and a revision must differ from the previous plan (`replan_not_noop`). The revision is stored with `recordPlanRevision` (reason `replan:<task id>`), the spec file is rewritten, `replans` increments, and execution continues with the remaining tasks of the new plan in order. The replan's rounds use a fresh `max_rounds`. When `replans` has reached the limit, apply the step's `on_exhausted`.

**Bounds and resume (`bounds`).** The step's `on_exhausted` is `fail` or a named punch-out. `fail` ends the run `failed` with the failing task's step as the origin. A punch-out pauses with `resume: { kind: "retry", budgetKey: <execute step id> }`; on approval, spec 09 records `budget_granted`, and this handler treats it as one fresh attempt budget for the failing task and a reset of `replans`. The step result is `{ status: "ok", completed: [ids], replans, revisions }`.

**Counters.** Attempts per task, review iterations per task, and `replans` are derived from store events since the last `budget_granted` for the key, so a restart after a pause continues with the right numbers (spec 09).

## 6. Relevant Files

`packages/argonyx/src/plan/{execute.ts,order.ts,policies.ts,checkpoint.ts,replan.ts}`, `packages/argonyx/src/plan/rules.ts` (add the two rules), `packages/argonyx/test/plan/execute/**` (scripted agents on the spec 02 fake provider, a temporary git repository), `docs/engine.md` (add an execute_plan section).

## 7. Step-by-step breakdown

1. Implement ordering with tests (ties, cycles rejected earlier by rules, completed tasks skipped).
2. Implement policy resolution.
3. Implement the task runner for the simple case (one task, one attempt, accepted).
4. Add attempts, feedback, and the diagnostic step.
5. Add the review loop.
6. Add checkpoints.
7. Add replan with the new rules.
8. Add bounds, `on_exhausted`, and resume grants.
9. Write the end-to-end tests and docs.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: ordering-and-policies
    agent: builder
    description: Implement orderTasks and policy resolution with step-level overriding workflow-level policies.
    dependencies: []
    acceptance_criteria:
      - The same plan always yields the same order with ties broken by plan position
      - Completed tasks are skipped
      - A step-level policy for an agent overrides the workflow-level one and defaults apply when neither exists
    scope:
      - packages/argonyx/src/plan/order.ts
      - packages/argonyx/src/plan/policies.ts
      - packages/argonyx/test/plan/execute
  - id: task-runner
    agent: builder
    description: Implement the task runner with inputs by reference, the acceptance rule, feedback between attempts, and per-task step paths and tool policy.
    dependencies: [ordering-and-policies]
    acceptance_criteria:
      - A task receives its description, criteria, scope, the spec, and each dependency's exact stored artifact
      - A task result with status replan triggers a replan with its artifact as evidence and does not count as a failed attempt
      - A failing status or a guard retry produces another attempt with the reasons as feedback until max_attempts
      - A task whose attempts are exhausted is reported as exhausted with its history
      - Each task runs in a fresh agent session
    scope:
      - packages/argonyx/src/plan/execute.ts
      - packages/argonyx/test/plan/execute
  - id: diagnostic-and-review
    agent: builder
    description: Implement the diagnostic step before the final attempt and the review loop with pass, fail, and replan statuses.
    dependencies: [task-runner]
    acceptance_criteria:
      - The diagnostic runs only before the final attempt and its output reaches that attempt as the diagnosis input
      - A review fail returns findings to the builder and counts against review max_iterations, not max_attempts
      - A review replan triggers a replan with the findings as evidence
    scope:
      - packages/argonyx/src/plan
      - packages/argonyx/test/plan/execute
  - id: checkpoints
    agent: builder
    description: Implement the post-acceptance commit of each task through deps.commitAccepted with hook feedback.
    dependencies: [task-runner]
    acceptance_criteria:
      - An accepted task with changes creates one commit using the agent's commit_message and its SHA is recorded on the step event
      - A task with no changes creates no commit and a result with changes but no commit_message fails the attempt with feedback to supply one
      - A failing pre-commit or commit-msg hook fails the attempt, the hook output reaches the next attempt as feedback, and the changes remain in the worktree
      - Commits never use --no-verify
    scope:
      - packages/argonyx/src/plan/checkpoint.ts
      - packages/argonyx/test/plan/execute
  - id: replan
    agent: builder
    description: Implement replan triggers, discarding partial changes, the completed_tasks_preserved and replan_not_noop rules, revision storage, and continuation.
    dependencies: [diagnostic-and-review, checkpoints]
    acceptance_criteria:
      - Exhausting a task triggers runPlanRound with the evidence passed by reference
      - A revision that alters a completed task or equals the previous plan is rejected by the rules and returned to the planner
      - An accepted revision is recorded, the spec file is rewritten, and only the remaining tasks run
      - The failed task's uncommitted changes are discarded before the replan and committed work is kept
    scope:
      - packages/argonyx/src/plan
      - packages/argonyx/test/plan/execute
  - id: bounds-and-resume
    agent: builder
    description: Implement max_replans, on_exhausted, resume budget grants for execute_plan, and the step result.
    dependencies: [replan]
    acceptance_criteria:
      - Reaching max_replans applies on_exhausted; fail ends the run with the failing task as origin
      - Every exhausted attempt budget, review iteration budget, and replan budget emits a limit notice (spec 09) naming the limit, value, and source
      - A punch-out resume gives the failing task a fresh attempt budget and resets the replan counter, recorded as budget_granted
      - Counters survive a pause and resume
    scope:
      - packages/argonyx/src/plan
      - packages/argonyx/test/plan/execute
  - id: e2e-and-docs
    agent: documenter
    description: Write end-to-end tests with scripted agents over a temporary repository and add the execute_plan section to docs/engine.md.
    dependencies: [bounds-and-resume]
    acceptance_criteria:
      - A scripted run covers a three-task plan with a dependency, one retry, one review loop, and one replan
      - The documentation states the acceptance rule, the checkpoint behavior, and the replan bounds
    scope:
      - packages/argonyx/test
      - docs/engine.md
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [e2e-and-docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26 on all three operating systems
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

Advances S4.1 (a plan-driven multi-agent workflow with documented handoffs and replans recorded) and S4.2 (post guards, gates, and reviewers sit between tasks). It does not provide adversarial review beyond a configured reviewer.

## 11. Risks and notes

- Discarding partial work at a replan is the only place the engine deletes uncommitted changes; the audit trail keeps the diff summary and the guard evidence.
- A `done` status from a builder is not trusted over gates; the post guards and gates decide.
- Checkpoint commits make the run branch noisy; the PR is squash-merged, so the history is not kept.
