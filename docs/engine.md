# Engine

The engine (`packages/argonyx/src/engine`) runs one validated `WorkflowDef` for one run. It is a
deterministic interpreter. **There is no orchestrator**: no LLM decides what runs next, whether a
step passed, or when the run is done. Judgment lives in agents and reaches the engine only as the
fields of a validated result envelope, which `if` and `until` conditions compare against literals.

**There is no mid-run recovery.** Agent sessions are in memory and not resumable. A run lost to a
crash is closed `interrupted` by the run manager and re-admitted as a new run. The only resume is
`resumeRun`, for a run a human unpauses at a punch-out.

```ts
executeRun(deps, ctx): Promise<RunOutcome>
resumeRun(deps, ctx, { kind: "approved" | "rejected", actor?, comments? }): Promise<RunOutcome>
```

`RunOutcome` is `success`, `failed` (with `reason`, `originStepId`, and any limit `notices`),
`cancelled`, `paused` (with the punch-out, its message, and notices), or `error` (a refusal, for
example resuming a run that is not paused). Expected outcomes are values and are never thrown.
Exceptions are programmer or I/O errors and propagate to the run boundary (spec 13).

## Steps

Steps run top to bottom. There is no `goto`, no per-step `next`, and no parallel step. The only way
back is a bounded `loop`.

