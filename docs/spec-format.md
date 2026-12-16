# Spec format

What the `plan` step produces and checks: the architect's spec, the structured plan, the issue standard, and the `Dependencies:` grammar. Code: `packages/argonyx/src/plan/` and `packages/argonyx/src/issues/`.

## The architect's result

The architect returns an envelope (`ArchitectEnvelope`).

| Field | Meaning |
|---|---|
| `status` | `ok` or `blocked`. |
| `risk` | `low`, `medium`, or `high`. |
| `summary` | One short paragraph. |
| `plan` | Required when `ok`. See below. |
| `artifact` | Required when `ok`. The spec Markdown. |
| `commit_message` | Required when `ok`. A Conventional Commit message for adding the spec file. |
| `commit_type` | Optional. `feat`, `fix`, `refactor`, `docs`, `test`, `perf`, `build`, `ci`, or `chore` (default `chore`). Stored in the plan only; the PR title does not use it (see [actions](actions.md#open_pull_request)). |
| `questions` | Required and non-empty when `blocked`, with no plan. |

A `blocked` result ends the step at once with `status: blocked` and the questions. The workflow routes it to a punch-out. The planner never writes to the tracker or edits the issue.

## Spec Markdown

The spec is readable Markdown with three required `##` headings.

- `## Scope Coverage`: a table with columns `#`, `Requirement`, `Delivered by`. It has one row per `coverage` entry and cites only task ids that exist.
- `## Deferred work`: its text must be `none` (case-insensitive, a trailing period is allowed).
- `## Tasks`: the task breakdown.

The structured `coverage` array is authoritative. The table is its readable rendering.

## The plan

```ts
PlanTask = { id: kebab, agent, description, dependencies: string[],
             acceptance_criteria: string[] (min 1), scope: string[] (min 1) }
Coverage = { requirement_id, requirement, tasks: string[] (min 1) }
FollowUp = { key: kebab, title, body, epic }
Plan     = { summary, tasks: PlanTask[] (min 1), coverage: Coverage[], follow_ups?: FollowUp[] }
```

A plan carries no commands. A task `scope` is a list of repo-relative globs: no `..`, no leading `/`, no drive letter, and nothing that matches a project `protected_paths` glob.

## Requirement ids

The engine assigns ids from the issue body, in document order, and passes them to the architect as `requirements`:

- `AC<n>`: each numbered item under `## Acceptance Criteria`.
- `SC<n>`: each list item under `### In Scope`.
- `CN<n>`: each list item under `## Constraints`.

`coverage` must hold exactly one entry per id, each with at least one existing task. Only ids are checked. The `requirement` text is for readers and is not validated.

## Plan rules

Run on every plan, and all findings are reported together:
`schema`, `agents_exist`, `dependencies`, `task_fields`, `scope_coverage`, `deferred_none`, `validation_task`, `table_matches_coverage`, `commit_message`, `follow_ups`.

`validation_task`: when any task's agent has `write`, `edit`, or `bash`, the last task in dependency order must be assigned to an agent with none of those tools.

## Rounds

A rejected plan returns to the architect with the findings verbatim. Rule failures, reviewer rejections, and a rejected commit of the spec file share one counter, `max_rounds`. When it runs out, `on_exhausted` applies (`fail`, or a punch-out whose approval grants one fresh budget) and a `max_rounds` limit notice is emitted.

An accepted plan is stored, recorded in `plan_revisions`, written to `<worktree>/.argonyx/spec/<specFileName>`, and committed with the architect's `commit_message` (the project's git hooks run).

## The issue standard

`validateIssueBody(body, { mode })`, with modes `final` (no placeholders), `followup` (`#{key}` allowed in `Dependencies:`), and `input` (a human issue: the `Dependencies:` line is optional). Rules, all outside fenced code:

1. Exactly one `# ` title before any `##`, at most 70 characters.
2. `## Problem Statement` and `## Context` (non-empty), then `## Scope` with `### In Scope` and `### Out of Scope` in that order, then `## Acceptance Criteria`, then optional `## Constraints`.
3. In Scope has at most 6 items. Out of Scope has at least 1.
4. Acceptance Criteria has 1 to 8 numbered items, each followed by an indented `Verify:` line.
5. Each Constraints item has a `Verify:` line.
6. A criterion that uses `properly`, `appropriate(ly)`, `gracefully`, `fast`, `robust`, `as needed`, `etc.`, or `should work` must also contain a digit.
7. A valid `Dependencies:` line is present (`Dependencies: none` is the explicit form).
8. No provenance marker or hash line (`sha256:`, `<!-- hash`, `provenance:`).

The `issue_standard` check runs the `input` mode and returns `conforming` or `nonconforming` with the findings. The `issue_body` guard validates an intake result's `artifact` in `final` mode.

## The `Dependencies:` grammar

A line that starts with `Dependencies:` (case-insensitive, leading whitespace allowed), anywhere in the body and outside fenced code. The value is `none`, or `#<number>` references separated by commas. There is exactly one such line, or none (none means no dependencies).

| Input | Result |
|---|---|
| `Dependencies: none` | no dependencies |
| `Dependencies: #12, #15` | 12 and 15 (duplicates collapse) |
| two `Dependencies:` lines | `multiple_lines` |
| `Dependencies: 88`, `- #88`, or prose | `bad_reference` |
| `Dependencies: #{key}` | `unresolved_placeholder` |
| `Depends on Issue #7` with no `Dependencies:` line | not parsed and blocks nothing; `legacyDependencyHint` returns the phrase so a caller (spec 14) can raise a `dependency_hint` warning |
