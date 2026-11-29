# Workflow and agent definition format

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: Pi SDK capability check, What survives from the archived vibe-01

## Question

How are agents and workflows defined? Cover: agent definition (prompt, model tier or explicit model, tools, prompt versioning so evals tie to a version), workflow definition (steps, handoffs, branching), where guardrail and punch-out points attach between steps, the file format and location, validation at load time, and how the format keeps Stage 3 and Stage 4 requirements reachable without redesign. Decide only what the MVP skeleton needs now and name what is left for Stage 3 and Stage 4 specs.

## Working notes (mid-session checkpoint; the Resolution below supersedes anything that differs)

Settled in round 1:

- **Layout.** Each definition is a directory in the shared library (config repo) and in a project's `.argonyx/`: `agents/<name>/agent.md`, `skills/<name>/SKILL.md`, `workflows/<name>/workflow.yaml`. Evals live beside the definition in an `evals/` directory (rubric, cases, iterations). Eval results go to the DB. A project-only `settings.yaml` holds watcher-time settings. Names are lowercase kebab-case, unique per kind. Same-name project definitions override shared ones.
- **Skills.** Standard Agent Skills format (`SKILL.md`), loaded natively by Pi, referenced by agents by name. Skills are a definition kind with evals, override, and fork. To confirm in the skeleton spike: SDK sessions loading skills from custom directories.
- **Two hashes.** `content_hash` is audit identity: strict, one definition's own files, line endings normalized, stored with the exact text in `payloads`, recorded per run and per LLM call (`prompt_version_id`). `status_hash` is change detection: own content plus eval rubric and cases plus the hashes of referenced skills and agents, excluding iteration logs and results; eval pass status is keyed on it. Conservative by design (a false "changed" costs an eval re-run, a false "unchanged" is unsafe). Eval runs record the model actually used.
- **Agent fields (MVP).** `name`, `description`, `tier` or explicit `model`, optional `thinking`, `tools` (required explicit allowlist), optional `skills`, `result` (JSON Schema envelope). Body is the prompt. Plus a timeout per step and, to be decided, a per-tool timeout.
- **Validation.** One pass, all errors reported together, run by `argonyx validate` and automatically when a run resolves its definitions. Checks required fields, unique names, tool and skill existence, tier mapping, result schema validity, workflow references.

Open or pending:

- **Q1, file format for workflows.** Pending a sourced survey of declarative versus code-defined workflow frameworks. Leading idea, unverified: declarative YAML structure (steps, transitions, required steps, punch-outs) with guards referenced by name and implemented as TypeScript. An unsourced draft exists in the async run artifacts and is not evidence.
- **Subagent capability.** Argonyx owns its subagent/delegation capability, which may start as a fork of pi-subagents logic. It must not depend on any Pi extension being installed. Scope question (in-app engine only versus also a Pi extension) and fork-versus-scratch pending. Needs its own ticket.
- **Prompt context.** Prompts run on top of the harness base system prompt and may inherit project context files (AGENTS.md); not replaced or stripped by default. Exact settings pending (see round 2).
- **Round 2 (not started).** Workflow structure: steps, transitions, branching, guard attachment, punch-out declarations, required steps, call cap, and what is left for Stage 3 and Stage 4 specs.

## Resolution

Closed. Supporting research: [workflow-definition-frameworks.findings.md](workflow-definition-frameworks.findings.md) (sourced survey of declarative and code-defined workflow frameworks). Evidence from Kairon: `.kiro/agents/krew-lead-prompt.md`, `.kiro/agents/architect-prompt.md`, and a sample spec (`.kairon/specs/issue-470-select-all-open-labeled-issues.md`, one of 181). All Kairon material is a reference for discussion, not a pattern to copy.

### Definitions: layout, format, identity (round 1)

