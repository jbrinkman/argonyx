# vibe-arg-03: Observability store

Status: draft for owner review
Issue: #4
Epic: mvp
Depends on: vibe-arg-01
Read first: `.argonyx/spec/README.md`

## 1. Goal

Build the SQLite audit trail that every later spec writes to: one global database for the installation, an insert-only audit schema covering runs, steps, LLM calls, tool calls, guard and gate results, plans, external-write intents, and provider events, a redaction filter that everything passes through before storage, a documented token and cost estimation method, and a thin repository layer that holds all SQL. After this spec, any failure in a later run can be traced to its origin step, with per-step model, token, and cost data, which is the substance of S4.5.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Hierarchy: run, then step (one agent invocation or engine step), then LLM calls and tool calls under each step. Guard checks and punch-outs are step-level records. Every row carries `run_id` and `step_id`. The origin of a failure is the first failed step in the run. |
| D2 | Rows are written in-process from Pi SDK events, not parsed from Pi's JSONL. The full transcript lives in the DB: assistant, tool-call, and tool-result messages are stored once, attached to the LLM call that produced them, with only the messages new since the previous call. The system prompt is stored once per prompt version, by hash. Reasoning blocks are stored when the provider returns them readably. |
| D3 | Step inputs, outputs, guard verdicts, and other bulk content go in a `payloads` table keyed by content hash. |
| D4 | Node's built-in `node:sqlite`, numbered SQL migrations tracked by `PRAGMA user_version`, a thin repository layer holding all SQL, no ORM. Fallback if the spike fails on Node 24: `better-sqlite3` behind the same layer. |
| D5 | Per LLM call: tokens (input, output, cache read, cache write), cost, `token_source` (`provider_reported`, `estimated`, `unknown`), `cost_basis` (`billed`, `notional`, `estimated`), and `method_id` naming the documented estimation method. The v1 estimator is a characters-per-token heuristic used only when a provider reports zero tokens. Pricing is a versioned table so costs can be recomputed. Pi's `cost.totalFromProvider` maps onto `cost_basis`. |
| D6 | Event and step tables are insert-only, enforced by triggers that reject UPDATE and DELETE. A step's outcome is a separate "step finished" event. A per-run hash chain is reserved for later work; no column is added now. |
| D7 | Never stored: credentials, resolved secret values, authorization headers, raw provider request payloads. Inputs, outputs, and transcripts pass through a redaction filter first. Documentation states the DB may contain repository content, which is why it is never committed. |
| D8 | A run has a machine outcome (`success`, `failed`, `cancelled`, `interrupted`) and an optional later human verdict (`accepted`, `needed_rework`). `paused` is a non-terminal state, not an outcome. The end-to-end rate uses the human verdict where present and the machine outcome otherwise. |
| D9 | Every LLM-call row carries a `prompt_version_id` (hash of prompt text plus settings). Eval tables are not designed here (Stage 3); the link and the migration mechanism are reserved. |
| D10 | Nothing is deleted by default. An `archive` command is not in the MVP. Every row belongs to a run or a project. |
| D11 | A read-only `export` command writes a run's records as JSON. |
| D12 | One SQLite DB for the whole installation, in the user data directory, WAL mode, one long-running writer (the watcher) with short writes from CLI commands (`project add`, run actions) serialized by SQLite through `busy_timeout`, with `project_id` on every run. Never inside a repo. |
| D13 | Run state is derived from insert-only events. One active run per issue is enforced by a mutable operational table, `active_runs`, with a unique key on project and issue. Two further operational tables (`poll_schedule`, `waiting_issues`) are overwritten in place and are not part of the audit trail. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | One global DB at the platform user data path (`argonyx.db`), WAL, single writer, migrations by `PRAGMA user_version` | `store-core` |
| R2 | The audit schema in section 5, insert-only with rejecting triggers | `schema` |
| R3 | The operational tables (`active_runs`, `poll_schedule`, `waiting_issues`) are mutable and clearly separate | `schema` |
| R4 | Repository layer: all SQL behind `Store`, with the methods in section 5 | `repository` |
| R5 | Content-addressed payloads, transcript stored without resent history, prompt versions by hash | `repository` |
| R6 | Redaction filter applied by the repository on every write that can hold free text | `redaction` |
| R7 | Token source, cost basis, method id, versioned pricing, a documented v1 estimator | `cost` |
| R8 | Run state derivation, one active run per issue, consecutive-interruption query | `repository` |
| R9 | `argonyx export run <run-id>` prints a run's records as JSON | `export` |
| R10 | Spike: `node:sqlite` on Node 24 and 26 supports what this spec needs | `spike` |

## 4. Deferred work

none. Non-goals: eval tables (Stage 3), archive command, hash chain, per-project cost budgets, a TUI reader.

## 5. Design

