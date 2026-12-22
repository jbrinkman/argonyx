# Argonyx

Argonyx runs end-to-end AI workflows over software work: from discovering and refining what to build, through planning and engineering, to quality assurance and delivery. This glossary holds the main vocabulary so people and agents mean the same thing by the same word.

## Language

### Work

**Issue**:
A unit of requested work recorded in an issue tracker.
_Avoid_: Ticket, story, task

**Task**:
One step of a plan, carried out by a single agent.
_Avoid_: Issue, work item, subtask

### Activities

**Discovery**:
Creating new issues and managing the backlog of issues, before any work on an issue begins.
_Avoid_: Planning, intake, ticketing

**Planning**:
Turning an issue into a spec and a plan.
_Avoid_: Discovery, design, breakdown

**Execution**:
Carrying out a plan's tasks in order until the work is complete.
_Avoid_: Implementation, building

**Replan**:
Revising the plan during execution because a task cannot be completed as planned or because the design turns out to be wrong. It changes the plan, never the code.
_Avoid_: Re-architect, retry, rework

### Planning output

**Spec**:
The written design of the work for one issue, produced by planning.
_Avoid_: Design doc, requirements

**Plan**:
The ordered list of tasks, with the requirements each one covers, that planning produces for an issue.
_Avoid_: Spec, backlog, roadmap

### Running work

**Workflow**:
The fixed sequence of steps that Argonyx follows to carry out work.
_Avoid_: Pipeline, process

**Run**:
One execution of a workflow for one issue.
_Avoid_: Job, build

**Pause**:
A named point where a run stops until a human resumes it. A pause is either a punch-out or a limit pause.
_Avoid_: Breakpoint

**Punch-out**:
A pause the workflow takes because an agent signalled that a human decision or information is required. This is the narrow sense that Stage 4 uses; limit pauses are not punch-outs.
_Avoid_: Escalation, handoff, breakpoint

**Outcome**:
The class of an agent's result, assigned by the agent's own declaration: success, failure, stop, or replan. Workflows and the engine route on the outcome, never on the raw status value.
_Avoid_: Status class, verdict

**Stop signal**:
A result value an agent declares as the stop outcome: a human decision or information is required, for example intake returning `blocked`. The workflow's punch-out is the handler for it.
_Avoid_: Agent punch-out

**Limit pause**:
A pause taken because an attempt or iteration limit ran out. It is resumable, driven by engine counters, and not a punch-out.
_Avoid_: Exhaustion punch-out

**Guard**:
A check the engine applies before or after an agent step. It returns a verdict (pass, retry, fail, or punch-out) that the engine routes on. Most guards are deterministic code; an agent guard takes its verdict from a reviewer's result. An agent cannot name, skip, or reorder a guard.
_Avoid_: Validator, hook, review

**Reviewer**:
An agent whose job is to challenge a prior step's output and return a verdict with findings. It is read-only and runs on a fresh session. It is certified by seeded-defect Cases, and the engine, not the reviewer, decides what its verdict does.
_Avoid_: Validator, checker, critic

**Gate**:
A validation command a project defines (build, lint, format, tests, type check) that the engine runs itself and reads from the project's settings file in the config folder, never from a worktree. A gate returns pass or fail as evidence; a guard turns that evidence into a verdict.
_Avoid_: Check, test, quality gate

### Evaluation

**Eval**:
A repeatable measurement of one agent or skill against its rubric.
_Avoid_: Test, benchmark

**Rubric**:
The criteria, and the pass threshold, that an agent or skill is measured against.
_Avoid_: Scorecard, checklist

**Criterion**:
One distinct dimension of quality in a rubric. Two criteria that are variations of the same test count as one.
_Avoid_: Metric, requirement

**Case**:
One input scenario that an agent or skill is run against in an eval.
_Avoid_: Test case, example, scenario

