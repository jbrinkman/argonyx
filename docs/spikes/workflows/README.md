# Workflow spikes: three workflows against the current specs

Status: spike. Nothing here has been run, validated by `argonyx validate`, or implemented. These are design documents written against specs 04 and 08 to 17, the maturity model (`docs/maturity-model/`), and the ticket map. Their purpose is to find where the specs and engine design get in the way.

| # | Workflow | Doc | Fits the current engine? |
|---|---|---|---|
| 1 | `requirements-gathering` (interactive Q&A, then size and create issues) | [01-requirements-gathering.md](01-requirements-gathering.md) | Partly. The interview loop is expressible. Carrying the conversation and creating a variable number of issues are not. |
| 2 | `issue-to-pr-guarded` (plan, execute the plan, adversarial QA, deliver a PR) | [02-issue-to-pr-guarded.md](02-issue-to-pr-guarded.md) | Mostly. It is spec 16's `issue-to-pr` plus adversarial review. Two real gaps: no diff for agents and no plan import, plus the validator `replan` hole (RS-23). |
| 3 | `pr-triage` (review a new PR, or fix review comments) | [03-pr-triage.md](03-pr-triage.md) | No. It needs PR-side interfaces and actions that no spec defines, and for third-party PRs it runs into untrusted-worktree problems (RS-25). The step graph itself is expressible. |

## How to read these documents

- Every workflow doc has: purpose and stage mapping, agents (tools, result schema, prompt outline in role/task/context/constraints form, eval criteria), the workflow YAML, handoffs and branching, guards and punch-outs, and the rough spots it hit.
- YAML lines tagged `# GAP RS-n` do not fit the current specs (an action, a step input, or a behavior that does not exist). Everything untagged follows the schemas in spec 04 and the examples in spec 16.
- Rough spots are numbered once, below, and referenced from the workflow docs as `RS-n`.
- Agent names that already exist in spec 16 (`architect`, `builder`, `validator`, `documenter`, `intake`) are reused unchanged.
- Tier names are the two in spec 16 D5, `reasoning` and `build`, so no new profile mapping is needed.

## Assumptions

- A1. A run is always keyed to a tracker issue (spec 13: one active run per issue, every PR references an issue). Workflow 1 starts from a "seed" issue. Workflow 3 assumes the future PR watcher creates or links a tracker issue per PR and puts the PR description and review comments in the run input. Neither is stated in a spec.
- A2. The file provider and the `gh` provider both implement `IssueSource` and `CodeHost` as in specs 05 to 07. Nothing here depends on a provider-specific feature.
- A3. Stage 5 is aspirational (`docs/maturity-model/README.md`). It is noted where a design choice helps it, and nothing is blocked on it.

## Rough-spot catalogue

Severity: **Blocker** means the workflow cannot do what was asked without an engine or spec change. **Major** means a workaround exists but it is awkward or loses a guarantee. **Minor** means friction or an ambiguity to settle.