**Location.** `packages/argonyx/src/db/`. `paths.ts` (spec 08) will own platform directories; this spec takes the database path as a parameter and ships a small `defaultDbPath()` using `$XDG_DATA_HOME` or `~/.local/share` on Linux and macOS and `%LOCALAPPDATA%` on Windows, ending in `argonyx/argonyx.db`; spec 08 replaces it with the shared `paths` module.

**Connection.** `openStore(path)` opens `DatabaseSync`, sets `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, applies migrations in order from `src/db/migrations/NNNN-name.sql` (each in a transaction; `user_version` set to N), and returns `Store`. A migration may only add; it never alters or drops audit columns. The process writing is single; read-only helpers open a second read-only connection.

**Audit tables (insert-only; all have `rowid` and `at` UTC ISO-8601).** The names and key columns are the contract; add columns freely if a later spec needs them in its own migration.

| Table | Key columns |
|---|---|
| `projects` | `project_id` PK, `alias`, `name`, `created_at` |
| `project_events` | `project_id`, `kind` (`registered`, `removed`, `unavailable`, `available`, `renamed`, `moved`), `detail` JSON |
| `runs` | `run_id` PK, `project_id`, `issue_provider`, `issue_ref`, `run_seq`, `previous_run_id`, `workflow`, `route_rule`, `body_hash`, `profile_snapshot_hash`, `library_commit_sha`, `definition_commit_sha`, `branch`, `worktree_path` |
| `run_definitions` | `run_id`, `kind`, `name`, `source_layer` (`project`, `user`, `built_in`), `content_hash`, `status_hash`, `eval_status` (`passing`, `failing`, `never_evaluated`) |
| `run_events` | `run_id`, `kind` (`started`, `paused`, `resumed`, `approved`, `rejected`, `budget_granted`, `issue_body_updated` (detail: before and after body hashes), `finished`, `verdict`), `outcome`, `reason`, `actor` (nullable), `punch_out` , `detail` JSON |
| `steps` | `step_id` PK, `run_id`, `parent_step_id`, `path`, `step_key`, `kind` (`agent`, `check`, `plan`, `execute_plan`, `loop`, `punch_out`, `actions`, `task`, `setup`), `agent`, `attempt` |
| `step_events` | `step_id`, `run_id`, `kind` (`started`, `finished`, `retry`, `skipped`), `outcome`, `result_hash`, `reason` |
| `llm_calls` | `llm_call_id` PK, `step_id`, `run_id`, `seq`, `provider`, `model`, `prompt_version_id`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_total`, `cost_basis`, `token_source`, `method_id`, `stop_reason`, `started_at`, `ended_at` |
| `messages` | `message_id` PK, `llm_call_id`, `step_id`, `run_id`, `seq`, `role`, `content_hash` |
| `tool_calls` | `tool_call_id` PK, `step_id`, `llm_call_id`, `run_id`, `tool`, `args_hash`, `result_hash`, `is_error`, `decision` (`allow`, `deny`), `deny_reason`, `started_at`, `ended_at` |
| `payloads` | `hash` PK (sha-256 hex), `content` TEXT, `size`, `kind` |
| `prompt_versions` | `prompt_version_id` PK (hash), `agent`, `source_layer`, `content_hash`, `settings` JSON |
| `pricing` | `provider`, `model`, `effective_from`, `input_per_mtok`, `output_per_mtok`, `cache_read_per_mtok`, `cache_write_per_mtok`, `version` |
| `guard_results` | `run_id`, `step_id`, `guard`, `phase` (`pre`, `post`), `outcome` (`pass`, `retry`, `fail`, `punch_out`), `reason`, `evidence_hash` |
| `gate_runs` | `run_id`, `step_id`, `name`, `command_hash`, `shell`, `exit_code`, `duration_ms`, `timed_out`, `output_hash`, `worktree_unchanged` |
| `plan_revisions` | `run_id`, `step_id`, `revision`, `spec_hash`, `plan_hash`, `reason` |
| `intents` | `intent_id` PK, `run_id`, `action_key`, `kind`; unique on (`run_id`, `action_key`) |
| `intent_events` | `intent_id`, `kind` (`pending`, `done`, `failed`), `effect_ref` |
| `limit_events` | `run_id` (nullable: a concurrency cap has no run yet), `project_id`, `limit_key`, `scope`, `value`, `source`, `locator`, `ceiling`, `consequence`, `notice_hash` (the full formatted notice stored as a payload) |
| `provider_events` | `project_id`, `issue_ref`, `kind` (`marker_changed`, `blocked`, `dependency_hint`, `admission_failed`, `poll_error`), `marker`, `actor` (nullable), `detail` JSON |

Each insert-only table has `BEFORE UPDATE` and `BEFORE DELETE` triggers that `RAISE(ABORT, 'insert-only')`. `payloads` and `prompt_versions` use `INSERT OR IGNORE` (content addressed).

