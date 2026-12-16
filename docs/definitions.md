# Definitions

Agents, skills, and workflows are data in directories, not code. They are resolved from three layers, hashed two ways, and validated in one pass. Code: `packages/argonyx/src/definitions/`. Spec: `.argonyx/spec/vibe-arg-04-definitions.md`.

## Formats

All YAML uses block style. Names are lowercase kebab-case (`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`) and unique per kind within a layer.

| Kind | File | Format |
|---|---|---|
| Agent | `agents/<name>/agent.md` | Markdown, YAML front matter, body is the prompt |
| Skill | `skills/<name>/SKILL.md` | Standard Agent Skills format, loaded natively by Pi |
| Workflow | `workflows/<name>/workflow.yaml` | Plain YAML |

Evals live beside a definition in `evals/` (`rubric.md`, `cases/`, `iterations/`). Eval results go to the database, not the directory.

### Agent front matter

| Field | Rule |
|---|---|
| `name`, `description` | required |
| `tier` or `model` | one is required; `model` overrides `tier` |
| `thinking` | optional |
| `tools` | required allowlist, may be empty, no default; every name must be a known tool |
| `skills` | optional list of skill names; each must exist |
| `result` | JSON Schema, `type: object` with `properties` and `required` |
| `plannable` | default `false` |
| `project_context` | default `true` |
| `timeout_seconds` | optional wall-clock limit for one step run |
| `extensions` | an explicit list; none are supported, so a non-empty list is an error |
| `forked_from` | optional `name`, `layer`, `content_hash`; parsed only |

An agent whose result is read by a loop's `until`, a plan reviewer, or a review agent must declare a string `status` property with an `enum`.

### Workflow

Top level: `name`, `steps`, optional `on_failure.actions`, `punch_outs`, `policies`, `limits`. Steps run top to bottom. There is no `goto`, no per-step `next`, and no parallel step. Every step has an `id` (kebab-case) except a `loop`, which is keyed by its own name. A step may carry `if`, and has exactly one of:

