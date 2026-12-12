# Workflow security rules

Workflow security rules are configuration validation. They are a deterministic check over workflow definitions that flags patterns weakening Argonyx's security model. They read definitions in memory, make no model call, and do no I/O. Code: `packages/argonyx/src/definitions/workflow-security.ts`. Rule ids: `WORKFLOW_RULE_IDS` in the same module.

Each finding has an id, a severity, a step path (for example `steps[2].steps[0]`, or `punch_outs.<name>` for rule 5), a message naming the workflow, and a `change` text saying what to edit.

## Terms

- **Post guard**: any entry in an agent step's `guards.post`. That covers built-in names (`schema`, `scope`, `no_binaries`, `issue_body`, `gates.after_each_task`, `gates.final`, `gates_run:<name>`, `gates_verify:<name>`, `pause_on_replan:<name>`) and command guards. Entries in `guards.pre` do not count.
- **Write tools**: an agent whose `tools` list contains `edit`, `write`, or `bash`. `bash` can write files. `read`, `grep`, `find`, and `ls` do not count.
- **Scope guard**: the entry `scope` in an agent step's `guards.post`.
- **Punch-out reach**: a declared punch-out is reached when one of these names it:
  - a `punch_out` step;
  - a `loop` step's `on_exhausted`;
  - an `execute_plan` step's `on_exhausted`;
  - a `plan` step's `plan.on_exhausted`;
  - a `pause_on_replan:<name>` entry in an agent step's `guards.pre` or `guards.post`, in an `execute_plan` step's `policies`, or in the workflow-level `policies` guards.

  The value `fail` is not a punch-out name. Steps nested in loops count.

Rules 2, 3 and 4 check `agent` steps only, including those nested in loops. Agents run by `execute_plan` take their guards from `policies` and are not checked by these rules.

## Rules

### `run_input_as_named_input`

An agent step's `inputs` has a value that references `${{ run.input }}`.

- **Rationale.** The run input reaches the agent in the fenced untrusted-data block. A named input is passed as exact content under its own name, outside that block, so raw issue text would reach the prompt as plain text.
- **Fix.** Remove the named input. The run input already reaches the agent inside the fenced block.
- **Default severity:** warning.

### `write_tools_without_post_guard`

An agent step runs an agent with write tools (see Terms) and the step has no post guard.

- **Rationale.** Nothing checks what a writing agent produced before the workflow moves on.
- **Fix.** Add a post guard to `guards.post` of the step, such as `schema`, `scope`, or a command guard.
- **Default severity:** warning.

### `commit_without_scope_guard`

A step with `commit: true` has no `scope` entry in `guards.post`.

- **Rationale.** A commit can include files outside the plan unless the `scope` guard checks them against the plan's task scopes.
- **Fix.** Add `scope` to `guards.post` of the step.
- **Default severity:** warning.

### `agent_step_without_gates_or_guard`

An agent step has neither `gates` nor a post guard.

- **Rationale.** The step's output is accepted without a deterministic check.
- **Fix.** Set `gates` on the step, or add a post guard such as `schema` to `guards.post`.
- **Default severity:** warning.

### `unreachable_punch_out`

A punch-out declared in `punch_outs` is not reached by any step (see Punch-out reach).

- **Rationale.** A punch-out that no step can reach is a human decision point that exists on paper only. It never pauses a run, so it cannot provide the sign-off it names.
- **Fix.** Add a `punch_out` step, an `on_exhausted`, a plan `on_exhausted`, or a `pause_on_replan:<name>` guard that names the punch-out. Or remove it from `punch_outs`.
- **Default severity:** warning.
- **Finding location.** The step path is `punch_outs.<name>`.

## Severity and the `workflow_rules` setting

Every rule defaults to `warning`. A project raises a rule to `error` in `projects/<alias>/settings.yaml`:

```yaml
workflow_rules:
  run_input_as_named_input: error
```

- Each key is a rule id from the table above, and each value is `warning` or `error`.
- The default is an empty map, so every rule reports `warning`.
- An id that is not a registered rule produces a settings warning and is ignored. It does not fail settings loading.
- A value other than `warning` or `error` is a settings error for that entry.

`argonyx validate --project <alias>` prints the findings with their locators, using that project's `workflow_rules`. Its exit code is 1 when any finding has severity `error`. Without `--project`, validation does not apply project severity overrides, so every rule reports `warning` and the exit code can be 0 while the project's own validation reports an error. Run start uses the same findings: `warning` findings are reported as warnings, and `error` findings are reported as errors. See [definitions](definitions.md#validation) for the validation command and [engine](engine.md) for how workflow steps and guards run.