**Operational tables (mutable, not audit).** `active_runs(project_id, issue_ref, run_id)` with a unique key on (`project_id`, `issue_ref`): a row is inserted when a run starts and deleted when it reaches a terminal outcome. `poll_schedule(project_id PK, next_poll_at, backoff_minutes)`. `waiting_issues(project_id, issue_ref, next_check_at, backoff_minutes, last_updated_at)` with a unique key on (`project_id`, `issue_ref`).

**Run state.** `getRunState(run_id)` returns `running`, `paused`, or a terminal outcome by reading the latest of `started`, `paused`, `resumed`, `finished` events. A `finished` event carries the outcome.

**`Store` methods (the contract).**

| Group | Methods |
|---|---|
| Projects | `registerProject`, `recordProjectEvent`, `getProject`, `projectStatus` |
| Runs | `createRun` (also inserts `active_runs`, failing on a duplicate key), `appendRunEvent` (a terminal `finished` deletes the `active_runs` row), `getRun`, `getRunState`, `findActiveRun`, `listRunsByState`, `lastRunForIssue`, `consecutiveInterruptedRuns(project, issue)`, `recordRunDefinitions` |
| Steps | `startStep`, `appendStepEvent`, `stepResults(run_id)` (latest result hash per step key) |
| LLM and tools | `recordLlmCall`, `recordMessage`, `recordToolCall`, `upsertPromptVersion`, `priceFor(provider, model, at)` |
| Payloads | `putPayload(content, kind) -> hash`, `getPayload(hash)` |
| Checks | `recordGuardResult`, `recordGateRun`, `recordPlanRevision` |
| Intents | `beginIntent`, `appendIntentEvent`, `getIntent`, `pendingIntents(run_id)` |
| Events | `recordProviderEvent`, `recordLimitEvent`, `recentLimitEvents(project?, since?)` |
| Schedule | `getPollSchedule`, `setPollSchedule`, `getWaitingIssue`, `setWaitingIssue`, `clearWaitingIssue`, `dueWaitingIssues(project, now)` |
| Export | `exportRun(run_id)` |

Methods return typed values; constraint violations on `createRun` return `{ ok: false, reason: "active_run_exists" }`, not an exception.

**Redaction (`src/db/redact.ts`).** `redact(text)` masks: GitHub tokens (`gh[pousr]_`, `github_pat_`), `sk-` style API keys, AWS access key ids, `Bearer <value>`, `Authorization:` header values, private-key blocks, and `key=value` pairs whose key matches `api[_-]?key|token|secret|password`, replacing each with `[REDACTED]`. `addSecretValue(value)` registers an exact value (for example from the environment) to mask wherever it appears. Every repository write that stores free text (payloads, messages, tool args and results, reasons) calls `redact` first. Hashes are computed over the redacted text so a stored hash always matches stored content.

**Cost (`src/db/cost.ts`).** `normalizeUsage(piUsage)` returns tokens, cost, `token_source`, `cost_basis`, `method_id`. If Pi reports zero tokens for both input and output, estimate tokens with `ceil(chars / 4)` over the request and response text and set `token_source = estimated`, `cost_basis = estimated`, `method_id = "chars_per_token_v1"`. Otherwise `token_source = provider_reported`; `cost_basis = billed` when Pi's `cost.totalFromProvider` is true and `notional` otherwise. Cost is recomputed from the `pricing` table only for estimated rows. The method is documented in `docs/observability/estimation.md` (what is estimated, the heuristic, its known error, how to add a method id).

**Export.** `argonyx export run <run-id>` (a new command group file `src/cli/export.ts`) prints JSON with the run, definitions, events, steps, LLM calls with usage, tool calls, guard and gate results, plan revisions, intents, and referenced payload hashes (payload bodies only with `--with-payloads`). Output passes through the redaction filter.

**Spike.** First task: on Node 24 and 26 confirm that `node:sqlite` (`DatabaseSync`) supports WAL, triggers with `RAISE`, `STRICT` tables, partial and unique indexes, `PRAGMA user_version`, prepared statements with named parameters, and does not print an experimental warning that breaks stderr JSON logging (suppress through the documented mechanism if it does). If it fails, use `better-sqlite3` behind the same `Store` and record the change; nothing outside `src/db/` may differ.

## 6. Relevant Files

`packages/argonyx/src/db/{open.ts,store.ts,redact.ts,cost.ts,hash.ts,migrations/0001-init.sql,repositories/*.ts}`, `src/cli/export.ts`, `docs/observability/{schema.md,estimation.md}`, tests under `packages/argonyx/test/db/`.

## 7. Step-by-step breakdown

