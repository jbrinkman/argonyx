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

**Punch-out**:
A named point where a run pauses so that a human can decide how to proceed.
_Avoid_: Escalation, handoff, breakpoint

**Guard**:
A deterministic check the engine applies before or after an agent step. It returns a verdict (pass, retry, fail, or punch-out) that the engine routes on. An agent cannot name, skip, or reorder a guard.
_Avoid_: Validator, hook, review

**Gate**:
A validation command a project defines (build, lint, format, tests, type check) that the engine runs itself and reads from the project's settings file in the config folder, never from a worktree. A gate returns pass or fail as evidence; a guard turns that evidence into a verdict.
_Avoid_: Check, test, quality gate

### Configuration

**Config folder**:
The one folder, outside every repository and worktree, that holds everything an operator edits: the user settings, each project's settings and gates, and every agent, skill and workflow. Argonyx reads it once, when the watcher starts. It is found through `ARGONYX_CONFIG_REPO`, then a pointer file, then the platform default.
_Avoid_: Config repo, settings repo