| ID | Rough spot | Where in the specs | Hit by | Severity |
|---|---|---|---|---|
| RS-1 | Runs start only from a tracker issue that carries the trigger marker and a matching route. There is no ad-hoc or interactive start. | 13 D3, 14 D9 and D10 | 1, 3 | Major |
| RS-2 | A human talks to a run only at a punch-out, asynchronously, through tracker comments. The reply signal is removing `needs-human`. There is no live conversation, and spec 14 lists the TUI as a non-goal. A reply with no comment still resumes the run and burns a loop iteration. | 09 D4, 13 `resume`, 14 D9 and non-goals | 1 | Major |
| RS-3 | Engine-authored comments (any ending in an `argonyx-run:` line) are excluded from the run input and from `resolution.comments`. An agent therefore never sees its own earlier questions, only the human's replies. The interview transcript is half missing. | 13 `buildRunInput` and `resume`, 15 comment table | 1 | Blocker for multi-turn |
| RS-4 | There is no defined way to carry text between loop iterations. Conditions may reference only earlier steps (04 rule 6). Spec 09 says a step's latest iteration is visible to steps outside the loop, and is silent on a step reading its own previous iteration or a later step in the body. A reference to a step that was skipped or has not run yet is also unspecified. Loops that converge work only when the state is in the worktree (build, validate, fix), not when it is a text artifact (draft, critique, redraft). | 04 rule 6, 09 Loops, 09 Agent step (b) | 1, 3 | Major |
| RS-5 | `post_comment` cannot publish agent output. Kinds are fixed, `text` is a literal written in the workflow, and spec 15 does not say which step feeds `intake_questions` or `plan_summary`. A reviewer's findings or an interviewer's questions have no path to the tracker. | 15 comment table | 1, 3 | Blocker for 3, Major for 1 |
| RS-6 | `create_issues` reads only a plan step's `follow_ups`. No action creates issues from an agent step's result. `update_issue` can rewrite exactly one issue (the run's own), and it does not touch labels, so the rewritten issue has no `epic:` label. | 15 R5, R5b | 1 | Blocker for multi-issue |
| RS-7 | A guard verdict is `pass`, `retry`, `fail` or `punch_out`. It cannot route to a different branch, so "this draft is too big for one issue" cannot become "split it". The `issue_body` guard is specified for an intake `artifact` and for plan `follow_ups` (spec 11), and it is unspecified for `follow_ups` on a non-plan agent step. The `issue_standard` check inspects only the run input, never an agent's output. | 09 D2, 10, 11 R3, 04 known names | 1 | Major |
| RS-8 | The condition language is one `==` or `!=` comparison. There is no `and`, `or` or `in`. A skipped step makes both operators false, so `!=` cannot serve as an else. There is no `if` block or `switch` (04 non-goal). Consequences: one `if` copied onto every step of a branch, duplicate steps for multi-valued branches, folded enums, and a loop `until` that cannot require two things at once. | 04 D8, `conditions.ts` | 1, 2, 3 | Major |
| RS-9 | Loop and step budgets. `max_iterations` defaults to 3 with a ceiling of 5, and `max_step_executions` defaults to 200 with a ceiling of 500. A workflow may only lower them. An interview turn is one iteration, so a long session depends on a human granting fresh budgets at the `on_exhausted` punch-out. | 08 D12 and D14 | 1 | Minor |
| RS-10 | A punch-out is binary. Approval continues, and rejection ends the run `failed`. "Approve with changes" exists only as comments appended to the run input. The decision is not a result field, so no condition can branch on it, and there is no deterministic "re-plan with my feedback" path. | 09 D4 and `resumeRun` | 2, 3 | Major |
| RS-11 | `execute_plan` must name an earlier `plan` step in the same workflow. There is no step that imports a plan from an existing spec (although vibe specs already carry an `argonyx-plan` block) and no handoff from one workflow to another. A route is fixed at admission. | 04 rules 5 and 9, 11 D1, 14 D10 | 2 | Major |
| RS-12 | No workflow composition. A shared prelude (the intake loop) must be copied into every workflow that wants it, and forks copy too. | 04 D9 | 2 | Minor |
| RS-13 | Scope coverage is computed from the standard issue's acceptance criteria, scope entries and constraints (ids AC, SC, CN). Input that is not a standard issue, such as review comments, cannot feed coverage unless it is first rewritten into an issue body. | 11 R5, 16 architect task 4 | 3 | Major |
| RS-14 | The engine never executes `Verify:` lines (16 D12). Traceability from acceptance criterion to test depends on the builder's honesty, and the only deterministic check is the project's own gates. There is no guard that a criterion maps to a test. | 16 D12, 10 D7 | 2, 3 | Major |
| RS-15 | `CodeHost` has `findPullRequest(branch)`, `openPullRequest`, `defaultBranch`, `closingReference`. It cannot list PRs, read a diff, read review threads, post a review, reply to or resolve a thread, or check out a PR head. The watcher polls issues only. A run's branch is created from the default branch with an `argonyx/` name, and `commit_and_push` pushes that branch. | 05, 13 D2, 14 D1, 15 D5 | 3 | Blocker |
| RS-16 | Reviewing a PR means executing its code through the gates, in the user's environment. The sandbox spec is a draft with no decisions made. For third-party PRs this is the largest open risk. | 10 D6, 17 | 3 | Blocker for untrusted PRs |
| RS-17 | No fan-out and no parallel steps. A variable number of items (review comments, issues, reviewers) must be handled inside one agent step or one plan, and independent reviewers run one after another. | 04 D7, 12 D7 | 1, 3 | Minor |
| RS-18 | Stage 3 and 4 evidence is not produced by the workflow layer. No evals ship (16 D3), so "every agent passes 95%" cannot be met by the MVP library. Spec 09 does not test bypass attempts, and punch-outs that were never bypass-tested do not qualify (Stage 4 section 3). I found no spec 13 to 16 mechanism that records the human verdict (`accepted` or `needed_rework`) the Stage 4 end-to-end number depends on. | 03 map, 09 closing, 16 D3, stage-4 | 1, 2, 3 | Major |
| RS-19 | Agent steps have no engine-supplied diff input. `${{ run.input }}` and `${{ steps.<id>.artifact }}` are the only references. The spec 16 validator is told to read "the diff or files" with no shell, and only the `review` loop in spec 12 is handed a diff. Reviewers must infer changes from files or be given `bash`, which spec 16 D6 withholds on purpose. | 09 Agent step (b), 12 review loop, 16 validator | 2, 3 | Major |
| RS-20 | Marker ownership is ambiguous. Spec 13 D8 says the workflow's actions set `done`, spec 15 D5 says delivery sets it, and spec 16's `deliver` step does not. Idempotent keys (`marker:set:done`) make setting it twice safe, so the spikes set it explicitly. | 13 D8, 15 D5, 16 | 1, 2, 3 | Minor |
| RS-21 | The only `check` is `issue_standard`. Deterministic classification (what mode is this PR in) needs a model call. | 04 known names | 3 | Minor |
| RS-22 | Interview content lives in tracker comments. Redaction removes secrets only, so client-sensitive requirements text would sit in GitHub unless the file provider is used. Worth a documented warning before anyone runs workflow 1 against a client repository. | 15, 09 recording | 1 | Minor |
| RS-23 | The spec 16 validator can return `replan`, and nothing in the QA loop consumes it. Spec 12 handles `replan` only inside `execute_plan`, so a `replan` from `validate` leaves `fix` skipped and `until` false until the loop exhausts into `qa-failed`. | 12 D4, 16 workflow | 2, 3 | Major |
| RS-24 | A review is a statement about one commit, and nothing binds a published review to the head SHA it examined or checks that the head is unchanged before publishing. | none (new action needed) | 3 | Major |
| RS-25 | For a PR run the worktree is the PR head, so project-layer definitions (agents, workflow, prompts) and the worktree's `AGENTS.md` come from the PR author. Spec 13 D4 and spec 16 D7 are safe only when the worktree is branched from the default branch. | 13 D4, 04 D6, 16 D7 | 3 | Blocker for third-party PRs |

## What the specs do well for these workflows

- Branching on an agent's structured result works as designed (`if` and `until` on enum fields), and the validator proves the field exists before any run.
- The build, validate and fix loop over a worktree is a good fit for iterative convergence.
- `execute_plan` already supports a per-agent adversarial `review` policy (spec 12, statuses `pass`, `fail`, `replan`) and a bounded replan. Fresh context per agent session (spec 12 D2) satisfies Stage 5's "adversarial review in its own context" without extra work.
- Punch-outs reached through `on_exhausted` grant a fresh budget on approval, which is the right shape for "keep going" decisions.
- Gates come from the default branch, so a PR cannot weaken the checks that apply to it.

## Recommended next steps (for owner review)

1. **Decide RS-3 and RS-4 first.** They decide whether any multi-turn workflow is possible. Smallest fix: a run-input source for the full thread, such as `${{ run.thread }}`, that includes engine comments, plus a stated rule for referencing a prior iteration's artifact.
2. **Add two actions** (RS-5, RS-6): `post_comment: { from: <step id> }` and `create_issues: { from: <agent step id> }` reading a `follow_ups`-shaped result. Both stay inside the existing intent-row model.
3. **Widen conditions** (RS-8) to `and`, `or` and `in`, as discussed earlier, with a stated skipped-step rule. An `if` block (or `switch`) would remove the one-loop-with-one-iteration workaround used in workflow 3.
4. **Add `${{ run.diff }}`** (RS-19) as an engine-supplied, read-only input so reviewers can stay shell-less.
5. **Write the PR-side spec before the PR watcher** (RS-15, RS-16, RS-24, RS-25). It needs `CodeHost` extensions, PR-head worktrees with definitions and project context read from the default branch, review actions bound to a head SHA, and a decision on the sandbox.
6. **Put a decision on the human verdict and bypass tests** (RS-18) into the Stage 4 plan. They are not workflow features, but the workflows cannot certify without them.