1. Run the `node:sqlite` spike and record the result.
2. Write migration 0001 with every table, index, and trigger.
3. Implement `openStore`, hashing, redaction, and cost normalization with unit tests.
4. Implement the repository methods group by group with tests.
5. Implement run state, `active_runs`, and the interruption query.
6. Implement export and the CLI command.
7. Write the schema and estimation docs.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: spike
    agent: builder
    description: Confirm node:sqlite features on Node 24 and 26 and decide between node:sqlite and better-sqlite3.
    dependencies: []
    acceptance_criteria:
      - The PR states the result for WAL, RAISE triggers, STRICT tables, partial indexes, user_version, and the experimental warning on Node 24 and 26
    scope:
      - packages/argonyx/src/db
  - id: store-core
    agent: builder
    description: Implement openStore with WAL, pragmas, migration runner, and the SQLite adapter boundary.
    dependencies: [spike]
    acceptance_criteria:
      - Opening a new path creates the DB at the latest user_version; reopening applies no migration twice
      - No code outside src/db imports node:sqlite or any SQLite library
    scope:
      - packages/argonyx/src/db
  - id: schema
    agent: builder
    description: Write migration 0001 with all audit tables, operational tables, indexes, and insert-only triggers.
    dependencies: [store-core]
    acceptance_criteria:
      - UPDATE and DELETE on every audit table are rejected; payloads and prompt_versions accept duplicate inserts without error and keep one row
      - active_runs rejects a second row for the same project and issue
      - poll_schedule, waiting_issues, and active_runs can be updated and deleted
    scope:
      - packages/argonyx/src/db/migrations
      - packages/argonyx/test/db
  - id: redaction
    agent: builder
    description: Implement redact and addSecretValue with the pattern list in the design.
    dependencies: [store-core]
    acceptance_criteria:
      - Each listed pattern is masked in a test; ordinary text is unchanged
      - A registered secret value is masked wherever it appears
      - Hashes stored in payloads match the redacted content
    scope:
      - packages/argonyx/src/db/redact.ts
      - packages/argonyx/test/db
  - id: cost
    agent: builder
    description: Implement normalizeUsage, the pricing lookup, and the v1 estimator, and document the method.
    dependencies: [store-core]
    acceptance_criteria:
      - Zero reported tokens produce estimated tokens with token_source estimated, cost_basis estimated, and method_id chars_per_token_v1
      - Reported tokens with totalFromProvider true give cost_basis billed; false gives notional
      - docs/observability/estimation.md describes the method and its known error
    scope:
      - packages/argonyx/src/db/cost.ts
      - docs/observability
  - id: repository
    agent: builder
    description: Implement every Store method in the contract table, including run state, createRun failure value, consecutive interrupted runs, and stepResults.
    dependencies: [schema, redaction, cost]
    acceptance_criteria:
      - createRun returns ok false with active_run_exists when an active run exists for the issue, and succeeds after a terminal finished event
      - getRunState reflects started, paused, resumed, and finished events in order
      - consecutiveInterruptedRuns counts back through previous_run_id chains and resets after a non-interrupted run
      - Every method has a test against a temporary database
      - recordLimitEvent stores the key, scope, value, source, locator, ceiling, and consequence with the full notice text as a payload, and recentLimitEvents returns them newest first
    scope:
      - packages/argonyx/src/db
      - packages/argonyx/test/db
  - id: export
    agent: builder
    description: Implement exportRun and the argonyx export run command.
    dependencies: [repository]
    acceptance_criteria:
      - Export of a seeded run lists steps, LLM calls with cost fields, guard and gate results, and intents in order
      - Payload bodies appear only with --with-payloads and are redacted
    scope:
      - packages/argonyx/src/cli/export.ts
      - packages/argonyx/test/db
  - id: docs
    agent: documenter
    description: Write docs/observability/schema.md describing tables, the insert-only rule, the operational tables, and the never-stored list.
    dependencies: [export]
    acceptance_criteria:
      - The document states that the DB may contain repository content and is never committed
    scope:
      - docs/observability
  - id: validate
    agent: validator
    description: Run every validation command and verify each acceptance criterion.
    dependencies: [docs]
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
node packages/argonyx/bin/argonyx.js export run --help
```

## 10. Stage criteria

Advances S4.5: structured logs identify which step produced which output; a failure traces to its origin step; per-step model, input tokens, output tokens, and cost are recorded; every workflow step is covered because the engine records through this store. Advances S4.4: run outcomes and human verdicts are the data the end-to-end rate is computed from. It does not compute the rate or trend it.

## 11. Risks and notes

- The estimator is crude by design and every estimated row says so; Stage 3 and 4 work will refine it.
- Any provider whose cost is zero (for example ACP-based CLI providers) records `notional` or `estimated` honestly, never `billed`.
- The DB can grow large with full transcripts; archiving is a later command, and the "every row belongs to a run" rule keeps it possible.
