# vibe-arg-11: Plan step

Status: draft for owner review
Issue: #12
Epic: mvp
Depends on: vibe-arg-09, vibe-arg-10
Read first: `.argonyx/spec/README.md`

## 1. Goal

Implement the `plan` step: an architect agent reads the issue and produces a spec (readable Markdown) plus a structured plan, built-in plan rules validate it deterministically, optional reviewer agents challenge it, and a rejected plan returns to the architect with the findings, bounded by a shared round counter. The same spec delivers the `issue_body` guard and the strict `Dependencies:` parser, because both validate the Kairon-derived issue structure and the plan's `follow_ups` are issue bodies. After this spec a run can turn an issue into a validated, reviewed, stored plan and a spec file in its worktree, ready for `execute_plan`.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | A planner agent (the architect) produces a spec, a readable Markdown artifact, plus a structured plan validated against a JSON Schema. Plan tasks have `id`, `agent`, `description`, `dependencies`, `acceptance_criteria`, and `scope` (paths the task may change). |
| D2 | Plans carry no commands. LLM-authored shell commands run by the engine are a prompt-injection path from untrusted issue text. |
| D3 | The spec carries a Scope Coverage table tracing every issue requirement and acceptance criterion (by engine-assigned id) to the tasks that deliver it, and a Deferred work section that must be `none`. |
| D4 | Plan rules (built-in guards) run on every plan: all task agents exist in the catalog, dependencies are acyclic, every task has acceptance criteria and scope, scope coverage is complete, deferred work is none, and code tasks are followed by a validation task. |
| D5 | Optional plan reviewers (for example the validator doing a spec-scope review) run before any build. A rejected plan returns to the planner with the findings passed by reference and verbatim, bounded by `max_rounds` with one shared counter across rule failures and reviewer rejections, then `on_exhausted` applies. |
| D6 | The planner sees the agent catalog: every plannable agent from the three definition layers, with its description. Adding an agent makes it available with no workflow edit. The planner assigns tasks from this closed menu. |
| D7 | The planner never writes to the tracker and never edits the issue body. Refinement is an engine-posted comment (spec 15). If the issue has blocking questions, the planner returns `status: blocked` and the workflow punches out to a human. |
| D8 | The plan may carry an optional `follow_ups` list of full issue bodies in the Argonyx issue standard, each with a short `key` and an `epic` label name. A built-in guard validates it with a per-run limit. Creation is an engine action (spec 15). |
| D9 | Issue content is untrusted data, passed as run input and never as instructions. |
| D10 | Issue standard (Kairon-derived, without the stage-output wrapper, provenance marker, or hash): a `# ` title (imperative, scoped to one PR, at most 70 characters); Problem Statement; Context; Scope with In Scope (at most 6 entries, existing or marked `(new)`) and Out of Scope (at least one entry); optional type sections; Acceptance Criteria (at most 8, each with a black-box `Verify:` line); optional Constraints (binding, each with a `Verify:` line); and a single `Dependencies:` line. Hard bars: no dropped scope, no ungrounded assumption, no unquantified vague terms (`properly`, `appropriate`, `gracefully`, `fast`, `robust`, `as needed`, `etc.`, `should work`), no design outside Constraints. Binding client constraints (for example required technologies) belong in Constraints and are never invented. |
| D11 | `Dependencies:` grammar is strict for both writing and parsing: a line that starts with `Dependencies:` (case-insensitive, optional leading whitespace), anywhere in the body, outside fenced code. The value is `none` or `#<number>` references separated by commas. Exactly one such line, or none. Two or more lines, a bare number, a bullet form, or an unresolved `#{key}` placeholder is a bad reference. Legacy prose forms (`Depends on Issue #N`, `Blocked by: #N`) are not parsed; a legacy phrase with no `Dependencies:` line yields a `dependency_hint` warning and blocks nothing. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Plan JSON Schema and the architect result envelope | `schemas` |
| R2 | The strict `Dependencies:` parser and the legacy hint detector, exported for spec 14 | `issue-body` |
| R3 | The `issue_body` validation and guard | `issue-body` |
| R4 | Plan rules (each as a pure function returning findings) | `plan-rules` |
| R5 | Scope coverage verified against the issue's actual acceptance criteria, scope entries, and constraints | `plan-rules` |
| R6 | `follow_ups` validation with the per-run limit | `plan-rules` |
| R7 | The plan step handler: catalog, rounds, reviewers, findings passed verbatim, shared counter, `on_exhausted` | `plan-handler` |
| R8 | Accepted plans stored (revision recorded), the spec file written to the worktree, the step result exposing `status`, `risk`, and counts | `plan-handler` |
| R9 | A reusable `runPlanRound` for replans (used by spec 12) | `plan-handler` |

