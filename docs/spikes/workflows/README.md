# Workflow spikes: three workflows against the current specs

Status: spike. Nothing here has been run, validated by `argonyx validate`, or implemented. These are design documents written against specs 04 and 08 to 17, the maturity model (`docs/maturity-model/`), the ticket map, and Kairon's interactive planner prompt. Their purpose is to find where the specs and engine design get in the way, and to collect the specs that must be written as a result.

| # | Workflow | Doc | Fits the current engine? |
|---|---|---|---|
| 1 | `requirements-gathering` (a live analyst session, then guards, an adversary, a sign-off, and issue creation) | [01-requirements-gathering.md](01-requirements-gathering.md) | No. It needs interactive agent steps (SN-1) and an action that creates an issue from an agent result (SN-2). The workflow itself is short because the discovery process lives in the planner's prompt. |
| 2 | `issue-to-pr-guarded` (plan, execute the plan, adversarial QA, deliver a PR) | [02-issue-to-pr-guarded.md](02-issue-to-pr-guarded.md) | Mostly. It is spec 16's `issue-to-pr` plus adversarial review, without spec 16's question-and-answer punch-outs. Real gaps: no diff for agents (SN-4), no terminal step with a reason (SN-13), no plan import (SN-5), and the validator `replan` hole (SN-11). |
| 3 | `pr-triage` (review a new PR, or fix review comments) | [03-pr-triage.md](03-pr-triage.md) | No. It needs PR-side interfaces and actions that no spec defines (SN-6) and, for third-party PRs, a sandbox decision (SN-7). The step graph itself is expressible. |

## How to read these documents

- Every workflow doc has: purpose and stage mapping, agents (tools, result schema, prompt outline in role/task/context/constraints form, eval criteria), the workflow YAML, handoffs and branching, guards and punch-outs, and the rough spots it hit.
- YAML lines tagged `# GAP` do not fit the current specs (an action, a step input, a step mode, or a behavior that does not exist). The tag names the rough spot (`RS-n`) and, where one exists, the spec need (`SN-n`). Everything untagged follows the schemas in spec 04 and the examples in spec 16.
- Rough spots (`RS-n`) are what went wrong. Spec needs (`SN-n`) are what to write about it. Both are numbered once, below.
- Agent names that already exist in spec 16 (`architect`, `builder`, `validator`, `documenter`, `intake`) are reused unchanged.
- Tier names are the two in spec 16 D5, `reasoning` and `build`, so no new profile mapping is needed.

## Assumptions

- A1. Most runs are keyed to a tracker issue (spec 13: one active run per issue, every PR references an issue). Workflow 1 is the exception: it is a session started by a person, with no origin issue (RS-27). Workflow 3 assumes the future PR watcher creates or links a tracker issue per PR and puts the PR description and review comments in the run input. Neither is stated in a spec.
- A2. The file provider and the `gh` provider both implement `IssueSource` and `CodeHost` as in specs 05 to 07. Nothing here depends on a provider-specific feature.
- A3. Stage 5 is aspirational (`docs/maturity-model/README.md`). It is noted where a design choice helps it, and nothing is blocked on it.

## Design rules

These come from the owner and apply to every workflow in the spikes.

- **D-1. Punch-outs are decision points, never a conversation.** A punch-out is where a workflow stops for a person's sign-off, and the person approves or rejects (Stage 4 section 3). It is not a way to ask questions and collect answers over several turns. Multi-turn interaction belongs in an interactive agent step (SN-1). When an automated run lacks information or needs a judgment call that a person must make in words, it ends with a distinct terminal reason (`needs_input`, `needs_decision`) and the engine posts what is missing. The person answers in the tracker and re-adds the trigger, which starts a new run with those comments in its input (spec 13 D9). Spec 16's `intake-needs-input` and `plan-needs-input` punch-outs break this rule (RS-29, SN-13).

- **D-2. Planning is what the architect does.** Planning means taking an issue, drafting a design, and producing the task list (the plan, with replanning). The discovery agent in workflow 1 is the **analyst**, the role a business analyst plays, so the two are never confused. Do not call discovery or requirements gathering "planning", and do not call the analyst a planner. Spec 11's `plan` step and its `planner:` key still mean the architect.

