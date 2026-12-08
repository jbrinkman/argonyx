# Observability store

One SQLite database holds the audit trail for the whole Argonyx installation. Code is in `packages/argonyx/src/db/`; all SQL lives there behind the `Store` interface (`store.ts`). Only `src/db/sqlite.ts` imports `node:sqlite`.

## Location and connection

- Path: `argonyx/argonyx.db` under `$XDG_DATA_HOME` (default `~/.local/share`) on Linux and macOS, `%LOCALAPPDATA%` on Windows. Never inside a repository. (Spec 08 moves this into the shared `paths` module.)
- WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`. One long-running writer (the watcher) plus short CLI writes serialized by SQLite. Readers such as `export` open a second read-only connection.
- Migrations are `src/db/migrations/NNNN-name.sql`, applied in order, each in its own transaction, tracked by `PRAGMA user_version`. A migration only adds. A database newer than the running build is refused.

## Audit tables are insert-only

Every audit table has `BEFORE UPDATE` and `BEFORE DELETE` triggers that abort with `insert-only`. Outcomes are later events, never edits: a step's result is a `step_events` row, a run's state is derived from `run_events`.

| Area | Tables |
|---|---|
| Projects | `projects`, `project_events` |
| Runs | `runs`, `run_definitions`, `run_events` |
| Steps | `steps`, `step_events` |
| Model activity | `llm_calls`, `messages`, `tool_calls`, `prompt_versions`, `pricing` |
| Checks | `guard_results`, `gate_runs`, `plan_revisions` |
| External writes | `intents`, `intent_events` (a run's writes); `admission_intents`, `admission_intent_events` (writes made before any run exists, such as an admission notice, keyed by project, issue and action) |
| Limits and providers | `limit_events`, `provider_events` |
| Content | `payloads` (content-addressed; `INSERT OR IGNORE`) |

Hierarchy: run, then step, then LLM calls and tool calls. Every row carries `run_id` and `step_id` where it applies. The origin of a failure is the first failed step in the run.

### Content and hashes

Bulk content (step results, tool arguments and results, messages, gate output, plan and spec text, limit notices, prompts) is stored once in `payloads`, keyed by the SHA-256 of the **redacted** text, so a stored hash always matches stored content. A transcript stores only messages new since the previous call (`recordMessages` skips positions already stored for the step). A system prompt is stored once per prompt version (`prompt_versions`, keyed by hash of prompt and settings).

### Run state and outcomes

`createRun` inserts the run, a `started` event, and the `active_runs` row in one transaction, and returns `{ ok: false, reason: "active_run_exists" }` if the issue already has an active run. `getRunState` reads the latest of `started`, `paused`, `resumed`, `finished`. A `finished` event carries the machine outcome (`success`, `failed`, `cancelled`, `interrupted`) and releases the `active_runs` row. After that only a `verdict` can be appended; any other event on a finished run throws. A later `verdict` event (`accepted`, `needed_rework`) is the human verdict. `consecutiveInterruptedRuns` follows `previous_run_id` back from the issue's latest run.

### Cost fields

See [estimation.md](estimation.md).

## Operational tables (mutable, not audit)

`active_runs`, `poll_schedule`, and `waiting_issues` are overwritten in place and deleted from. They hold scheduling state only. Do not treat them as history.

## Redaction and what is never stored

Free text passes through `redact` (`src/db/redact.ts`) before it is written: GitHub tokens, `sk-` keys, AWS access key ids, `Bearer` values, `Authorization:` headers, private-key blocks, and `key=value` or JSON pairs whose key names an api key, token, secret, or password. `addSecretValue` masks an exact value wherever it appears (values under 4 characters are ignored). Export output is redacted again.

Never stored: credentials, resolved secret values, authorization headers, raw provider request payloads.

**The database may contain repository content** (issue text, code in messages, tool results and gate output). It is never committed, and it must be protected like the repositories it describes. Redaction is pattern-based and best effort.

Nothing is deleted by default; there is no archive command yet.

## Export

`argonyx export run <run-id> [--with-payloads] [--db <path>]` prints one run's records as JSON, read-only: run, definitions, events, steps with their events, LLM calls with usage and cost fields, messages, tool calls, guard and gate results, plan revisions, intents, limit events, and referenced payload hashes. Payload bodies appear only with `--with-payloads`. Rows use the schema's column names. The export reads inside one read transaction, so a run that is still being written exports as a single consistent snapshot.