## 4. Deferred work

none. Non-goals: the architect prompt (spec 16), executing the plan (12), creating follow-up issues (15), agent-judged requirement quality (Stage 3 evals).

## 5. Design

**Location.** `packages/argonyx/src/plan/{schemas.ts,rules.ts,coverage.ts,catalog.ts,handler.ts,spec-file.ts,index.ts}`, `src/issues/{issue-body.ts,dependencies.ts}`.

**Schemas (`plan/schemas.ts`, typebox).**

```ts
PlanTask    = { id: kebab, agent: string, description: string, dependencies: string[],
                acceptance_criteria: string[] (min 1), scope: string[] (min 1) }
Coverage    = { requirement_id: string,      // an id the engine assigned: AC<n>, SC<n>, or CN<n>
                requirement: string,         // the requirement text, copied for readers of the spec; not validated
                tasks: string[] (min 1) }
FollowUp    = { key: kebab, title: string, body: string, epic: string }
Plan        = { summary: string, tasks: PlanTask[] (min 1), coverage: Coverage[], follow_ups?: FollowUp[] }
ArchitectEnvelope = { status: "ok" | "blocked", risk: "low" | "medium" | "high", summary: string,
                      commit_message?: string,   // required when status is ok: a Conventional Commit message for adding the spec file, following the project's conventions
                      commit_type?: "feat" | "fix" | "refactor" | "docs" | "test" | "perf" | "build" | "ci" | "chore",  // default chore; used for the PR title
                      plan?: Plan, artifact?: string /* the spec Markdown */, questions?: string[] }
```

The architect's `result` schema (defined in the library, spec 16) must equal `ArchitectEnvelope`; the `artifact` string is the spec Markdown (the engine stores it as its own payload, per spec 09). `status: "ok"` requires `plan` and `artifact`; `status: "blocked"` requires a non-empty `questions` list and no plan.

**Spec Markdown the plan rules read.** Required `##` headings in the architect's spec: `## Scope Coverage` (a table with columns `#`, `Requirement`, `Delivered by`), `## Deferred work`, `## Tasks`. The structured `coverage` array is authoritative; the table is the human-readable rendering and must have the same number of rows.

**Dependencies parser (`issues/dependencies.ts`).**

```ts
export type DependencyParse =
  | { ok: true; none: boolean; refs: number[] }
  | { ok: false; reason: "multiple_lines" | "bad_reference" | "unresolved_placeholder"; detail: string };
export function parseDependenciesLine(body: string): DependencyParse;        // no line means { ok: true, none: true, refs: [] }
export function legacyDependencyHint(body: string): string | undefined;      // returns the phrase when a legacy form appears and there is no Dependencies: line
```

Rules exactly as D11: strip fenced code (backtick or tilde fences, with the closing fence at least as long as the opener, per CommonMark), find lines matching `^[ \t]*dependencies:(.*)$` case-insensitively, require exactly one or none, split the value on commas, trim, and require each token to be `#` followed by digits (or the whole value to be `none`, case-insensitive). A token like `#{key}` is `unresolved_placeholder`; `88`, `- #88`, or text is `bad_reference`. Duplicates collapse. `legacyDependencyHint` looks for `depends on issue #N`, `depends on [issue #N]`, and `blocked by: #N` (case-insensitive, outside fences) only when `parseDependenciesLine` found no line.

**`issue_body` validation (`issues/issue-body.ts`).** `validateIssueBody(body, { mode })` with `mode` `"final"` (no placeholders allowed), `"followup"` (placeholders `#{key}` allowed in the `Dependencies:` line), or `"input"` (a human-written run input: every rule except that the `Dependencies:` line is optional, because no line means no dependencies) returns `{ ok, findings: [{ code, message, line? }] }`. Rules, all outside fenced code:

1. Exactly one `# ` title line before any `##`, at most 70 characters.
2. `## Problem Statement` and `## Context` present and non-empty; `## Scope` with `### In Scope` and `### Out of Scope`, in this order; `## Acceptance Criteria` after Scope (optional type sections may sit between); optional `## Constraints` after Acceptance Criteria.
3. In Scope has at most 6 list items; Out of Scope has at least 1.
4. Acceptance Criteria has 1 to 8 numbered items, and each item is followed by an indented line starting `Verify:`.
5. Each Constraints item has a `Verify:` line.
6. No vague term (`properly`, `appropriate(ly)`, `gracefully`, `fast`, `robust`, `as needed`, `etc.`, `should work`, matched as whole words, case-insensitive) in an acceptance criterion unless that item also contains a digit (a quantified bound).
7. `parseDependenciesLine` is `ok` (the final-mode requires no placeholder), and a `Dependencies:` line is present (`Dependencies: none` is the explicit form).
8. No line that looks like a provenance marker or hash (`sha256:`, `<!-- hash`, `provenance:`).

