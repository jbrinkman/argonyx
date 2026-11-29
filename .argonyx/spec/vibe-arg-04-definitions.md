# vibe-arg-04: Definitions

Status: draft for owner review
Issue: #5
Epic: mvp
Depends on: vibe-arg-01
Read first: `.argonyx/spec/README.md`

## 1. Goal

Define and load Argonyx's definitions: agents, skills, and workflows as data in directories, resolved from three layers (project, user library, built-in), hashed two ways, and validated in one pass. After this spec, the engine and planner can ask for a validated `DefinitionSet` with full provenance and never touch files directly, and `argonyx validate` reports every problem in a definition set at once.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Agents and skills are Markdown with YAML front matter (the body is the prompt). Workflows are plain YAML. Definitions are data, not code. All YAML in the repo uses block style. |
| D2 | Each definition is a directory: `agents/<name>/agent.md`, `skills/<name>/SKILL.md`, `workflows/<name>/workflow.yaml`. Evals live beside it in `evals/` (`rubric.md`, `cases/`, `iterations/`). Eval results go to the DB (Stage 3, not this spec). Names are lowercase kebab-case, unique per kind. |
| D3 | Three layers: the project's `.argonyx/` (read from the run's worktree), the user library (the private config repo, read from its default branch through git, with the commit SHA recorded), and the built-in library shipped inside the running Argonyx version (`packages/argonyx/library/`, read in place and never copied). The closest layer wins per kind and name. |
| D4 | Skills use the standard Agent Skills format (`SKILL.md`), loaded natively by Pi and referenced by agents by name. A skill is a definition kind with its own evals, override, and fork. |
| D5 | Two hashes. `content_hash` is audit identity: strict, one definition's own files, line endings normalized to LF. `status_hash` is change detection: own content plus eval rubric and cases plus the hashes of referenced skills and agents, excluding iteration logs and results; eval pass status is keyed on it. |
| D6 | Agent fields (MVP): `name`, `description`, `tier` or explicit `model` (`model` overrides `tier`), optional `thinking`, `tools` (required explicit allowlist, may be empty, no default), optional `skills`, `result` (JSON Schema envelope), optional `plannable` (default false), optional `project_context` (default true), `timeout_seconds` (optional: the wall-clock limit for one step run of this agent; a step's own `timeout_seconds` overrides it; both are capped by the ceiling in spec 08). The body is the prompt. Extensions are an explicit list only; none are supported in the MVP, so a non-empty `extensions` is a validation error. |
| D7 | No LLM orchestrator. A workflow is an ordered list of steps run top to bottom. Control flow is limited to `if` on a step, a bounded `loop`, and a `punch_out` step. No `goto`, no per-step `next`, no parallel steps. Step types: agent step, `check`, `plan`, `execute_plan`, `loop`, `punch_out`, `actions`. `if` applies to any step, including a `loop`. |
| D8 | `if` and `until` are field comparisons on a validated step result, referencing an enum or boolean field that the source agent's result schema declares. No expression language. The validator rejects references to undeclared fields and to later steps. |
| D9 | `forked_from` (name, layer, content hash) is an optional agent, skill, and workflow field recorded by a later `fork` command. This spec only parses it. |
| D10 | Built-in definitions carry a schema version (`library.yaml`). A run refuses to start when the engine's expected version and the library's disagree, with a message to restart Argonyx after an update. |
| D11 | One validation pass reports all errors together. |
| D12 | The loader reads local files and git objects only. It never reads `~/.pi` or any other machine configuration. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | Typed schemas for agent, skill, and workflow definitions including every field in D6 and D7 | `schemas` |
| R2 | A `DefinitionSource` abstraction with a filesystem implementation and a git-ref implementation (user library at the default branch with commit SHA) | `sources` |
| R3 | Layered resolution, closest wins, with per-definition provenance (layer, path or ref, hashes, `forked_from`) | `resolve` |
| R4 | `content_hash` and `status_hash` as specified | `hashing` |
| R5 | One-pass validation covering the rules in section 5 | `validator` |
| R6 | Built-in schema version check | `resolve` |
| R7 | `argonyx validate` reports all errors and exits non-zero on any | `cli` |
| R8 | The planner catalog (`plannableAgents`) | `resolve` |

## 4. Deferred work

none. Non-goals: the `fork` and `library status` commands, evals and their runner, agent guards, a `switch` block, parallel steps, custom guard modules, settings files (spec 08).

## 5. Design

**Location.** `packages/argonyx/src/definitions/` with `schemas.ts`, `sources.ts`, `resolve.ts`, `hash.ts`, `validate.ts`, `conditions.ts`, `index.ts`. Schemas are `typebox` types with static types derived.

**Types.**

```ts
type Layer = "project" | "user" | "built_in";
interface AgentDef {
  kind: "agent"; name: string; description: string;
  tier?: string; model?: string; thinking?: string;
  tools: string[]; skills: string[]; result: JsonSchema;
  plannable: boolean; projectContext: boolean; timeoutSeconds?: number;
  forkedFrom?: ForkedFrom; prompt: string;      // the Markdown body
  provenance: Provenance;
}
interface SkillDef { kind: "skill"; name: string; description: string; body: string; forkedFrom?: ForkedFrom; provenance: Provenance }
interface WorkflowDef {
  kind: "workflow"; name: string; steps: Step[];
  onFailure?: { actions: ActionRef[] };
  punchOuts: Record<string, { message: string }>;
  policies?: Record<string, Policy>; limits?: Limits;
  forkedFrom?: ForkedFrom; provenance: Provenance;
}
interface Provenance { layer: Layer; locator: string; commitSha?: string; contentHash: string; statusHash: string }
interface DefinitionSet { agents: Map<string, AgentDef>; skills: Map<string, SkillDef>; workflows: Map<string, WorkflowDef>; libraryCommitSha?: string; builtInLibraryHash: string }
```

**Workflow schema.** Top level: `name`, `steps`, optional `on_failure.actions`, `punch_outs`, `policies`, `limits`. Every step has an `id` (unique, kebab-case) except `loop`, whose key is its own name (`loop: qa`). A step has optional `if` and exactly one of:

- `agent: <name>` with optional `inputs` (map of name to `${{ steps.<id>.artifact }}` or `${{ run.input }}`), `gates` (`after_each_task` or `final`), `guards` (`pre`, `post` lists), `timeout_seconds`, `commit` (boolean, default false: after the step is accepted, the engine commits its changes using the `commit_message` in its result; set on write-capable steps outside `execute_plan`, such as a QA fix), `context: fresh` (the only value; the default);
- `plan: { planner, reviewers?, max_rounds, on_exhausted }`;
- `execute_plan: <plan step id>` with optional `policies`, `max_replans`, and `on_exhausted`;
- `loop: <name>` with `max_iterations`, `until`, `on_exhausted`, `steps`;
- `punch_out: <name>`;
- `check: <name>`, a deterministic engine check with no model call (the MVP check is `issue_standard`). Its result is `{ status, findings }` with the `status` values declared by the check (for `issue_standard`: `conforming`, `nonconforming`), so a later `if` can reference `steps.<id>.result.status`; the findings are the step's `artifact`;
- `actions: [<action>]` where an action is a name string or a single-key mapping `name: { args }` (for example `- set_marker: { marker: done }`).

`on_exhausted` is `fail` or a punch-out name. A `Policy` carries `max_attempts`, `guards.post`, optional `review: { agent, max_iterations }`, and optional `diagnostic: { agent }`. A guard entry is a built-in name (`schema`, `scope`, `no_binaries`), a gate list reference (`gates.after_each_task`, `gates.final`), or `{ command: { name, run, shell?, when_changed? } }`. `limits` may set `max_step_executions`, `max_attempts`, `max_rounds`, `max_iterations`, and `step_timeout_seconds`. All of these may only lower values from user settings (spec 08).

**Conditions (`conditions.ts`).** The only form is `${{ steps.<id>.result.<field> <op> <literal> }}` with `<op>` `==` or `!=` and `<literal>` a single-quoted string, `true`, `false`, or a number. `parseCondition(text)` returns a typed AST or an error value. `evaluateCondition(ast, results)` is pure and lives here so spec 09 imports it.

**Sources.** `FsSource(root)` lists and reads files under a directory. `GitRefSource({ repoPath, ref })` runs `git ls-tree -r --name-only <ref> -- <subdir>` and `git show <ref>:<path>` through `execFile` (never a shell), and exposes the resolved commit SHA from `git rev-parse <ref>^{commit}`. A source exposes `list(kind)` and `readDir(kind, name)` returning files (path, bytes). Both normalize line endings to LF at read time for hashing.

**Resolution.** `loadDefinitions({ project?: Source, user?: Source, builtIn: Source, expectedLibrarySchemaVersion })` loads each layer, parses and schema-checks every definition, merges with closest-wins per kind and name, and returns the `DefinitionSet` plus a `LoadReport` of per-file problems. Parse and schema problems do not throw; they are returned as values. The built-in `library.yaml` must contain `schema_version`; a mismatch returns a fatal `library_version_mismatch` problem with the restart message. `builtInLibraryHash` is the sha-256 over the sorted built-in files. `plannableAgents(set)` returns agents with `plannable: true` (name, description) sorted by name.

**Hashing.** `content_hash`: sha-256 of the concatenation, in sorted path order, of `<relative path>\0<LF-normalized bytes>\0` for the definition's own files, excluding `evals/`. `status_hash`: sha-256 over the `content_hash`, then the sorted contents of `evals/rubric.md` and `evals/cases/**`, then the `status_hash` of every skill the agent references and, for workflows, of every agent and skill it references (resolved through the same `DefinitionSet`, cycles rejected), excluding `evals/iterations/**` and any result files.

**Validation (`validateDefinitions(set, context)`).** `context` carries `knownTools: Set<string>`, `tiers: Set<string>` (from the active profile; empty set skips the tier check and reports a warning), `knownActions: Set<string>`, `knownGuards: Set<string>`, `knownChecks: Set<string>`, and `stage: "load" | "run"`. Returns `{ errors, warnings }`, each with `{ code, message, locator }`. Rules:

1. Required fields present; unknown front-matter and workflow keys are warnings, not errors.
2. Names match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$` and are unique within a kind and layer.
3. Every agent has `tools` (an array; a missing field is an error) with every name in `knownTools`; every referenced skill exists; `tier` or `model` present; a `tier` is in `tiers`; `extensions`, if present, is empty.
4. `result` is a valid JSON Schema of `type: object` with `properties` and `required`; a `status` property of type string with an `enum` is required for any agent whose result is used in an `until`, as a plan reviewer, or as a review agent (an `if` may reference any enum or boolean field, rule 6).
5. Workflow step ids and loop names are unique; every `check` names a name in `knownChecks`; every `agent`, `planner`, `reviewers`, `review.agent`, and `diagnostic.agent` names an existing agent; every `execute_plan` names an earlier `plan` step (which may sit inside an earlier loop body); every `punch_out` and `on_exhausted` names a declared punch-out or is `fail`; every action is in `knownActions`; every guard is in `knownGuards` or is a well-formed command guard.
6. Every condition parses; its referenced step is earlier in the list (a step inside a loop body counts as earlier than the steps after that loop, and a step inside a loop is visible to later steps in that loop's body and to `until`); the referenced field exists in that agent's `result` schema as an enum or boolean.
7. Every `loop` has `max_iterations` (a positive integer), `until`, and `on_exhausted`; every `plan` has `max_rounds`.
8. `planner` agents are not `plannable`.
9. A plan step must be present before any `execute_plan`.

**Known names (`known-names.ts`).** Specs 10, 11, and 15 are built after this spec, so this spec declares the MVP name sets as constants: tools (`read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`), guards (`schema`, `scope`, `no_binaries`, `issue_body`, `gates.after_each_task`, `gates.final`, and the `gates_run:`/`gates_verify:` prefixes), checks (`issue_standard`), and actions (`set_marker`, `clear_marker`, `post_comment`, `commit_and_push`, `open_pull_request`, `create_issues`, `update_issue`). `argonyx validate` and the validator's `context` use them. Specs 10, 11, and 15 each add a test that their registry resolves exactly the names listed here for their kind.

**CLI.** `argonyx validate [--project-dir <path>] [--user-library <path>]` builds sources (project directory defaults to the current directory's `.argonyx/`; the user library is optional until spec 08 supplies its default), loads, validates with the built-in tool and action name sets, prints every error and warning with its locator, and exits 1 on any error. A `--json` flag prints the report as JSON.

## 6. Relevant Files

`packages/argonyx/src/definitions/*`, `src/cli/validate.ts`, `packages/argonyx/library/library.yaml` (with `schema_version: 1` and no definitions yet; spec 16 adds them), `packages/argonyx/test/definitions/**` with fixture directories for each layer, `docs/definitions.md` (formats, layers, hashes, validation rules).

## 7. Step-by-step breakdown

1. Define the typebox schemas and static types.
2. Implement condition parsing and evaluation with tests.
3. Implement the filesystem and git-ref sources with tests (a temporary git repository fixture).
4. Implement loading, layering, provenance, and the library version check.
5. Implement hashing with tests on line endings and eval exclusions.
6. Implement the validator rule by rule, each with a failing fixture.
7. Add `argonyx validate` and `docs/definitions.md`.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: schemas
    agent: builder
    description: Define typebox schemas and derived types for agents, skills, workflows, steps, policies, guards, actions, and limits as specified.
    dependencies: []
    acceptance_criteria:
      - A valid fixture of each kind parses; a fixture missing a required field is rejected with an error naming the field
      - tools has no default and a missing tools field is an error
      - A non-empty extensions list is rejected
    scope:
      - packages/argonyx/src/definitions/schemas.ts
      - packages/argonyx/test/definitions
  - id: conditions
    agent: builder
    description: Implement parseCondition and evaluateCondition for the single supported form.
    dependencies: [schemas]
    acceptance_criteria:
      - Equality and inequality over string, boolean, and number literals evaluate correctly
      - Anything outside the form returns an error value naming the problem, never an exception
    scope:
      - packages/argonyx/src/definitions/conditions.ts
      - packages/argonyx/test/definitions
  - id: sources
    agent: builder
    description: Implement FsSource and GitRefSource with LF normalization and commit SHA reporting, using execFile and no shell.
    dependencies: [schemas]
    acceptance_criteria:
      - GitRefSource reads the default branch content and ignores uncommitted working tree changes in the same repository
      - The reported commit SHA matches git rev-parse
    scope:
      - packages/argonyx/src/definitions/sources.ts
      - packages/argonyx/test/definitions
  - id: hashing
    agent: builder
    description: Implement content_hash and status_hash as specified.
    dependencies: [sources]
    acceptance_criteria:
      - CRLF and LF versions of the same file give the same content_hash
      - Editing evals/rubric.md changes status_hash and not content_hash; editing evals/iterations changes neither
      - Changing a referenced skill changes the referencing agent's status_hash and not its content_hash
    scope:
      - packages/argonyx/src/definitions/hash.ts
      - packages/argonyx/test/definitions
  - id: resolve
    agent: builder
    description: Implement loadDefinitions, layering with provenance, plannableAgents, builtInLibraryHash, and the library schema version check.
    dependencies: [hashing, conditions]
    acceptance_criteria:
      - A project definition overrides a same-named user definition, which overrides a built-in; provenance names the winning layer
      - A library schema_version mismatch returns a fatal problem with the restart message
      - Problems from one bad file do not prevent other files from loading
    scope:
      - packages/argonyx/src/definitions/resolve.ts
      - packages/argonyx/test/definitions
  - id: validator
    agent: builder
    description: Implement validateDefinitions with all nine rule groups and a failing fixture for each rule.
    dependencies: [resolve]
    acceptance_criteria:
      - Each rule in the design has a fixture that produces its error code and all errors from one fixture set are reported together
      - A condition referencing a later step, an undeclared field, or a non-enum non-boolean field is rejected
      - An unknown top-level key is a warning, not an error
    scope:
      - packages/argonyx/src/definitions/validate.ts
      - packages/argonyx/test/definitions
  - id: cli-and-docs
    agent: documenter
    description: Add the argonyx validate command and docs/definitions.md.
    dependencies: [validator]
    acceptance_criteria:
      - argonyx validate exits 1 and prints every error for a broken fixture project and exits 0 for a valid one
      - docs/definitions.md documents the formats, layers, hashes, and rules
    scope:
      - packages/argonyx/src/cli/validate.ts
      - docs/definitions.md
      - packages/argonyx/library/library.yaml
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [cli-and-docs]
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
node packages/argonyx/bin/argonyx.js validate --help
```

## 10. Stage criteria

Advances S4.1 (workflows are documented data with declared handoffs and branching, validated before any run). Enabling for S3.3 (each definition's evals and iteration log sit beside it, and the hashes tie results to the exact definition). It does not meet either by itself.

## 11. Risks and notes

- The typebox JSON Schema check can accept schemas that other validators reject; the validator limits agent result schemas to object schemas with `properties` and `required` for this reason.
- `status_hash` is deliberately conservative: any referenced change invalidates pass status, which is the intended behavior.
- Reading the user library from the default branch means uncommitted edits to the config repo are ignored; spec 08 records a warning on the run when the config repo is dirty.
