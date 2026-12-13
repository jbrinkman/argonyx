# Require spec header, validation and plan block

## Goal
Every generated spec carries the header (`Issue:`, `project_id`, alias), a `## Validation` section and the machine-readable plan block that AGENTS.md requires, and a plan rule rejects a spec that lacks them. This closes the gap seen in PR #82, where only Deferred work and Scope Coverage were checked.

## Scope Coverage
| # | Requirement | Delivered by |
|---|---|---|
| AC1 | A written spec starts with a header naming the issue, `project_id` and alias, and ends with a plan block equal to the validated `plan` | t1 |
| AC2 | A spec without a `## Validation` section fails the new rule with a finding that names the section | t2 |
| AC3 | A spec with a Validation section, header and plan block passes the new rule | t2 |
| AC4 | The architect prompt describes the Validation section and permits commands there only | t3 |
| SC1 | `writeSpecFile`: the engine prepends the header and appends the plan block, serialized from the validated `plan` | t1 |
| SC2 | Architect prompt: add a `## Validation` section copying the issue's `Verify:` commands; the ban on commands in plan tasks and follow-ups stays | t3 |
| SC3 | `runPlanRules`: a new rule rejects a spec lacking the Validation section, or whose written form lacks the header or plan block; findings go back to the architect | t2 |
| CN1 | Plans still carry no shell commands; commands belong only in the spec's Validation section | t3, t4 |

## Deferred work
none

## Design
- `writeSpecFile` lives in `packages/argonyx/src/plan/spec-file.ts` and is called from `handler.ts` (line ~399) with `envelope.artifact`. Add a pure `composeSpec` in `spec-file.ts` (inputs: artifact, issue key, project_id, alias, validated plan; output: header, artifact, fenced plan block as JSON). The handler writes the composed text.
- `RunContext` (`src/engine/types.ts`) has `projectId` and `specFileName` but no alias. Add `projectAlias`, populated in `src/runs/manager.ts` from `project.record.alias` (where `specFileName` is built) and in the engine test harness.
- New rule in `src/plan/rules.ts`: requires a non-empty `## Validation` section; the finding names `## Validation`. `PlanRuleContext` gains optional header data; when present, the rule composes the written form and checks it starts with the header and ends with a plan block that parses to a plan equal to `plan`. `handler.ts` and `replan.ts` (both call `runPlanRules`) pass it, so findings return to the architect.
- Architect prompt step 4 adds `## Validation` between Design and Tasks, copying the issue's `Verify:` commands; commands are allowed there only. The prompt states the engine adds the header and plan block. The ban on commands in plan tasks and follow-ups stays.
- Test fixtures that build specs need a Validation section.
- Untouched: existing specs, the validator agent prompt, `src/guards/`.

## Validation
- Run `pnpm --filter @argonyx/argonyx test plan`
- Run `pnpm --filter @argonyx/argonyx test library`
- Run `pnpm check`

## Tasks
### t1 (builder): compose the written spec
Add `composeSpec`, use it when writing the spec, add `projectAlias` to `RunContext`.
Acceptance criteria:
- A test shows the written spec starts with lines naming the issue key, `project_id` and alias, and ends with a plan block parsing to a plan deep-equal to the validated `plan`.
- `RunContext` has `projectAlias`, set from the project record alias.
Scope: packages/argonyx/src/plan/spec-file.ts, packages/argonyx/src/plan/handler.ts, packages/argonyx/src/engine/types.ts, packages/argonyx/src/runs/manager.ts, packages/argonyx/test/**

### t2 (builder): spec structure rule
Add the rule to `runPlanRules`, wire header data from handler and replan, update fixtures.
Acceptance criteria:
- A spec without `## Validation` yields a finding containing the text `## Validation`.
- A spec with Validation, header and plan block yields zero findings from the new rule.
- A written form lacking the header or plan block yields a finding.
- Findings from the rule are returned to the architect in handler and replan paths.
Scope: packages/argonyx/src/plan/rules.ts, packages/argonyx/src/plan/handler.ts, packages/argonyx/src/plan/replan.ts, packages/argonyx/test/**
Depends on: t1

### t3 (builder): architect prompt
Edit step 4 of the architect prompt to add `## Validation`, command permission there only, and engine-owned header and plan block.
Acceptance criteria:
- A library test asserts the prompt names `## Validation` and states commands are allowed only there.
- The prompt still forbids commands in plan tasks and follow-ups.
Scope: packages/argonyx/library/agents/architect/**, packages/argonyx/test/**

### t4 (validator): validate the whole change
Acceptance criteria:
- Every requirement id AC1-AC4, SC1-SC3, CN1 maps to a passing test or prompt text.
- No files outside the stated scopes changed; `src/guards/` and the validator prompt are unchanged.
Scope: packages/argonyx/**
Depends on: t1, t2, t3