**Check**:
One pass-or-fail test of a case's result. It belongs to exactly one criterion and is either deterministic or judged by a model. It is not a gate (a project's validation command) or a guard (the engine's verdict between steps).
_Avoid_: Assertion, test

**Seeded defect**:
A known flaw planted in a fixture, by one recorded mutation of a clean twin, so that a Case can check a reviewer finds it.
_Avoid_: Bug injection, fault

**Clean twin**:
The unmutated fixture paired with a seeded-defect Case. A reviewer must pass it, so a flag on it counts as a false positive.
_Avoid_: Control, negative case

**Eval run**:
One execution of an agent's or skill's cases, with its scores and the models used recorded.
_Avoid_: Test run, benchmark run

**Eval host**:
The built-in minimal agent that carries a skill through an eval, so the skill is measured alone. It has no tools of its own; it gets exactly the tools the skill declares it needs. An agent under eval is its own host.
_Avoid_: Test agent, harness

**Judge**:
The built-in agent that answers the yes/no question of a judged Check. Its own eval uses deterministic Checks only, so it is never graded by a judge.
_Avoid_: Grader, evaluator model

**Variant**:
A candidate or ablated form of an agent's or skill's prompt, evaluated alongside the definition as written. A variant's results never set the definition's eval status.
_Avoid_: Branch, fork, experiment

**Instruction**:
One Markdown block of a prompt (a list item, a paragraph or a table row) that the prompt audit counts, maps to a criterion and ablates. Headings are not instructions. In an agent's audit, each referenced skill counts as one instruction.
_Avoid_: Line, sentence, rule

**Load-bearing**:
An instruction is load-bearing when it serves at least one criterion: the author maps it to a criterion and to the check that would notice its removal. Ablation tests the claim and never settles it alone.
_Avoid_: Necessary, essential

**Audit**:
The static check of a prompt that makes no model call: structure, duplicates, load-bearing coverage and distinct criteria. It is not an eval run.
_Avoid_: Lint, review

**Ablation**:
Removing one instruction, or one skill, from an agent or skill and re-running its cases to see whether any check result changes. The result holds only for the tier and model it ran on and for the current cases, so a null result is "no measured effect", never "dead weight".
_Avoid_: Pruning, dead-weight test

**Iteration**:
One measured change to an agent or skill: a baseline eval run, a hypothesis, the change, and a result eval run. It is opened before the result run and closed after it, and is recorded only in the database.
_Avoid_: Version, revision, experiment

**Phase**:
Which step of Red, Green, Refactor an iteration is. Red adds a Check that fails, green changes the prompt so a failed Check passes, refactor tidies the prompt without lowering the score.
_Avoid_: Stage, step

**Target**:
A Check an iteration names as the one it is about. The database verifies the claim: a red target is new and failing, a green target failed before and now passes.
_Avoid_: Goal, objective

**Verdict**:
The state of one Stage 3 checkbox for one definition, computed from the database when a report is run and never stored: met, not met, stale, no evidence or needs review.
_Avoid_: Score, grade, result

**Escape rate**:
The share of a reviewer's `pass` verdicts that a later step contradicts for the same artifact. It is a production measure, computed at report time and shown beside the eval score, never blended with it.
_Avoid_: Miss rate, false-negative rate

**Stale**:
A verdict state meaning evidence exists only for an older version of the definition, its eval, or its audit mapping. Editing a definition makes its verdicts stale until the evidence is produced again.
_Avoid_: Outdated, expired

**Sign-off**:
A person's recorded judgment of a checkbox that rows alone cannot decide. It holds only for the version of the definition it was made on, and an agent cannot give one.
_Avoid_: Approval, review

**Snapshot**:
A consistent point-in-time copy of the global store, taken while Argonyx runs and checked before it counts. It is the only form of backup of the audit trail and eval evidence; the exported JSON of one run is not one.
_Avoid_: Backup file, dump, export

### Configuration

**Config folder**:
The one folder, outside every repository and worktree, that holds everything an operator edits: the user settings, each project's settings and gates, and every agent, skill and workflow. Argonyx reads it once, when the watcher starts. It is found through `ARGONYX_CONFIG_REPO`, then a pointer file, then the platform default.
_Avoid_: Config repo, settings repo

### Clients

**Client**:
A program that uses Argonyx only through the Core API: the CLI, a TUI or a GUI, in any language.
_Avoid_: Frontend, UI, consumer

**Core API**:
The typed operations and events a Client uses, and the only supported way to read or change Argonyx from outside it.
_Avoid_: Internal API, SDK, database access

**Background operation**:
A long-running operation, such as an eval, a backup or a prune, that a Client starts and then follows by id until it finishes or is cancelled.
_Avoid_: Job, task, run
