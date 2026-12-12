# Add a workflow security validator

Issue: "Workflow security validator" (project alias `arg`).

## Goal

Add a pure, deterministic validator that flags workflow patterns that weaken Argonyx's security model. It returns typed findings and runs in both existing configuration-validation paths. A project can raise a rule's severity to error through project settings.

Maintainer clarifications that bind this spec:
- The validator is configuration validation. It is not a skill or agent eval tool, and Stage 3 evals mean something different. No code, test, doc or message for this work calls the validator an "eval", and no file written for this work contains the word "eval" at all (the docs page says "configuration validation" and nothing more on the subject). SC4 ("definition eval path") is delivered through the existing configuration validation paths: `validateDefinitions` as called from `packages/argonyx/src/cli/validate.ts` (the `validate` command) and from `packages/argonyx/src/runs/engine-wiring.ts` (`checkRunDefinitions`, called at run start in `runs/manager.ts`). `definitions/hash.ts` only hashes eval files and no eval runner exists, so neither is touched.
- Rule 5 covers unused punch-out definitions that no step can reach.

Stage criteria advanced (`docs/maturity-model/stage-4.md`):
- Section 1, Workflow Definition: "Handoffs and branching logic documented".
- Section 2, Guardrails: "Guardrails sit **between** steps, not inside them" and "Must be automated: human review between steps is Stage 2, not Stage 4".
- Section 3, Punch-Out Evidence: "Explicit human decision points where the workflow must stop for sign-off" and "Punch-out points that exist on paper but were never tested do NOT qualify".

The final validator must quote these against the current text of `stage-4.md` and report any mismatch.

## Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| AC1 | `${{ run.input }}` in an agent step's `inputs` yields a finding naming step path and what to change | validator-core |
| AC2 | A workflow with none of the flagged patterns yields no findings (every built-in workflow) | validator-core |
| AC3 | Severity can be raised to error through project settings; unknown rule id warns and does not fail | settings-severity, wire-validation |
| AC4 | Each rule has a documented id, rationale and fix | docs-page |
| AC5 | Deterministic, no I/O or network | validator-core |
| SC1 | Typed findings, never thrown for an expected finding | validator-core |
| SC2 | The five first rules | validator-core |
| SC3 | Run the validator when a definition set loads | wire-validation |
| SC4 | Run it in the second validation path (configuration validation) | wire-validation |
| SC5 | Findings surface as warnings; project can raise to error | settings-severity, wire-validation |
| SC6 | Documentation page with each rule and rationale | docs-page |
| CN1 | Deterministic, no LLM | validator-core, final-validation |
| CN2 | Expected outcomes returned, never thrown | validator-core |
| CN3 | Settings additive: defaults in code, unknown keys warn | settings-severity |
| CN4 | Spec names exact stage criteria | final-validation |

## Deferred work

none

## Design

Module `packages/argonyx/src/definitions/workflow-security.ts`, exported from `definitions/index.ts`. A pure function over an in-memory `DefinitionSet` (types in `definitions/resolve.ts` and `schemas.ts`). It imports no fs, network, agent or Pi module.

Types: `WorkflowFinding { id, severity: "warning" | "error", stepPath, message, change }`, `WORKFLOW_RULE_IDS`, and `validateWorkflowSecurity(set, options?)`. `options.severities` maps rule id to severity; the default is `warning`, set in code. Findings are ordered by workflow name, then step order (depth first), then rule order. Step paths reuse the locator format of `definitions/validate.ts` (for example `steps[2].steps[0]`).

Definitions used by the rules:
- Post guard: any entry in an agent step's `guards.post`, whether a built-in name (`schema`, `scope`, `no_binaries`, `issue_body`, `gates.after_each_task`, `gates.final`, `gates_run:`, `gates_verify:`, `pause_on_replan:`) or a command guard. Entries in `guards.pre` do not count.
- Write tools: the agent's `tools` list contains any of `edit`, `write` or `bash` (`bash` can write files). `read`, `grep`, `find`, `ls` do not count.
- Rules 2, 3 and 4 inspect `AgentStep` nodes only, including those nested in loops. Agents run by `execute_plan` take their guards from `policies` and are not checked by these rules.
- Scope guard (rule 3): an entry equal to `scope` in the step's `guards.post`.
- Reach (rule 5): a declared punch-out name is reached if any of these names it: (a) a `punch_out` step; (b) a loop step's `on_exhausted`; (c) an `execute_plan` step's `on_exhausted`; (d) a `plan` step's `plan.on_exhausted`; (e) a `pause_on_replan:<name>` entry in an agent step's `guards.pre` or `guards.post`, in an `execute_plan` step's `policies`, or in the workflow-level `policies` guards. The value `fail` is not a punch-out name. Steps nested in loops count.