- `agent: <name>`, with optional `inputs`, `gates`, `guards` (`pre`, `post`), `timeout_seconds`, `commit`, `context: fresh`, and `scope_from: <plan step id>` (limits the step to the union of that plan's task scopes, enforced by the `scope` guard and the write tools before any commit)
- `plan: { planner, reviewers?, max_rounds, on_exhausted }`
- `execute_plan: <plan step id>`, with optional `policies` (a map from agent name to policy, overriding the workflow `policies` for that agent), `max_replans`, `on_exhausted`
- `loop: <name>`, with `max_iterations`, `until`, `on_exhausted`, `steps`
- `punch_out: <name>`
- `check: <name>` (the MVP check is `issue_standard`, whose `status` is `conforming` or `nonconforming`)
- `actions: [<action>]`, where an action is a name or a single-key mapping such as `set_marker: { marker: done }`

`on_exhausted` is `fail` or a declared punch-out name.

### Conditions

The only form is `${{ steps.<id>.result.<field> <op> <literal> }}`. `<op>` is `==` or `!=`. `<literal>` is a single-quoted string, `true`, `false`, or a number. There is no expression language. The field must be an enum or boolean in the source agent's `result` schema. A condition may reference only an earlier step. A step inside a loop counts as earlier than the steps after the loop, and is visible to later steps in the loop body and to the loop's `until`, but not to the loop's own `if`.

An `if` may also be a non-empty list of conditions, written as a YAML list. It is an AND: the step runs only when every item holds. A list item that refers to a step with no result is false.

Inside a loop body, a condition may refer to a later step of the same loop body (for example, a `fix` step's result read by an earlier `qa-stalled` step). It reads that step's result from the previous iteration, and is false on the first iteration, when there is none. A later step outside the loop, or in another loop, is still rejected (`condition_later_step`). A step skipped in one iteration keeps its earlier result.

## Layers

| Layer | Source | Read |
|---|---|---|
| `project` | `projects/<alias>/` in the config folder | from disk, when the watcher starts |
| `user` | `agents/`, `skills/`, `workflows/` in the config folder | from disk, when the watcher starts |
| `built_in` | `packages/argonyx/library/` | the upstream that `init` and `update` copy from |

The closest layer wins per kind and name, and each loaded definition records its provenance: layer, locator, and both hashes. The loader reads local files only. `argonyx init` copies every built-in into the user layer with a `forked_from` record, so after `init` the copies are what runs use, because a copy shadows its built-in; see [configuration](configuration.md) for `update`. It never reads `~/.pi` or any other machine configuration.

`library.yaml` in the built-in library holds `schema_version`. When it differs from the version the running Argonyx expects, loading returns a fatal `library_version_mismatch` problem and a run must not start. Restart Argonyx after an update.

A definition that fails to parse is reported and left out of the set. Other files still load.

## Hashes

| Hash | Covers | Use |
|---|---|---|
| `content_hash` | sha-256 of `<relative path>\0<LF-normalized bytes>\0` for the definition's own files in sorted path order, excluding `evals/` | audit identity |
| `status_hash` | sha-256 of `content_hash`, then `evals/rubric.md` and `evals/cases/**` in sorted path order, then `<kind>:<name>\0<status_hash>\0` for every referenced definition, sorted | change detection; eval pass status is keyed on it |

An agent references its skills. A workflow references every agent it names (steps, planners, reviewers, review and diagnostic agents) and those agents' skills. Iteration logs and result files never enter a hash. Changing a referenced definition changes the referencing definition's `status_hash` and not its `content_hash`. A reference cycle is reported as `definition_cycle`.

`builtInLibraryHash` is the sha-256 over the sorted built-in files.

## Validation

`argonyx validate [--project <alias>] [--user-library <path>] [--json]` loads and validates every layer, and also checks `settings.yaml` and the `projects/<alias>/settings.yaml` of the `--project` (else every registered project) for invalid YAML and values (unknown keys are warnings). It prints every error and warning with its locator and exits 1 on any error. `--project` reads that project's overrides from `projects/<alias>/` in the config folder. `--user-library` is a folder to read instead of the config folder. The tier check uses the active profile: each tier an agent uses that the profile does not map is an `unknown_tier` error. Without a config folder, tiers are not checked and validate prints one `tiers_not_checked` notice.

Load problems (missing required fields, unknown keys as warnings, duplicate names in a layer, loops and plans without their bounds, a bad `extensions` list) and validator rules arrive in one report.

| Rule | Error codes |
|---|---|
| 1 Required fields; unknown keys warn | `missing_field`, `invalid_field`, `unknown_key` (warning) |
| 2 Names | `invalid_name`, `name_directory_mismatch` (a definition's `name` must equal its directory name; a mismatching definition is reported and skipped), `duplicate_name` |
| 3 Agents | `unknown_tool`, `unknown_skill`, `missing_model_or_tier`, `unknown_tier`, `extensions_unsupported` |
| 4 Result schemas | `invalid_result_schema`, `missing_status_enum` |
| 5 References | `duplicate_step_id`, `unknown_check`, `unknown_agent`, `invalid_execute_plan`, `unknown_punch_out`, `unknown_action`, `unknown_guard`, `invalid_guard` |
| 6 Conditions | `invalid_condition`, `condition_unknown_step`, `condition_later_step`, `condition_no_result`, `condition_unknown_field`, `condition_field_type`, `condition_literal` (the literal must be in the field's enum, a boolean for a boolean field, or one of a check's status values) |
| 7 Bounds | `missing_field` for `max_iterations`, `until`, `on_exhausted`, `max_rounds`; `invalid_field` for a non-positive value |
| 8 Planners | `planner_plannable` |
| 9 Plan before execute | `no_plan_step` |

Workflow security rules are a separate check that runs in the same report. They are configuration validation and do not change the table above. See [workflow security rules](workflow-security.md).

## Known names

The MVP name sets live in `src/definitions/known-names.ts`: tools, guards (and the `gates_run:` and `gates_verify:` prefixes), checks, and actions. Specs 10, 11, and 15 each test that their registry resolves exactly these names.
