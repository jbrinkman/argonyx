# Production quality signal: '95 percent on real work' and 'needs manual correction'

Type: grilling
Status: closed
Claimed by: jbrinkman (session 2026-12-21)
Blocked by: eval-data-model

## Question

Stage 4 1.3 and 1.4 ask that every agent pass its quality bar on real work and need no regular manual correction. What in the run data measures that per agent? Candidates: first-pass guard and reviewer acceptance, replans attributed to a task, task retries, punch-outs and human edits after delivery. Decide the metric definitions and denominators, how an agent's production number relates to its eval score, what threshold applies, and which of these the engine already records. Use the Argonyx vocabulary in GLOSSARY.md (replan, punch-out, guard). Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).

## Resolution

Decided with the owner on 2026-12-21. Stage 4 1.3 and 1.4 are measured per agent from the run tables, at report time, with no new stored aggregate.

- **Unit.** One agent step in a run that finished `success`, `failed` or `cancelled` (`interrupted` runs, and a run cancelled by a human before the step ended, are excluded), keyed by `(agent, content_hash)`. An edit to the agent starts a fresh window. Skills have no steps of their own and are excluded.
- **First-pass acceptance.** A step is accepted when its first attempt ended with every post guard at `pass` and a valid result. The result's own `status` never decides acceptance, so a well-formed `blocked` (intake, architect) is accepted. A guard `retry`, `fail` or `punch_out`, a second attempt, or a malformed result is a miss. The architect's first pass is derived from plan rounds: any `round-2` architect step under a plan step means round 1 was rejected by the plan rules or a reviewer (step paths `<plan>/round-N/architect` and `round-N/review-i`; the spec pins the derivation).
- **Manual correction.** A punch-out a human resolved by rejecting, or a `needed_rework` human verdict, attributed to the agent step that produced the work under review (the last builder step for code, the architect for a plan punch-out). A human answering a punch-out's questions is a normal resolution, not correction. Replans are attributed to the architect only. Task retries and guard `retry` verdicts go to the agent of the step they ran on.
- **Two numbers, never blended.** First-pass acceptance at or above 95% (1.3). Correction rate at or below 5% of the agent's steps (1.4, "regular" meaning more than 1 step in 20). Neither replaces or raises the eval score, and neither changes the stored `eval_status`. A passing eval with a failing production number is flagged `eval does not predict production`, the cue to add cases.
- **Window and minimum.** The verdict is computed over the last 30 steps under the current `content_hash`, with a minimum of 10 steps pooled across runs. Below the minimum the verdict is `no evidence`. The lifetime rate for that hash is shown, never judged. Both constants are named in the spec. At 10 steps 95% allows no misses, at 30 it allows one, and the report shows the step count (for example `9 of 10`) next to the verdict. The same minimum applies to every agent, with no per-agent setting. This replaced the first proposal of 20 and an all-time window, because a bad stretch would take about 190 clean steps to age out and low-volume agents (intake, documenter) would almost never qualify.
- **Resolution signal.** Agents that can legitimately stop and ask (intake and the architect) also get a resolution rate: among runs that entered the loop, how often it reached `ok` with no `intake-failed` or `plan-failed` punch-out and no human rejection. Rounds-to-ok is shown with no threshold. Unnecessary questions (a `blocked` on a complete issue) are not measured in production; the eval covers them with sufficient-information cases that expect `ok` and missing-information cases that expect `blocked`.
- **Per-job breakdown.** An agent used for several jobs (the validator: plan review, validation task, final QA, PR title) gets one pooled verdict plus per-job rates by step path, shown with step counts and not thresholded.
- **Where it appears.** A section per agent in `argonyx eval report` with a `--json` shape, a weekly trend that never merges different `content_hash` values, and one verdict each for the 1.3 and 1.4 checkboxes (`met`, `not met`, `stale`, `no evidence`), using the reports ticket's vocabulary.
- **What the engine records today.** Step attempts and `retry` events, `guard_results` outcomes, `plan_revisions` with reasons, plan rounds as steps, punch-out resume and reject events with an actor, and a `verdict` run event the repository accepts. Nothing writes the human verdict yet.

Consequences for other work:
- A spec adds the CLI command that writes the `verdict` run event (`accepted`, `needed_rework`) with the producing step's agent attributed, because nothing writes it today.
- The reports spec gains the per-agent production section and the 1.3 and 1.4 verdicts.
- end-to-end-success-rate is unblocked. Its run-outcome definitions must stay consistent with this ticket's exclusions (interrupted runs, human-cancelled runs).
- Post-delivery human edits (commits added to a pull request after Argonyx opened it) are not measured. Doing so needs a `CodeHost` read that does not exist, so it stays in the fog.