Rule ids:
1. `run_input_as_named_input`: an agent step `inputs` value references `${{ run.input }}`. Change: drop the named input so the fenced run-input block carries it.
2. `write_tools_without_post_guard`: an agent step whose agent has write tools and no post guard.
3. `commit_without_scope_guard`: a `commit: true` step with no scope guard.
4. `agent_step_without_gates_or_guard`: an agent step with neither `gates` nor a post guard.
5. `unreachable_punch_out`: a declared punch-out that nothing reaches.

Project settings: add an optional `workflow_rules` map (rule id to `warning` or `error`) to `ProjectSettings` and `PROJECT_SHAPE` in `config/project-settings.ts`. Default is empty. An id outside `WORKFLOW_RULE_IDS` produces a settings warning, never an error. Unknown top-level keys keep their existing warning behavior.

Wiring: `validateDefinitions` stays unchanged. A small adapter converts findings into the existing `Issue` shape (warning severity into `warnings`, error severity into `errors`). It is called from `cli/validate.ts` and `runs/engine-wiring.ts` with the project's severity map.

Test I/O policy (AGENTS.md allows measuring repo-shipped artifacts): tests that run the validator on fixtures (AC1, per-rule, determinism, severity) use in-memory definitions only, with no fs, git or network. Exactly three tests may read the repository's own files, read-only: (1) the built-in workflow test (AC2) obtains the shipped library through `loadLibrary()` in `test/library/support.ts` (`FsSource` over `packages/argonyx/library/`), then runs the validator on the loaded set, which must give an empty list; (2) the import-boundary test (CN1) reads the validator module source; (3) the docs test reads `docs/workflow-security.md`. None uses the network or runs git.

Tests are written from the acceptance criteria first, per AGENTS.md.

## Tasks

### validator-core
Description: Write tests first, then implement `definitions/workflow-security.ts` with the five rules, the typed finding, the severity option, and the definitions above. Export from `definitions/index.ts`. Rule 5 needs one test case per reach form (a) to (e) showing no finding, plus an unreachable case showing a finding.
Acceptance criteria:
- An in-memory workflow using `${{ run.input }}` in an agent step's `inputs` returns a finding with id `run_input_as_named_input`, the exact step path, and a non-empty `change` string (AC1).
- One test per rule asserts a returned finding and no thrown exception (CN2, SC1); rules 2 and 4 each have a case with a command-guard post entry showing no finding and a `guards.pre`-only case showing a finding.
- Rule 5 has five no-finding tests (punch_out step, loop `on_exhausted`, `execute_plan` `on_exhausted`, `plan.on_exhausted`, `pause_on_replan:<name>` guard) and one finding test.
- The validator run on the loaded built-in library set (via `loadLibrary()`) returns an empty list (AC2).
- Two runs on the same in-memory input return deeply equal findings (AC5).
- A test reads the module source and asserts it contains no import of `node:fs`, `node:net`, `node:http`, `node:https`, `fetch`, Pi packages, or modules under `src/agents` or the session runner (CN1, AC5).
Scope: `packages/argonyx/src/definitions/workflow-security.ts`, `packages/argonyx/src/definitions/index.ts`, `packages/argonyx/test/definitions/workflow-security.test.ts`
Agent: builder. Dependencies: none.

### settings-severity
Description: Write tests first, then add optional `workflow_rules` to project settings (type, shape, empty default). An unknown rule id yields a warning from `parseProjectSettings`; an invalid severity value follows the existing shape-error behavior.
Acceptance criteria:
- Settings with no validator keys parse with an empty `workflow_rules` default and no warnings (CN3).
- Settings raising a known rule to `error` expose `error` for that rule (AC3).
- Settings with an unknown rule id yield exactly one warning and zero errors (AC3).
- Settings with an unknown top-level key yield a warning and zero errors (CN3).
Scope: `packages/argonyx/src/config/project-settings.ts`, `packages/argonyx/test/config/**`
Agent: builder. Dependencies: validator-core.

### wire-validation
Description: Write tests first, then run the validator in `cli/validate.ts` and `checkRunDefinitions` in `runs/engine-wiring.ts`, passing the project's severity map (adjust `runs/manager.ts` only to pass it through). Convert findings to the existing issue format.
Acceptance criteria:
- `checkRunDefinitions` with a risky in-memory fixture reports the finding in `warnings` by default (SC3, SC5).
- The same fixture with the rule raised to `error` reports it in `errors` (AC3, SC5).
- The validate command path reports findings the same way (SC4).
- No changed source, test or message contains the word "eval" for the validator.
Scope: `packages/argonyx/src/cli/validate.ts`, `packages/argonyx/src/runs/engine-wiring.ts`, `packages/argonyx/src/runs/manager.ts`, `packages/argonyx/test/cli/**`, `packages/argonyx/test/runs/**`
Agent: builder. Dependencies: validator-core, settings-severity.