| Step | What the engine does |
|---|---|
| `agent` | Resolves the model, builds the task, runs the subagents runner, validates the envelope, applies guards, retries with feedback, optionally commits. |
| `check` | Runs a named deterministic check from `deps.checks`. Its `{ status, findings }` is the result; the findings text is the artifact. No model call. |
| `actions` | Runs named actions from `deps.actions`. An action's `inputPatch.body` replaces `ctx.input.body` for every later step and is recorded as an `issue_body_updated` run event. |
| `loop` | Runs its inner steps, then evaluates `until`. Bounded by `max_iterations`; `on_exhausted` is `fail` or a punch-out name. |
| `punch_out` | Pauses the run at a named, declared human decision point. |
| `plan`, `execute_plan` | Dispatched to a handler registered in `deps.handlers` (specs 11 and 12; see [execute_plan](#execute_plan)). A missing handler fails the run with `unsupported_step_kind:<kind>`. |

An `if` on any step skips it when false and records a `skipped` step event. An `if` may be a list of
conditions, which all must hold (AND). A condition on a step that has no result (for example one that was
itself skipped) is false for both `==` and `!=`. Inside a loop body, a condition may read a later step of
the same loop from the previous iteration; it is false on the first iteration.

Every step row has a `path`: `3` for a top-level step, and `3/qa/1/0` for the first inner step of
the first iteration of loop `qa` at index 3. The first failed step and its nesting are traceable
from the path, and a run's `originStepId` points at the first failed step.

### Agent step

1. The model is the agent's explicit `model`, else the active profile's model for its `tier`. An
   unmapped tier fails the step with a message naming the profile and the tier. A model outside a
   non-empty `allowed_models` fails the step before any runner call.
2. Inputs: `${{ steps.<id>.artifact }}` is the stored artifact text of an earlier step,
   `${{ run.input }}` is the run input, and any other text is a literal. Later steps receive the
   exact stored content.
3. The task is the run input first, wrapped as untrusted data, then each named input under its
   name (`task-prompt.ts`). Content that contains a delimiter line has it escaped with a `\` prefix.
   The prompt carries no engine secret and no instruction text; instructions live only in the agent
   definition.
4. Before every attempt a worktree snapshot is taken when `deps.snapshot` is set, and the pre
   guards run. Their `addInputs` are merged into the step's inputs. `gates: final` expands to the
   pre guard `gates_run:final` and the post guard `gates_verify:final`.
5. The runner is called with the worktree as `cwd`. Skills are written to a per-run temporary
   directory outside the worktree and removed when the step ends.
6. The envelope is stored as a payload, and so is an `artifact` string field. Post guards run. With
   `commit: true` and `deps.commitAccepted` set, the accepted changes are committed after the post
   guards pass, and the commit SHA is recorded on the step's finished event.
7. `invalid_result`, `timeout`, `error`, a `retry` verdict, and a failed commit are retryable
   failures. The reason is passed to the next attempt as a `feedback` input, up to `max_attempts`.
   Exhaustion fails the run (agent steps declare no `on_exhausted`). `aborted` ends the run
   `cancelled`.

Each attempt is its own step row with its attempt number, so retries count toward the step cap.

## Guards

A guard returns `pass`, `retry`, `fail`, or `punch_out` with a reason and optional evidence. Every
verdict is recorded with `recordGuardResult`, with the evidence stored as a payload. The first
verdict that is not `pass` decides.

- `retry` re-runs the step with the reason as feedback, within `max_attempts`.
- `fail` ends the run, with the step as the origin.
- `punch_out` must name a punch-out the workflow declares, or the run fails with
  `undeclared_punch_out:<name>`. It pauses the run as a retry position: approval re-runs the step
  with a fresh attempt budget.
- A guard the registry cannot resolve fails the run with `unknown_guard:<name>`.

Guards are engine code. Agent output cannot name, skip, or reorder them.

Definitions are also checked for patterns that weaken these guards, such as write tools without a post guard. See [workflow security rules](workflow-security.md).

## Punch-outs, pause, and resume

A `punch_out` step finishes with outcome `punched_out`, appends a `paused` run event, and returns
`paused`. The event's detail holds the resume position:

- `{ kind: "continue", path }` for a punch-out step. Approval continues at the step after it, at
  the same nesting. When it was the last step of a loop body, the loop's `until` is checked next.
- `{ kind: "retry", path, budgetKey }` for a punch-out reached through `on_exhausted` (a loop, a
  plan, or a guard `punch_out`). Approval re-enters the exhausted construct.

`resumeRun` rebuilds everything from the store (results, artifacts, counters, budget baselines,
and the position), so it works in a new process. It refuses a run that is not `paused` with an
`error` outcome.

- **Approved.** Appends `approved` (with the actor and comments) and `resumed`. The human's
  comments are appended to `ctx.input.comments`, so every later step sees them as untrusted run
  input. The run continues in the same worktree.
- **Budget grant.** For a `retry` position, approval appends `budget_granted` with the actor (the
  time is the row's timestamp) and the key. The exhausted step, loop, or plan gets exactly one fresh
  budget: its attempts and iterations are counted from the values at the grant. It can exhaust and
  pause again. Counters are otherwise never reset on resume, and `max_step_executions` is never
  reset.
- **Rejected.** Appends `rejected` and ends the run `failed` with reason `rejected`. The
  `on_failure` actions run.

## Limits and notices

`max_step_executions` counts every step execution of the run: each attempt, each inner step of a
loop, and the loop itself once. Skipped steps do not count. Exceeding it fails the run with
`step_cap_exceeded`. It never punches out.

Attempts and loop iterations are counted per step path, so a step inside a loop starts fresh in each
iteration. A step's timeout is its own `timeout_seconds`, else its agent's, else the default; a
workflow or project value can only lower it, and it never exceeds the ceiling.

Every limit that stops or delays work produces a notice (`notices.ts`). It names the limit, where it
was hit, its value, source and ceiling, the effect, and what to change. Each notice is:

1. recorded with `recordLimitEvent`, with the full text stored as a payload,
2. logged at WARN with the same text,
3. kept in the database for a status command or the TUI, and
4. carried on the `failed` or `paused` outcome as `notices`, for the tracker comment (specs 13, 15).

A notice is emitted when a budget is exhausted or a limit stops work, not on every retry within the
budget. `LIMIT_KEYS` is exhaustive, and a table-driven test fails if a key lacks a description.

## Cancellation

The `AbortSignal` is checked before each step and passed to the runner. On abort the step in
progress is finished with outcome `cancelled` and the run finishes `cancelled`. An `actions` step
also checks it before each action, so a cancel stops the later writes; the effects already made
keep their intents and results.

## Failure

A failing step ends the run `failed` with `originStepId` set to the first failed step. The
workflow's `on_failure.actions` then run best effort. Each receives the failure reason, the origin
step, and the notices, and their outcomes are recorded under a step with path `on_failure`. A failing
`on_failure` action does not stop the others.

## execute_plan

`execute_plan: <plan step id>` runs the validated plan's tasks one at a time, in dependency order
(ties keep the plan's order, so the same plan always runs in the same order). Each task goes to the
agent the planner assigned, in a fresh session. Its inputs are the exact stored content: `task`,
`acceptance_criteria` (numbered), `scope`, `spec`, and `upstream:<taskId>` for each dependency (that
task's artifact, or its result `summary` when it produced none). Step paths are
`<step path>/<taskId>/attempt<n>`; reviews and diagnostics are `review<n>` and `diagnostic<n>`.

**Policies.** A `policies` map gives per-agent execution policy: `max_attempts`, `guards.post`, an
optional `review: { agent, max_iterations }`, and an optional `diagnostic: { agent }`. The policy on
the `execute_plan` step for an agent replaces the workflow's policy for that agent as a whole;
without either, `max_attempts` comes from the resolved limit and the post guards are `[schema]`.
A policy value can only lower a limit. The `scope` guard receives the task's `scope` as `taskScope`,
and the tool policy is built per task from the same scope and the project's `protected_paths`.

**Acceptance.** An attempt is accepted when every post guard passes and the result `status` is not
`fail`, `failed`, `blocked`, or `error`. Guards and gates outrank the agent's own report. A result with status
`replan` is not a failure and uses no attempt: it triggers a replan with its `artifact` (or `summary`)
as evidence. A non-accepted attempt passes its reasons to the next attempt as `feedback`. If the
policy has a `diagnostic` agent, it runs read-only before the final attempt (only when an earlier
attempt failed) with the task, the feedback, and the diff against the last checkpoint, and its
`artifact` becomes the `diagnosis` input. If it has a `review` agent, the reviewer runs after the
guards pass: `pass` accepts, `fail` sends the findings back to the builder (counted against
`review.max_iterations`, not `max_attempts`), and `replan` triggers a replan. Exhausting the review
iterations exhausts the task.

**Checkpoints.** The last part of acceptance is the commit, through `deps.commitAccepted` with the
agent's `commit_message`: the project's hooks run, `--no-verify` is never used, and the identity is
the fixed `Argonyx` one. No changes means no commit. A missing message or a rejecting hook fails the
attempt, the hook output reaches the next attempt as `feedback`, and the changes stay in the
worktree. The commit SHA is recorded in the attempt's `finished` event.

**Replan and bounds.** When a task exhausts its attempts or review iterations, or an agent or reviewer
returns `replan`, and `replans < max_replans` (the resolved `max_replans`, default 2, which the step's
`max_replans` can lower), the engine discards the failed task's uncommitted changes (`git reset
--hard`, `git clean -fd`; the only place it deletes uncommitted work) and calls the planner again
with `previous_spec`, `previous_plan`, `completed_tasks`, and `evidence` (task, attempt history,
guard verdicts, diff summary, review findings). The revision must pass every plan rule plus
`completed_tasks_preserved` (completed tasks unchanged in every field) and `replan_not_noop` (the
tasks differ from the previous plan). It gets a fresh `max_rounds`, is stored as a plan revision
with reason `replan:<task id>`, and the spec file is rewritten and committed. Execution continues
with the remaining tasks, each with fresh attempt counters. Revisions are checked by the plan rules
only; the plan step's reviewers are not run again.

When replans run out, or a replan produces no acceptable revision, the step's `on_exhausted` applies:
`fail` (the default) ends the run `failed` with the failing task's last attempt as the origin; a
punch-out name pauses with `resume: { kind: "retry", budgetKey: <step path> }`. Approval gives the
failing task one fresh attempt budget (and review budget) and resets the replan counter. Every
exhausted attempt, review, and replan budget emits a limit notice. Counters are written to the store
when the step pauses, so a resume in a new process continues with the right numbers. The step result
is `{ status: "ok", completed: [ids], replans, revisions }`.

## Registries

`deps.guards`, `deps.handlers`, `deps.actions`, and `deps.checks` are registries with a `resolve`
method. Later specs fill them: guards (10), the `plan` and `execute_plan` handlers (11, 12), and the
engine actions (15). The test fakes live in `packages/argonyx/test/support/engine/`.

## Recording

`recordingHooks` turns Pi session events into rows: an `llm_calls` row per assistant message
(provider, model, prompt version, normalized usage), only the messages new since the previous call,
and a `tool_calls` row per tool execution. A denied tool call is recorded with its reason. The prompt
version covers the agent prompt plus tier, model, thinking, and tools. Everything passes through the
store's redaction before it is written.