The guard `issue_body` (a built-in `Guard`, registered by spec 10's registry through an exported factory) validates the stored body of the step input named `issue_body` or each `follow_ups` entry, returning `retry` with the findings as the reason. The same function is used by spec 15's `create_issues`.

**Plan rules (`plan/rules.ts`).** Pure functions `(context) => Finding[]`; `runPlanRules` returns every finding together.

| Rule | Check |
|---|---|
| `schema` | The plan validates against `Plan` and the envelope against `ArchitectEnvelope`. |
| `agents_exist` | Every task `agent` is in the catalog (plannable agents). |
| `dependencies` | Every dependency names an existing task id; the graph is acyclic; ids unique. |
| `task_fields` | Every task has at least one acceptance criterion and one scope entry; scope entries are repo-relative globs with no `..`, no leading `/`, and no drive letters; no scope entry matches a project `protected_paths` glob. |
| `scope_coverage` | See below. |
| `deferred_none` | The `## Deferred work` section exists and its text, trimmed and case-folded, is `none` (a trailing period is allowed). |
| `validation_task` | If any task's agent has write-capable tools (`write`, `edit`, or `bash`), the last task in dependency order is assigned to an agent with none of those tools. |
| `table_matches_coverage` | The Scope Coverage table has as many rows as `coverage` and cites only task ids that exist. |
| `commit_message` | For `status: ok`, `validateCommitMessage` (spec 10) passes. |
| `follow_ups` | At most `follow_up_limit` entries, unique keys, each body passes `validateIssueBody(body, { mode: "followup" })`, each `Dependencies:` placeholder names an earlier key in the list, and each `epic` is a non-empty string. |

**Scope coverage (`plan/coverage.ts`).** Decided with the owner: the engine owns the requirement ids, the architect supplies the text, and the check validates only the ids. `extractRequirements(body)` reads the run input issue body and returns, in document order, each numbered item under `## Acceptance Criteria` as `AC1`, `AC2`, and so on, each list item under `### In Scope` as `SC1`, `SC2`, and each list item under `## Constraints` as `CN1`, `CN2`, each with its text. The list is passed to the architect as the input `requirements` (id and text per line). The plan's `coverage` must contain exactly one entry for each id (no missing id, no id twice, no unknown id), and each entry's `tasks` must be non-empty and name tasks that exist. The `requirement` text in each entry is not validated; it is there so anyone reading the spec understands each requirement without opening the issue (the plan reviewer can still flag a misstatement). A missing, duplicated, or unknown id, or an entry with no valid task, is a finding that names the id.

**Intake support and the `issue_standard` check.** Decided with the owner: a human-written issue that is not in the standard structure is not rejected. A non-interactive intake step rewrites it, and if details are missing it punches out with exactly what is missing (workflow in spec 16, update action in spec 15).

- `issue_standard` is a built-in check for spec 09's `check` step type. It runs `validateIssueBody(ctx.input.body, { mode: "input" })` and returns the step result `{ status: "conforming" | "nonconforming", findings }`, with the findings as a formatted list in the step's `artifact`. It is registered in `deps.checks`.
- The intake agent's result envelope is `IntakeEnvelope = { status: "ok" | "blocked", summary: string, questions?: string[], artifact?: string }`. `ok` requires an `artifact` (the standardized issue body) that passes `validateIssueBody(artifact, { mode: "final" })`; `blocked` requires a non-empty `questions` list, each question naming one specific missing piece of information, and no artifact. The `issue_body` guard, attached as a post guard to the intake step, validates the step result's `artifact` in `final` mode when the status is `ok` and returns `retry` with the findings otherwise.
- The standardized body must preserve every fact in the original (no dropped scope, no ungrounded assumption, no invented constraint) and any `Dependencies:` line verbatim; those rules are in the intake prompt (spec 16) and are reviewed by the plan reviewer against the original, which is preserved (spec 15).

**Catalog (`plan/catalog.ts`).** `buildCatalog(definitions)` lists `plannableAgents` with name, description, tools, and tier, rendered as a stable text block passed to the architect as the input `agent_catalog`.

**Plan handler (`plan/handler.ts`).** Registered in the engine's `StepHandlerRegistry` for kind `plan`. `runPlanRound(deps, ctx, { step, round, previous?, findings?, completedTasks?, evidence? })` runs the architect through the engine's agent step (spec 09), with inputs `agent_catalog`, `issue` (the run input), `requirements` (the id and text list from `extractRequirements`), and on later rounds `previous_spec`, `previous_plan`, and `findings` (stored content, verbatim). The handler loop, for `round` from 1 to `max_rounds` (from the step, lowered by limits):

1. Run the architect. If its status is `blocked`, return the step result `{ status: "blocked", summary, questions }` immediately (no rules, no rounds); the workflow's `if` routes it to a punch-out.
2. Run the plan rules. Findings, if any, become the round's rejection.
3. If rules pass, run each reviewer agent in `plan.reviewers` (an agent step with fresh context, inputs `issue`, the spec, and the plan); a reviewer result with `status` other than `pass` rejects the round and its `artifact` is the findings.
4. A rejected round returns to step 1 with the concatenated findings stored as a payload and passed verbatim by reference. The round counter is shared by rule failures and reviewer rejections.
5. An accepted plan: store the plan and spec payloads, call `recordPlanRevision` (revision number, hashes, reason `initial` or the replan reason), write the spec to `<worktree>/.argonyx/spec/<ctx.specFileName>` (creating directories), commit it with `deps.commitAccepted` using the architect's `commit_message` (the project's git hooks run; a commit failure rejects the round with the hook output as its finding, returning to step 1 within the shared round counter, and the spec file is not left committed), and return the step result `{ status: "ok", risk, summary, task_count, follow_up_count }` with `artifact` equal to the spec Markdown.
6. Exhausting `max_rounds` applies the step's `on_exhausted` (`fail`, or a punch-out whose resume grants one fresh round budget per spec 09).