### docs-page
Description: Write `docs/workflow-security.md`. For each rule give the id, rationale and fix; define post guard, write tools and punch-out reach as in the Design; document the `workflow_rules` setting; state that this is configuration validation. Do not use the word "eval" anywhere in the page. Link it from `docs/definitions.md` or `docs/engine.md`. Add a test asserting every id in `WORKFLOW_RULE_IDS` appears in the page.
Acceptance criteria:
- The page lists all five rule ids, each with a rationale and a fix (AC4, SC6).
- A unit test fails when a registered rule id is missing from the page (AC4).
- The page states that this is configuration validation and contains no occurrence of the word "eval" (case-insensitive), checked by the same test.
Scope: `docs/workflow-security.md`, `docs/definitions.md`, `docs/engine.md`, `packages/argonyx/test/definitions/workflow-security-docs.test.ts`
Agent: documenter. Dependencies: validator-core, settings-severity.

### final-validation
Description: Read-only check of the whole change against this spec. Confirm each criterion has a named test, the validator has no I/O, agent or network imports, only the three permitted tests read repository files, the Stage 4 criteria quoted in the Goal match the current text of `docs/maturity-model/stage-4.md`, and no changed file uses "eval" for the validator.
Acceptance criteria:
- Each of AC1 to AC5 and CN1 to CN4 is traced to a test or document, and gaps are reported.
- No file outside the task scopes changed.
Scope: `packages/argonyx/**`, `docs/**`
Agent: validator. Dependencies: validator-core, settings-severity, wire-validation, docs-page.

## Machine-readable plan

```argonyx-plan
tasks:
  - id: validator-core
    agent: builder
    description: Write tests first, then implement definitions/workflow-security.ts with the five rules, the typed finding, the severity option, and the definitions, and export it from definitions/index.ts.
    dependencies: []
    acceptance_criteria:
      - A run.input named input returns a finding with id, exact step path, and a non-empty change string (AC1)
      - One test per rule asserts a returned finding and no thrown exception (CN2, SC1)
      - Rule 5 has five no-finding tests, one per reach form, and one finding test
      - The validator run on the loaded built-in library returns an empty list (AC2)
      - Two runs on the same in-memory input return deeply equal findings (AC5)
      - The module source has no filesystem, network, Pi, agent or session runner imports (CN1, AC5)
    scope:
      - packages/argonyx/src/definitions/workflow-security.ts
      - packages/argonyx/src/definitions/index.ts
      - packages/argonyx/test/definitions/workflow-security.test.ts
  - id: settings-severity
    agent: builder
    description: Write tests first, then add the optional workflow_rules map to project settings, with an empty default and a warning for unknown rule ids.
    dependencies:
      - validator-core
    acceptance_criteria:
      - Settings with no validator keys parse with an empty workflow_rules default and no warnings (CN3)
      - Raising a known rule to error exposes error for that rule (AC3)
      - An unknown rule id yields exactly one warning and zero errors (AC3)
      - An unknown top-level key yields a warning and zero errors (CN3)
    scope:
      - packages/argonyx/src/config/project-settings.ts
      - packages/argonyx/test/config
  - id: wire-validation
    agent: builder
    description: Write tests first, then run the validator in cli/validate.ts and checkRunDefinitions with the project's severity map, converting findings to the existing issue format.
    dependencies:
      - validator-core
      - settings-severity
    acceptance_criteria:
      - checkRunDefinitions reports a risky fixture in warnings by default (SC3, SC5)
      - The same fixture with the rule raised to error is reported in errors (AC3, SC5)
      - The validate command path reports findings the same way (SC4)
    scope:
      - packages/argonyx/src/cli/validate.ts
      - packages/argonyx/src/runs/engine-wiring.ts
      - packages/argonyx/src/runs/manager.ts
      - packages/argonyx/test/cli
      - packages/argonyx/test/runs
  - id: docs-page
    agent: documenter
    description: Write docs/workflow-security.md with each rule's id, rationale and fix, the definitions, and the workflow_rules setting, link it from an existing docs page, and add a test that every rule id appears in it.
    dependencies:
      - validator-core
      - settings-severity
    acceptance_criteria:
      - The page lists all five rule ids, each with a rationale and a fix (AC4, SC6)
      - A unit test fails when a registered rule id is missing from the page (AC4)
      - The page states that this is configuration validation
    scope:
      - docs/workflow-security.md
      - docs/definitions.md
      - docs/engine.md
      - packages/argonyx/test/definitions/workflow-security-docs.test.ts
  - id: final-validation
    agent: validator
    description: Read-only check of the whole change against this spec.
    dependencies:
      - validator-core
      - settings-severity
      - wire-validation
      - docs-page
    acceptance_criteria:
      - Each of AC1 to AC5 and CN1 to CN4 is traced to a test or document, and gaps are reported
      - No file outside the task scopes changed
    scope:
      - packages/argonyx
      - docs
```

## Validation

Run from the repository root:

```
pnpm build
pnpm check
```

`pnpm check` runs the format check, lint, typecheck and unit tests. The integration suite is not part of this change.