1. **Format.** Agents and skills are Markdown with YAML front matter (body is the prompt). Workflows are plain YAML. Definitions are data, not code. All YAML in the repo uses block style.
2. **Layout.** Each definition is a directory, in the shared library (config repo) and in a project's `.argonyx/`: `agents/<name>/agent.md`, `skills/<name>/SKILL.md`, `workflows/<name>/workflow.yaml`. Evals live beside the definition in `evals/` (rubric, cases, iterations). Eval results go to the DB. A project-only `settings.yaml` holds watcher-time settings. Names are lowercase kebab-case, unique per kind. A same-name project definition overrides the shared one.
3. **Skills.** Standard Agent Skills format (`SKILL.md`), loaded natively by Pi, referenced by agents by name. A skill is a definition kind with evals, override, and fork. To confirm in the skeleton spike: SDK sessions loading skills from custom directories.
4. **Two hashes.** `content_hash` is audit identity: strict, one definition's own files, line endings normalized, stored with the exact text in `payloads`, recorded per run and per LLM call (`prompt_version_id`). `status_hash` is change detection: own content plus eval rubric and cases plus the hashes of referenced skills and agents, excluding iteration logs and results; eval pass status is keyed on it. Conservative by design. Eval runs record the model actually used.
5. **Agent fields (MVP).** `name`, `description`, `tier` or explicit `model`, optional `thinking`, `tools` (required explicit allowlist), optional `skills`, `result` (JSON Schema envelope), optional `plannable` (default false; only plannable agents appear in the planner's catalog), and per-step timeout settings. The body is the prompt. The prompt runs on top of Pi's base system prompt (append mode). Project context files (AGENTS.md) are inherited by default with a per-agent switch to turn them off. User-global context is excluded. Each agent session starts with fresh context, never a fork of the parent. Extensions and skills are explicit lists only.
6. **Validation.** One pass, all errors reported together, run by `argonyx validate` and automatically when a run resolves its definitions. It checks required fields, unique names, tool and skill existence, tier mapping, valid result schemas, valid references, and the workflow rules below.

### Workflow model

7. **No LLM orchestrator.** The engine executes the workflow as a deterministic state machine and routes from conditions on validated step results. The orchestrator of vibe-01 is dropped. Judgment lives in agents and reaches the engine only as structured result fields. Stage 3 and Stage 4 require no orchestrator. Stage 5's dispatch-only coordinator is a separate, later concept that would dispatch whole workflows and would not route steps. Evidence: nearly all of Kairon's krew-lead was procedure written as prose (see the duty mapping below).
8. **Ordered steps.** A workflow is an ordered list of steps run top to bottom, like a GitHub Actions job. The next step is the one below. Control flow is limited to: `if` on a step (skip when false), a `loop` block, and a `punch_out` step. No `goto`, no per-step `next`, no parallel steps in the MVP. Step types: an agent step (`agent`), `plan`, `execute_plan`, `loop`, `punch_out`, and `actions` (engine actions such as commit, push, open a PR, label).
9. **Conditions.** `if` and `until` are field comparisons on a step's validated result, referencing an enum or boolean field that the source agent's result schema declares. There is no expression language. The validator rejects references to undeclared fields and to later steps.
10. **Loops.** A `loop` block has inner steps, `max_iterations`, `until`, and `on_exhausted` (a named punch-out or `fail`). `until` is evaluated after the last inner step. An exhausted loop applies `on_exhausted`. This is how a builder, review, builder cycle is written: the reviewer is an ordinary agent step with `context: fresh` whose result declares a `status` enum, and the next iteration passes the review artifact to the builder by reference. The only way to go back in a workflow is a bounded `loop`.
11. **Plan step.** A planner agent (the architect) produces a spec: a readable Markdown artifact plus a structured plan validated as JSON Schema. Plan tasks have `id`, `agent`, `description`, `dependencies`, `acceptance_criteria`, and `scope` (the paths the task may change). Plans carry no commands (decision 16). The spec carries a Scope Coverage table tracing every quoted issue requirement and acceptance criterion to the tasks that deliver it, and a Deferred work section that must be `none`.
12. **Plan rules (built-in guards)** run on every plan: all task agents exist in the catalog, dependencies are acyclic, every task has acceptance criteria and scope, scope coverage is complete, deferred work is none, and code tasks are followed by a validation task. Optional plan reviewers (for example a validator doing a spec-scope review) run before any build. A rejected plan returns to the planner with the findings passed by reference and verbatim, bounded by `max_rounds` with one shared counter, then `on_exhausted` applies.
13. **Agent catalog.** The planner sees every plannable agent definition from the shared library and the project, with its description. Adding an agent makes it available with no workflow edit. The planner assigns tasks to agents from this closed menu, so different issues get different task mixes (a document update needs no performance tester; a minor code change may need no documenter).
14. **execute_plan.** The engine runs the validated plan's tasks in dependency order, sequentially. Each task agent receives its description, acceptance criteria, and upstream artifacts by reference, exact stored content and not a paraphrase. A workflow `policies` map sets per-agent execution policy: `max_attempts`, post guards, an optional review loop, and an optional diagnostic step before the final attempt.
15. **Replan.** Mid-run adaptation is an explicit, bounded replan: when a task exhausts its attempts or a reviewer flags a design problem, the engine returns to the planner with the evidence. The revised spec must pass the same plan rules, completed tasks are kept, and every revision is stored.
16. **Plan commands removed.** The architect's `validation_commands` field is dropped. LLM-authored shell commands run by the engine are a prompt-injection path from untrusted issue text, and an architect-written command can weaken the check. Scope checks that the architect wrote as `git diff` and `grep` commands in practice become the structured `scope` field plus the built-in `scope` guard, a project-level list of protected paths, and acceptance criteria the validator agent verifies.
17. **Project gates.** Each project defines its own validation commands in `.argonyx/settings.yaml`, read from the default branch through git (project-model decision 7), so an agent in a worktree cannot edit the gates that apply to its run. Gates are only code validation (build, lint, format, tests, type checks) by convention and documentation. There is no `kind` field, because the engine cannot verify what a command does and a label would give false assurance. Fields are `name` (free label for logs, builder feedback, and the audit trail), `run` (a single command or a multi-line script; a block scalar is run as one script, `sh` scripts with `set -e`), optional `shell` (for example `pwsh` on Windows), and optional `when_changed` (path globs; the gate runs only if the diff touches them). Two lists: `after_each_task` and `final` (the QA loop). Three rules are enforced regardless of the command: a gate may not change the worktree (checked after each gate, so format checks must run in check mode), gates run with a restricted environment (no tokens or credentials) and a timeout, and gates come only from the default branch's settings. Long logic belongs in a repo script (`run: ./scripts/validate.sh`). `argonyx project add` detects the stack from marker files (`go.mod`, `package.json`, `*.csproj`) and writes a suggested `gates` block from a built-in template, uncommitted, for a human to review and commit. Templates are only starting points. Until gates are committed to the default branch, a run cannot pass the QA step, which fails safe. Illustrative:

```yaml
gates:
  after_each_task:
    - name: build
      run: go build ./...
    - name: format
      run: test -z "$(gofmt -l cmd internal)"
  final:
    - name: vet
      run: go vet ./...
    - name: test
      run: go test ./... -count=1
```

18. **Guards.** Three kinds: built-in (TypeScript in the Argonyx repo: `schema`, `scope`, `no_binaries`, `scope_coverage`, plan rules), command (the project's own gates and any workflow-declared commands, authored by a human and reviewed in Git), and agent (a reviewer agent that returns a verdict). Custom guard modules from outside the Argonyx repo are a possible future addition and are not in the MVP. A guard returns `pass`, `retry`, `fail`, or `punch_out` with a reason and structured evidence, recorded as a step-level record. `retry` re-runs the same step with the feedback, up to `max_attempts`. Guards attach as `pre` and `post` lists on steps and policies.
19. **Fail versus punch-out.** `fail` is automated and terminal: the run ends `failed` with the origin step recorded. A punch-out is a named human decision point declared in the workflow: the run pauses until a human acts. A human rejection ends the run `failed`. Each step or loop declares `on_exhausted` (`fail` or a punch-out name), with a workflow default of a punch-out. How a human resumes (label, comment, command) belongs to the GitHub integration ticket.
20. **Limits.** `max_step_executions` per run (replaces the vibe-01 call cap), a timeout per step, `max_attempts`, `max_iterations`, and `max_rounds`. Defaults live in user settings, and a workflow or project can lower them but not raise them above a configured ceiling. The `required` step flag is dropped: the engine runs the list in order, so only a step with a false `if` is skipped.
21. **Default skeleton.** The usual workflow runs plan, execute_plan, a QA loop (validate, then fix when validation fails), and deliver. Each phase is configurable and a workflow may leave phases out. Illustrative:

```yaml
name: issue-to-pr
steps:
  - id: plan
    plan:
      planner: architect
      reviewers:
        - validator
      max_rounds: 3
      on_exhausted: plan-failed
  - id: approve-plan
    if: ${{ steps.plan.result.risk == 'high' }}
    punch_out: plan-approval
  - id: execute
    execute_plan: plan
    policies:
      builder:
        max_attempts: 3
        guards:
          post:
            - schema
            - scope
            - gates.after_each_task
  - loop: qa
    max_iterations: 3
    until: ${{ steps.validate.result.status == 'pass' }}
    on_exhausted: qa-failed
    steps:
      - id: validate
        agent: validator
        gates: final
      - id: fix
        if: ${{ steps.validate.result.status == 'fail' }}
        agent: builder
        inputs:
          findings: ${{ steps.validate.artifact }}
  - id: deliver
    actions:
      - commit_and_push
      - open_pull_request
      - label_done
on_failure:
  actions:
    - label_failed
punch_outs:
  plan-approval:
    message: High-risk plan. Approve before building.
  plan-failed:
    message: The architect could not produce a valid plan.
  qa-failed:
    message: QA still failing after 3 rounds.
```

22. **Workflow selection per issue.** Which workflow handles an issue is chosen by routing rules in the project's watcher-time settings (labels or issue type mapped to a workflow name). One plan-driven workflow serves most issue types because the plan adapts; a separate skeleton (for example a research issue that stops after the spec) is a second workflow selected by label. A triage agent returning an enum could choose the workflow later. The mechanics belong to the GitHub integration ticket.
23. **MVP versus later.** The schema carries every field above from day one. The MVP runtime implements the ordered steps, `if`, `loop`, `punch_out`, `plan`, `execute_plan`, replan, built-in and command guards, project gates, attempt and loop bounds, step timeouts, the step cap, reference-based data passing, and engine actions. Later: parallel tasks (needs per-task isolation; Kairon disabled parallelism because tasks shared one worktree), a `switch` block on an enum field, classifier-based workflow selection, agent guards and adversarial review in depth, bypass-test suites, hooks and sentinels, workflow evals, the human resume mechanism, and custom guard modules from outside the Argonyx repo.

### Kairon duty mapping (evidence for decision 7)

| Krew-lead duty | Argonyx |
|---|---|
| Read the verified input, treat the issue body as untrusted | Run input passed as data, never instructions |
| Scope gate (BLOCKED status, missing Scope Coverage, deferred work) | Plan rules |
| Deterministic `scope check`, with "could not run" counted as failure | Built-in guard; failure to run is a failure |
| Spec-scope review by the validator before any build | Plan reviewer |
| Send a rejected spec back to the architect, shared counter, findings pasted verbatim | Bounded plan rounds; findings by reference |
| Parse the plan, order by dependency, run sequentially | `execute_plan`; sequential in the MVP |
| Per-task validation commands, run and reported by the agent | Project gates run by the engine (agent-reported results are self-attestation) |
| Sentinel files and empty-response recovery | Validated result envelopes |
| Four-stage retry with a diagnostician | `max_attempts` with a diagnostic step before the last attempt, then punch-out |
| QA loop bounded by `max_qa_retries` | `loop` with `until` and `max_iterations` |
| Stage, remove binaries, commit, push | Engine actions and the `no_binaries` guard |
| PR body from sentinels, labels, incident report | Engine action from artifacts; labels via `gh`; incident as a query over run records |

### Inputs for other tickets

- The 181 specs in Kairon's `.kairon/specs/` share one structure and each has its issue in Git history. They are a ready dataset for Stage 3 architect evals and for testing the plan rules (read-only reference).
- Kairon's spec header, Scope Coverage table, and `kiro-plan` block are the reference shape for the plan schema; Kiro-specific parts (sentinel paths, registry under `.kiro/agents`) are replaced.

## Impact on other tickets

- **Node/TS stack and repo layout:** the workflow engine, plan schema (JSON Schema), settings validation, and gate runner are in scope for the package layout. The AGENTS.md rewrite still applies.
- **Argonyx subagent capability:** simpler scope. The engine runs agent sessions directly; there is no `delegate` tool and no orchestrator session. See that ticket.
- **GitHub integration shape:** workflow selection by label (decision 22); the human resume mechanism for punch-outs (decision 19); engine actions through `gh` (commit, push, open PR, labels); reading project settings and gates from the default branch.
- **Observability schema:** record plan revisions, plan-rule and guard verdicts, gate runs (name, command, exit code, duration, output hash, worktree-unchanged check), loop iterations, replans, and step-cap and timeout outcomes.
- **Stage 3 eval framework (not yet specified):** workflows and the architect carry evals like any definition; the 181 specs seed architect cases. Reviewer and guard-agent quality is a Stage 3 concern.
- **Stage 4 guardrails and punch-outs (not yet specified):** the attack surface moves from an orchestrator ignoring a guard to forged or inflated result envelopes, prompt injection carried in artifacts to downstream agents, and out-of-scope worktree changes. Bypass tests target those, and punch-outs are named points in the workflow.
- **Issue mirroring and Projects layout:** no change.

## Amendment (from the Node/TS stack and repo layout ticket)

Decision 2 (layout) said definition directories live in the shared library and in a project's `.argonyx/`. There is a third location: the built-in library shipped inside the running Argonyx version (`packages/argonyx/library/`), read in place and never copied. Resolution order is project, then user library (config repo), then built-in, and the closest wins. Built-ins ship with their evals like any definition. `forked_from` (decision 9 of the project model) can name a built-in, and `argonyx library status` reports forks whose upstream built-in changed. Built-in definitions carry a schema version; a run refuses to start when the engine and the built-in files disagree.

## Amendment (from the GitHub integration shape ticket)

GitHub is the first implementation of two provider interfaces (`IssueSource`, `CodeHost`), and the engine speaks abstract markers. This settles the mechanics decisions 19 and 22 left open.

1. **Plan schema (decision 11).** The structured plan gains an optional `follow_ups` list. Each entry has `title`, `problem` (problem-space text, no solution detail), and `reason`. A new built-in guard, `follow_ups`, runs with the plan rules: titles are non-empty, the list is within the per-run limit (a setting with a user-settings ceiling), and no entry duplicates an open issue the planner was shown. The planner never writes to the tracker.
2. **Engine actions (decision 8).** `actions` gains `create_issues` (creates the validated follow-ups through `IssueSource` without the trigger marker, so a human decides whether to admit each one) and `post_comment` (plan summary, assumptions, open questions, failure reasons). The action names `label_done`, `label_failed` and similar in the example become marker actions (`set_marker: done`) because the engine uses `trigger`, `running`, `needs-human`, `failed`, `done`, and the provider maps them. The example workflow needs the same edit when specs are written. Every tracker write is an action recorded as an intent row (see the observability amendment).
3. **Punch-out resume (decision 19).** A punch-out posts a comment naming it and its `message`, sets the `needs-human` marker, and pauses the run. A human approves by removing `needs-human`, which resumes at the step after the punch-out. Comments since the pause pass to the resumed step as untrusted run input. A human rejects by removing the trigger marker, which ends the run `failed` with reason `rejected`. Approving a punch-out reached through `on_exhausted` grants the exhausted step one fresh `max_attempts` budget; `max_step_executions` still bounds the run. A workflow cannot declare "continue past the failed step" in the MVP. Decision 23's "human resume mechanism" moves from Later into the MVP, as this marker mechanism only.
4. **Routing (decision 22).** Project settings carry an ordered `routes` list. Each rule matches on markers or provider-neutral issue attributes and names a workflow, and the first match wins. A required `default` route names the default workflow. A route that names a missing workflow fails the issue at admission with a comment and never falls back. The matched rule and workflow are fixed at admission and recorded on the run. The settings validator checks that every routed workflow resolves at settings-read time.
5. **Watcher-time settings (decision 16 and project model decision 7).** `settings.yaml` also holds the provider blocks (issue source and code host, each with a kind and typed settings), the trigger marker mapping, the poll interval with its floor, `routes`, the follow-up limit, and `max_resumes`. All are read from the default branch through git. The file provider's issue directory is a provider setting and is not readable by agents.
6. **Run input (decisions 9 and 11).** Issue content is data, never instructions. It reaches agents as run input read through `IssueSource` before each spawn, with its hash recorded. A new run after a failure also receives the prior failure comment, later human comments, and the prior run's artifacts by reference.
7. **Lifecycle terms.** The engine distinguishes recovery (process restart), resume (punch-out approved), and new run (trigger re-added after failure or rejection). Counters persist across recovery and resume and are fresh only for a new run. The full definitions are in the GitHub integration shape resolution.

## Amendment (from the Argonyx subagent capability ticket)

Amendment item 5 of the GitHub integration shape section listed `max_resumes` among the watcher-time settings. It is replaced by `max_consecutive_interruptions` (default 3), which caps how many times an interrupted run for the same issue is re-admitted as a new run before the engine punches out to a human. Item 7 of that amendment now reads: the engine distinguishes resume (punch-out approved, same run) from a new run (trigger re-added after failure or rejection, or automatic re-admission after an interruption). Counters persist across a resume and are fresh for a new run. There is no mid-run crash recovery.

## Amendment (from the Issue mirroring and Projects layout ticket)

- **`follow_ups` entries** are full issue bodies in the Argonyx issue standard (the Kairon-derived structure; see the issue mirroring resolution), not title, problem, and reason. Each entry also carries a short `key` for `Dependencies:` references to earlier entries in the same plan, and an `epic` label name.
- **New built-in guard `issue_body`.** Deterministic structure check: title length, spine order, Out of Scope non-empty, at most 6 In Scope entries and 8 acceptance criteria, a `Verify:` line on every criterion and constraint, the vague-term list, and the strict `Dependencies:` grammar (exactly one line or none, `#<n>` references, no unresolved placeholders). It runs on `follow_ups` and on any issue body Argonyx writes. It does not judge whether the requirements are good; that is for evals.
- **`create_issues`** creates a batch in order, replaces each `#{key}` placeholder with the real issue number, and runs `issue_body` before writing.
- **Settings.** Watcher-time settings gain `poll_interval_minutes` and `poll_max_backoff_minutes`, replacing any seconds-based interval.

## Amendment (from spec review)

Decision 17's rule that gates run with a restricted environment (no tokens or credentials) is replaced, by owner decision. Gates run in the user's normal environment with the real home directory. A restricted environment would be security theater while agent shells run with the same access, and it would make gates slow because package manager caches live under `HOME`. The risk is accepted and a real sandbox is later work. The other two rules stand: a gate may not change the worktree, and gates come only from the default branch's settings; each gate also has a timeout.