## Spec needs register

This is the running list of specs and spec amendments the spikes show to be needed. Add a row whenever a spike finds one. Keep each row to what could not be solved by writing a workflow, and say where it should land.

"Placement" says whether it is a new spec, an amendment to an existing one, or a decision to record. Priority is relative to getting the three workflows running: **P1** blocks a workflow, **P2** makes a workflow materially better or safer, **P3** is housekeeping.

| ID | Spec or amendment | Motivating rough spots | Workflows | Scope | Placement | Priority |
|---|---|---|---|---|---|---|
| SN-1 | **Interactive agent steps.** A step mode where a person converses with the agent in a live session. This is the only multi-turn mechanism (design rule D-1). | RS-1, RS-2, RS-27 | 1 | A human-input channel into the live Pi session (TUI or terminal prompt). Guard rejections delivered into the same session, not a fresh one. Timeouts that exclude human think time. The session transcript as a referenceable artifact. A session run with no origin issue (how it is keyed, how it reports completion and failure, `previous_run_id`). Slot accounting for a live session, since a paused run holds none (spec 13 D7). A cap on a runaway session (per-run cost budgets are not in the MVP). The crash rule (spec 02 D7: not resumable) and a hand-off for the finished document. Cancel by the person is a run cancel. | New spec. Touches 02 (runner hooks), 09 (step mode, guard retry), 13 (run origin, slots). Depends on the TUI. | P1 |
| SN-2 | **Agent-result actions.** Actions that publish or act on an agent's result. | RS-5, RS-6, RS-28 | 1, 3 | `post_comment: { from: <step id> }`, with a stated source for `intake_questions` and `plan_summary`. `create_issues: { from: <agent step id> }` for one issue or a batch, applying the `epic:` label. A way to set a marker on a created issue (`target`) so an analyst's "admit" answer can take effect. New comment kinds (`split_remainder`, review and skip texts). All through intent rows with canonical keys. | Amend spec 15 before it merges, or a follow-up spec 15b. | P1 |
| SN-3 | **Condition language v2.** | RS-8 | 2, 3 | `and`, `or`, `not`, `in [...]` over the existing comparisons, with the typed AST, depth cap and per-leaf validation described earlier. A stated skipped-step rule (a comparison on a step with no result is false, and `not` applies to the comparison's outcome). A `switch` over an enum. (An `if` block is SN-14.) | Amend specs 04 and 09 (`conditions.ts` is 68 lines; the validator and the interpreter are the consumers). | P2 |
| SN-4 | **Engine-supplied inputs.** More reference forms for named inputs. | RS-4, RS-19, RS-26 | 1, 2, 3 | `${{ run.diff }}` (read-only, from the base commit). A reference to a result field, not only an artifact. A stated rule for referencing a prior iteration of a step, a later step, or a skipped step. | Amend spec 09 (Agent step (b)) and spec 04 (reference validation). | P1 for `run.diff`, P2 for the rest |
| SN-5 | **Plan import and workflow handoff.** | RS-11 | 2 | A `plan` source that reads an approved spec file with its `argonyx-plan` block, so `execute_plan` can run a spec produced elsewhere. A rule linking an issue to a spec path. Possibly chained workflows. | New spec, or amend 11 and 12. Not needed if planning stays in the workflow (workflow 2's default). | P3 |
| SN-6 | **PR triage platform.** | RS-13, RS-15, RS-24, RS-25 | 3 | `CodeHost` extensions (list PRs, read a diff, read review threads, post a review, reply to a thread, check out a head). A PR watcher. A PR-head worktree whose definitions, project context and settings still come from the default branch. Review and reply actions bound to a head SHA, with a freshness check before publishing. Requirement ids that do not depend on a standard issue body. | New spec (before the PR watcher). Second implementation per the interface rule: `gh` plus a local fake host that is not only a test double. | P1 for workflow 3 |
| SN-7 | **Sandbox decisions.** | RS-16 | 3 | The existing draft spec 17 needs its open questions decided before PR triage runs untrusted code. | Existing draft (`vibe-arg-17-sandbox`). | P1 for third-party PRs |
| SN-8 | **Punch-out decisions as results.** | RS-10 | 2, 3 | A punch-out records a decision (`approved`, `changes_requested`) that conditions can read, plus a re-plan with the human's feedback path. | Amend specs 09 and 13. | P2 |
| SN-9 | **Stage 3 and 4 evidence tooling.** | RS-18 | 1, 2, 3 | The eval runner and result storage (spec 03 holds the tables), including a scripted-user harness for interactive prompts. A punch-out bypass test suite (Stage 4 section 3). A recorded human verdict (`accepted`, `needed_rework`) for the end-to-end success rate. | New spec or specs. The map already holds the Stage 3 and 4 fog until the MVP runs. | P2, but required for certification |
| SN-10 | **Workflow composition.** | RS-12 | 2 | Include or reuse a shared group of steps, such as the intake prelude, without copying. | Later. | P3 |
| SN-11 | **QA-loop `replan` handling.** | RS-23 | 2, 3 | Decide what a `replan` from the QA validator does: re-enter planning, or end the loop. Spec 12 handles `replan` only inside `execute_plan`. Spec 16's own workflow has the same hole. | Amend specs 12 and 16. | P2 |
| SN-12 | **Hooks and sentinel files.** | RS-14 | 2, 3 | Stage 4 section 2 asks for hooks and sentinel files as deterministic runtime checks. Spec 10 lists them as a non-goal. Needed for a deterministic acceptance-to-test traceability check, since `Verify:` lines are never run by the engine. | New spec (spec 10 follow-up). | P2, required for certification |
| SN-13 | **Ending a run with a reason, and blocked-input handling.** | RS-29 | 2, 3 | A terminal `fail` (or `end`) step with a reason, so a workflow can stop deliberately. Distinct terminal reasons (`needs_input`, `needs_decision`) that are reported separately and not counted as failures in the Stage 4 end-to-end rate. The engine posts the missing information as the run's last comment. Re-triggering starts a new run that carries the answers (spec 13 D9 already allows this). Replace spec 16's `intake-needs-input` and `plan-needs-input` punch-outs with it. | Amend specs 09, 13, 15 and 16. | P2 |
| SN-14 | **Step groups.** A `group` step: a name, an optional `if`, and a list of steps, run once. | RS-30 | 2, 3 | Schema and validator changes in spec 04 (id and group-name uniqueness, nesting, the visibility rule: a step inside a group counts as earlier than the steps after the group, as for loops). Interpreter changes in spec 09 (paths such as `build/execute` and `verify/qa/2/validate`, the step cap counts inner steps, pause and resume continue at the same nesting as for loops, a skipped group skips its steps). Per-phase roll-up of cost, time and failure origin for Stage 4 (S4.5). Not a job: no parallelism, no `needs`. Out of the first cut: group-level guards and limits. | Amend specs 04 and 09. | P2 |

### Clarifications needed in existing specs

These need an answer, not a feature. Each is a place where the specs are silent or disagree and a workflow author has to guess.

| # | Question | Specs | Spike |
|---|---|---|---|
| C-1 | Which step does `post_comment` read for `intake_questions` and `plan_summary`? | 15 | 1, 2 |
| C-2 | Does the `issue_body` guard validate `follow_ups` on a non-plan agent step, or only an intake `artifact` and plan `follow_ups`? | 11 R3, 15 D3 | 1, 3 |
| C-3 | What does a condition on a skipped step return? The implemented behavior is false for both `==` and `!=`; spec 04 does not state it. | 04 | 3 |
| C-4 | What does a named input reference to a skipped or not-yet-run step do? The implementation I glanced at fails the step; the spec is silent. | 09 | 1, 3 |
| C-5 | Who sets `done`: the workflow's actions (13 D8), the delivery actions (15 D5), or the manager? Spec 16's `deliver` step does not. | 13, 15, 16 | 1, 2, 3 |
| C-6 | May a step in a loop body read its own previous iteration, or a later step in the body? | 04 rule 6, 09 Loops | 1 |

## Rough-spot catalogue

Severity: **Blocker** means the workflow cannot do what was asked without an engine or spec change. **Major** means a workaround exists but it is awkward or loses a guarantee. **Minor** means friction or an ambiguity to settle.

"Hit by" lists the workflows that still hit it in their current design. A row marked "none now" was hit by an earlier draft and is kept so the reasoning is not lost.

| ID | Rough spot | Where in the specs | Hit by | Severity | Spec need |
|---|---|---|---|---|---|
| RS-1 | Runs start only from a tracker issue that carries the trigger marker and a matching route. There is no start from a person's terminal. | 13 D3, 14 D9 and D10 | 1 (needs a session start), 3 | Major | SN-1 |
| RS-2 | A person can talk to a run only at a punch-out, through tracker comments, with `needs-human` removal as the reply signal. By design this is not a conversation channel (D-1) and is not to be improved into one. Live conversation is the job of an interactive agent step. A reply with no comment still resumes the run and burns a loop iteration, which is one more reason to keep it out of conversations. | 09 D4, 13 `resume`, 14 D9 and non-goals | none now | Minor | SN-1 |
| RS-3 | Engine-authored comments (any ending in an `argonyx-run:` line) are excluded from the run input and from `resolution.comments`, so an agent in a resumed run never sees its own earlier questions. By design: a punch-out is not a conversation (D-1), and a live session keeps its own transcript. No spec need. | 13 `buildRunInput` and `resume`, 15 comment table | none now | Minor | none (by design) |
| RS-4 | There is no defined way to carry text between loop iterations. Conditions may reference only earlier steps (04 rule 6), and spec 09 is silent on a step reading its own previous iteration or a later step. Loops that converge work only when the state is in the worktree (build, validate, fix), not when it is a text artifact. | 04 rule 6, 09 Loops, 09 Agent step (b) | 1 (a critic cannot send a draft back to the analyst) | Major | SN-4, C-6 |
| RS-5 | `post_comment` cannot publish agent output. Kinds are fixed, `text` is a literal written in the workflow, and spec 15 does not say which step feeds `intake_questions` or `plan_summary`. A reviewer's findings or an analyst's split remainder have no path to the tracker. | 15 comment table | 1, 3 | Blocker for 3, Major for 1 | SN-2, C-1 |
| RS-6 | `create_issues` reads only a plan step's `follow_ups`. No action creates an issue from an agent step's result. The analyst's single approved issue has no path to the tracker. | 15 R5 | 1 | Blocker | SN-2 |
| RS-7 | A guard verdict is `pass`, `retry`, `fail` or `punch_out`. It cannot route to a different branch. The `issue_body` guard is specified for an intake `artifact` and plan `follow_ups`, and the `issue_standard` check inspects only the run input. | 09 D2, 10, 11 R3, 04 known names | none now | Minor | C-2 |
| RS-8 | The condition language is one `==` or `!=` comparison. There is no `and`, `or` or `in`, and no `switch` (04 non-goal); `if` blocks are RS-30. A skipped step makes both operators false, which the spec does not state. Consequences: duplicate steps for multi-valued branches, folded enums, and a loop `until` that cannot require two things at once. | 04 D8, `conditions.ts` | 2, 3 | Major | SN-3, C-3 |
| RS-9 | Loop and step budgets. `max_iterations` defaults to 3 with a ceiling of 5. An interview encoded as a loop would run out of turns. A live session has no iteration count. | 08 D12 and D14 | none now | Minor | none |
| RS-10 | A punch-out is binary. Approval continues, and rejection ends the run `failed`. "Approve with changes" exists only as comments appended to the run input. The decision is not a result field, so no condition can branch on it, and there is no deterministic "re-plan with my feedback" path. | 09 D4 and `resumeRun` | 2, 3 | Major | SN-8 |
| RS-11 | `execute_plan` must name an earlier `plan` step in the same workflow. There is no step that imports a plan from an existing spec (although vibe specs already carry an `argonyx-plan` block) and no handoff from one workflow to another. A route is fixed at admission. | 04 rules 5 and 9, 11 D1, 14 D10 | 2 | Major | SN-5 |
| RS-12 | No workflow composition. A shared prelude (the intake loop) must be copied into every workflow that wants it, and forks copy too. | 04 D9 | 2 | Minor | SN-10 |
| RS-13 | Scope coverage is computed from the standard issue's acceptance criteria, scope entries and constraints (ids AC, SC, CN). Input that is not a standard issue, such as review comments, cannot feed coverage unless it is first rewritten into an issue body. | 11 R5, 16 architect task 4 | 3 | Major | SN-6 |
| RS-14 | The engine never executes `Verify:` lines (16 D12). Traceability from acceptance criterion to test depends on the builder's honesty, and the only deterministic check is the project's own gates. There is no guard that a criterion maps to a test. | 16 D12, 10 D7 | 2, 3 | Major | SN-12 |
| RS-15 | `CodeHost` has `findPullRequest(branch)`, `openPullRequest`, `defaultBranch`, `closingReference`. It cannot list PRs, read a diff, read review threads, post a review, reply to or resolve a thread, or check out a PR head. The watcher polls issues only. A run's branch is created from the default branch with an `argonyx/` name, and `commit_and_push` pushes that branch. | 05, 13 D2, 14 D1, 15 D5 | 3 | Blocker | SN-6 |
| RS-16 | Reviewing a PR means executing its code through the gates, in the user's environment. The sandbox spec is a draft with no decisions made. For third-party PRs this is the largest open risk. | 10 D6, 17 | 3 | Blocker for untrusted PRs | SN-7 |
| RS-17 | No fan-out and no parallel steps. A variable number of items (review comments, reviewers) must be handled inside one agent step or one plan, and independent reviewers run one after another. | 04 D7, 12 D7 | 3 | Minor | none (accepted limit) |
| RS-18 | Stage 3 and 4 evidence is not produced by the workflow layer. No evals ship (16 D3), so "every agent passes 95%" cannot be met by the MVP library. Spec 09 does not test bypass attempts, and punch-outs that were never bypass-tested do not qualify (Stage 4 section 3). I found no spec 13 to 16 mechanism that records the human verdict (`accepted` or `needed_rework`) the Stage 4 end-to-end number depends on. | 03 map, 09 closing, 16 D3, stage-4 | 1, 2, 3 | Major | SN-9 |
| RS-19 | Agent steps have no engine-supplied diff input. `${{ run.input }}` and `${{ steps.<id>.artifact }}` are the only references. The spec 16 validator is told to read "the diff or files" with no shell, and only the `review` loop in spec 12 is handed a diff. Reviewers must infer changes from files or be given `bash`, which spec 16 D6 withholds on purpose. | 09 Agent step (b), 12 review loop, 16 validator | 2, 3 | Major | SN-4 |
| RS-20 | Marker ownership is ambiguous. Spec 13 D8 says the workflow's actions set `done`, spec 15 D5 says delivery sets it, and spec 16's `deliver` step does not. Idempotent keys make setting it twice safe, so the spikes set it explicitly where there is a run issue. | 13 D8, 15 D5, 16 | 2, 3 | Minor | C-5 |
| RS-21 | The only `check` is `issue_standard`. Deterministic classification (what mode is this PR in) needs a model call. | 04 known names | 3 | Minor | none |
| RS-22 | Client-sensitive requirements text. A live session keeps the conversation in the local session record and the audit store, but the final issue body lands in the tracker. Worth a documented warning for client repositories, and a reminder that redaction removes secrets only. | 15, 09 recording | 1 | Minor | none (documentation) |
| RS-23 | The spec 16 validator can return `replan`, and nothing in the QA loop consumes it. Spec 12 handles `replan` only inside `execute_plan`, so a `replan` from `validate` leaves `fix` skipped and `until` false until the loop exhausts into `qa-failed`. | 12 D4, 16 workflow | 2, 3 | Major | SN-11 |
| RS-24 | A review is a statement about one commit, and nothing binds a published review to the head SHA it examined or checks that the head is unchanged before publishing. | none (new action needed) | 3 | Major | SN-6 |
| RS-25 | For a PR run the worktree is the PR head, so project-layer definitions (agents, workflow, prompts) and the worktree's `AGENTS.md` come from the PR author. Spec 13 D4 and spec 16 D7 are safe only when the worktree is branched from the default branch. | 13 D4, 04 D6, 16 D7 | 3 | Blocker for third-party PRs | SN-6 |
| RS-26 | Named inputs can reference only a step's artifact or the run input. They cannot reference a result field or a session transcript. A critic that needs the analyst's coverage record or the interview transcript has no way to receive it. | 09 Agent step (b) | 1 | Major | SN-1, SN-4 |
| RS-27 | Runs without an origin issue. One active run per issue, the failure comment, the `done` and `failed` markers, and `previous_run_id` all assume a tracker issue. A session run has none until it creates one. | 13 D3, D8 and D9, 15 | 1 | Major | SN-1 |
| RS-28 | `set_marker` and `clear_marker` act only on the run's own issue. An analyst's answer to "mark this for the engine to pick up?" needs the marker set on the issue the run just created. | 15 R1 | 1 | Major | SN-2 |
| RS-29 | A workflow cannot end a run on purpose. The only way to stop is to fail a step. Spec 16's `issue-to-pr` works around this by pausing at `intake-needs-input` and `plan-needs-input` so a person can answer in comments, which is a conversation through a punch-out (D-1). An automated run that lacks information should end with a distinct reason and re-enter as a new run. | 09 (step kinds), 13 D9, 16 workflow | 2, 3 | Major | SN-13 |
| RS-30 | No grouping construct. `loop` is the only container, so phases exist only as comments, a skipped branch needs its condition copied onto every step (a correctness risk when one copy is edited), and a failure path is a flat step id. Using a one-iteration `loop` as an `if` block means inventing an `until` and an `on_exhausted`. | 04 D7 and non-goals (`switch`), 09 step paths | 2, 3 | Minor | SN-14 |

## What the specs do well for these workflows

- Branching on an agent's structured result works as designed (`if` and `until` on enum and boolean fields), and the validator proves the field exists before any run.
- The build, validate and fix loop over a worktree is a good fit for iterative convergence.
- `execute_plan` already supports a per-agent adversarial `review` policy (spec 12, statuses `pass`, `fail`, `replan`) and a bounded replan. Fresh context per agent session (spec 12 D2) satisfies Stage 5's "adversarial review in its own context" without extra work.
- Punch-outs reached through `on_exhausted` grant a fresh budget on approval, which is the right shape for "keep going" decisions.
- Gates come from the default branch, so a PR cannot weaken the checks that apply to it.
- The layered definitions model suits Kairon's split of a shared skill and a project-specific skill, so the analyst prompt carries over with little change.
- Putting the discovery process in an agent prompt instead of the workflow (workflow 1) shortens the workflow to the decisions the engine can enforce, and removes three rough spots at once.

## Recommended next steps (for owner review)

1. **Write SN-1 (interactive agent steps) first.** Workflow 1 depends on it, and the choices in it (human-input channel, guard rejection into the live session, run without an origin issue) touch specs 02, 09 and 13, which are already merged.
2. **Amend spec 15 for SN-2 before it merges.** It is the one in progress, and the actions are small: `post_comment { from }`, `create_issues { from: <agent step> }` with an epic label, and a marker `target`.
3. **Add `${{ run.diff }}` from SN-4.** It is a small, self-contained change that unblocks reviewers in workflows 2 and 3 without giving them a shell.
4. **Settle SN-13 with spec 16.** Spec 16 is a draft awaiting owner review, so the Q&A punch-outs can be replaced now, before the built-in workflow is implemented.
5. **Add SN-14 (step groups) to the spec 04 and 09 amendments.** It is the smallest of the control-flow changes and improves readability and the audit trail at once.
6. **Answer the clarifications (C-1 to C-6).** Each is a one-line decision that stops a workflow author guessing.
7. **Decide SN-3 (conditions) and SN-8 (punch-out decisions) together.** They both change how a workflow branches, and both touch specs 04 and 09.
8. **Write the PR-side spec (SN-6) and settle the sandbox (SN-7) before building the PR watcher.**
9. **Put SN-9 and SN-12 into the Stage 3 and 4 plan.** They are not workflow features, but the workflows cannot certify without them.