`loadPlan(store, runId, stepId)` returns the latest accepted `Plan` and spec text for `execute_plan` and replans. `runPlanRound` is exported with the optional `completedTasks` and `evidence` arguments for spec 12's replan, which additionally enforces the rule `completed_tasks_preserved` (listed in spec 12).

**Run context.** Spec 09's `RunContext` carries `specFileName` (`issue-<alias>-<n>-<slug>.md`), computed by the run manager (spec 13).

## 6. Relevant Files

`packages/argonyx/src/plan/*`, `packages/argonyx/src/issues/*`, `packages/argonyx/test/plan/**`, `packages/argonyx/test/issues/**` (fixture issue bodies, including the examples below), `docs/spec-format.md`.

## 7. Step-by-step breakdown

1. Implement the `Dependencies:` parser with the full table of cases.
2. Implement `validateIssueBody` and its fixtures.
3. Implement the plan schemas and the rules, then scope coverage.
4. Implement the catalog.
5. Implement the plan handler with rounds, reviewers, storage, and the spec file.
6. Register the handler and the `issue_body` guard; write an end-to-end test with a scripted architect and validator.
7. Write `docs/spec-format.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: dependencies
    agent: builder
    description: Implement parseDependenciesLine and legacyDependencyHint with fence stripping and the strict grammar.
    dependencies: []
    acceptance_criteria:
      - "Each case passes: none, #12, #12, #15, case-insensitive label, leading whitespace, label anywhere in the body, absent line"
      - "Each rejection passes: two Dependencies lines, a bare number, a bullet form, a placeholder, text in the value"
      - A Dependencies line inside a fenced block (backtick or tilde, longer closing fence, indented fence) is ignored
      - The word dependencies in prose never triggers the parser
      - A legacy phrase with no Dependencies line returns a hint and with one returns nothing
    scope:
      - packages/argonyx/src/issues/dependencies.ts
      - packages/argonyx/test/issues
  - id: issue-body
    agent: builder
    description: Implement validateIssueBody with final and followup modes and the issue_body guard factory.
    dependencies: [dependencies]
    acceptance_criteria:
      - A fixture issue in the full structure passes; one fixture per rule fails with its code and line
      - Vague terms are flagged only in acceptance criteria and only when the item has no digit
      - A title over 70 characters, a missing Verify line, more than 6 In Scope entries, more than 8 criteria, and an empty Out of Scope each fail
      - Placeholders in the Dependencies line fail in final mode and pass in followup mode
      - Findings from one body are all reported together
    scope:
      - packages/argonyx/src/issues/issue-body.ts
      - packages/argonyx/test/issues
  - id: schemas
    agent: builder
    description: Define the plan, coverage, follow-up, and architect envelope schemas.
    dependencies: []
    acceptance_criteria:
      - A valid ok envelope and a valid blocked envelope parse; an ok envelope without a plan and a blocked envelope without questions are rejected
      - No schema has a commands or validation_commands field
    scope:
      - packages/argonyx/src/plan/schemas.ts
      - packages/argonyx/test/plan
  - id: plan-rules
    agent: builder
    description: Implement the plan rules, scope coverage extraction and matching, and follow_ups validation as pure functions.
    dependencies: [issue-body, schemas]
    acceptance_criteria:
      - Each rule has a passing fixture and a failing fixture and all findings from one plan are reported together
      - A missing id, a duplicated id, an unknown id, or an entry whose tasks are empty or unknown fails scope_coverage naming the id; a wrong or paraphrased requirement text does not fail it
      - extractRequirements assigns AC, SC, and CN ids in document order from the standard sections of the issue
      - A task scoped to a protected path, an absolute path, or a path containing .. fails task_fields
      - A write-capable last task fails validation_task
      - A follow_ups list over the limit, with duplicate keys, or with a placeholder naming a later key fails
    scope:
      - packages/argonyx/src/plan
      - packages/argonyx/test/plan
  - id: intake-support
    agent: builder
    description: Implement the issue_standard check, the IntakeEnvelope schema, and the issue_body guard's handling of a step artifact in final mode.
    dependencies: [issue-body, schemas]
    acceptance_criteria:
      - issue_standard returns conforming for a standard issue, including one with no Dependencies line, and nonconforming with a findings list for a free-form issue
      - An ok intake envelope without an artifact, and a blocked one without questions, are rejected by the schema
      - The issue_body guard returns retry with findings for an ok intake artifact that fails final-mode validation and passes a valid one
    scope:
      - packages/argonyx/src/plan
      - packages/argonyx/src/issues
      - packages/argonyx/test/plan
  - id: catalog
    agent: builder
    description: Implement buildCatalog over plannableAgents.
    dependencies: [schemas]
    acceptance_criteria:
      - Only plannable agents appear, sorted by name, with description, tools, and tier
      - A newly added plannable agent appears with no workflow change
    scope:
      - packages/argonyx/src/plan/catalog.ts
      - packages/argonyx/test/plan
  - id: plan-handler
    agent: builder
    description: Implement runPlanRound, the plan step handler with the shared round counter, reviewers, findings by reference, plan storage, revision recording, and the spec file write.
    dependencies: [plan-rules, catalog]
    acceptance_criteria:
      - A blocked architect result returns status blocked immediately with the questions
      - A plan failing rules returns to the architect with the findings verbatim in the next round and the counter is shared with reviewer rejections
      - Exhausting max_rounds applies on_exhausted and a punch-out resume grants one fresh round budget, and the exhaustion emits a max_rounds limit notice (spec 09)
      - An accepted plan is stored, a plan_revisions row is recorded, and the spec file exists in the worktree at specFileName and is committed with the architect's commit message
      - A commit failure (for example a failing format hook) rejects the round with the hook output as findings and counts against max_rounds
      - Reviewers run with fresh context and receive the spec and plan
    scope:
      - packages/argonyx/src/plan/handler.ts
      - packages/argonyx/src/plan/spec-file.ts
      - packages/argonyx/test/plan
  - id: integration-and-docs
    agent: documenter
    description: Register the handler and the issue_body guard, add an end-to-end test with a scripted architect and reviewer, and write docs/spec-format.md.
    dependencies: [plan-handler]
    acceptance_criteria:
      - A scripted run from an issue body to an accepted plan and spec file passes with the file provider fixture
      - docs/spec-format.md documents the required spec headings, the plan schema, the issue standard, and the Dependencies grammar
    scope:
      - packages/argonyx/test
      - docs/spec-format.md
      - packages/argonyx/src/guards/registry.ts
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [integration-and-docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26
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

Advances S4.1 (the plan documents the task graph and handoffs for each run) and S4.2 (plan rules and reviewers are automated checks between the planning and building steps). It does not provide adversarial review beyond a configured reviewer agent.

## 11. Risks and notes

- The coverage check is deterministic and validates ids only. It proves every extracted requirement is claimed by a task, not that the task really delivers it; the plan reviewer and the QA validator judge that.
- The write-capable-tools heuristic for `validation_task` can misclassify a custom agent; it is a stated rule, not a judgment.
- Reviewers see the spec and plan only; they do not get the architect's reasoning.
