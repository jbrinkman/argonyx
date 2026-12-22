# vibe-arg-23: The Core API: typed operations, background operations and an event cursor

Status: draft for owner review
Issue: none yet (created after review)
Epic: stage-3
Depends on: vibe-arg-21 (the boundary and `CoreDeps`), vibe-arg-22 (backup, exposed here as an operation)
Read first: `.argonyx/spec/README.md`, `.argonyx/map/tickets/core-api-and-client-boundary.md`, `docs/adr/0001-language-neutral-core-api.md`
Advances: enabling. It is the stable read and write surface for S4.5 (audit trail) that every client, including non-Node ones, uses instead of the database.

## 1. Goal

A client, in any language, reads and changes Argonyx only through one set of typed operations. This spec defines that set as a registry of operations with typebox schemas, a result convention with no thrown expected outcomes, a background-operation model for long work, and an event cursor over the insert-only event tables. It builds the in-process implementation and a shared contract test suite. The HTTP adapter (spec 24) is the second implementation and must pass the same suite, which is how the interface is proven neutral (AGENTS.md: an interface needs two substantially different implementations).

## 2. Decisions

Settled with the owner on 2026-12-21 in `core-api-and-client-boundary`. D8 to D12 are details this spec had to choose; they are repeated under "Choices for review".

| # | Decision |
|---|---|
| D1 | The API is a registry, `OPERATIONS`, in `src/core/api/`. Each operation has a name, an input schema, an output schema (typebox, so JSON Schema falls out), a kind (`read`, `write` or `background`) and an `offline_ok` flag. Spec 24 generates OpenAPI from this registry. Later specs add operations (for example `eval.run`) by registering them; an operation that is not in the registry and the contract suite is not part of the API. |
| D2 | Every operation returns `OperationResult<T> = { ok: true, value: T } | { ok: false, error: { code, message, details? } }`. Expected outcomes (a refused project add, an unknown run, a blocked snapshot) are `ok: false` values with a stable `code`. Programmer errors and unexpected I/O failures throw; an adapter maps a throw to the code `internal_error` and never leaks a stack. |
| D3 | Inputs and outputs are JSON-safe: strings, finite numbers, booleans, null, arrays and plain objects. No `Date` (ISO-8601 UTC strings), no `bigint`, no `undefined` fields, no `Map` or `Set`, no functions. A contract test round-trips every result through `JSON.stringify` and `JSON.parse` and requires deep equality. |
| D4 | A client sees one TypeScript interface, `CoreClient`: `invoke(name, input)`, `events.read(query)`, and `operations.start`, `get`, `list`, `cancel`. The in-process `Core` implements it. The HTTP adapter's test client (spec 24) implements it. The contract suite is written against `CoreClient` only. |
| D5 | Background operations (D1 kind `background`) are started with `operations.start(name, input)`, which returns `{ id }` at once. Progress and the typed result arrive as events. `operations.cancel(id)` aborts the operation's `AbortSignal`. They are in memory and disposable: a finished operation stays queryable for the last 100 finished operations; an operation id embeds the server's `boot_id`, so a client asking after a restart gets the state `interrupted` for an id from an earlier boot, and `unknown_operation` for a current-boot id that has been evicted. Durable evidence stays in the existing tables. |
| D6 | The event cursor is `events.read({ after?, project_id?, run_id?, limit? })`, returning `{ events, cursor, more }`. It merges the insert-only tables `project_events`, `run_events`, `step_events`, `intent_events`, `limit_events` and `provider_events`, plus the in-memory operation events of D5. A cursor is opaque to clients. A read with no `after` starts at the beginning. A client that stores `cursor` and passes it back sees every event exactly once, and sees nothing lost or repeated across reconnects. |
| D7 | Operations in this spec: reads `watcher.status`, `projects.list`, `runs.list`, `runs.get`, `runs.export`, `definitions.validate`; write `projects.add`; background `prune.run` and `backup.take`. `init`, `update`, `restore`, `config path`, `version` and `watch` are not operations (they need the watcher stopped, only locate local files, or host the server). |
| D8 | `projects.add` is not interactive. When the alias is known but its identity cannot be confirmed (spec 19, D5), the result is `ok: false` with the code `confirmation_required` and `details` holding the alias, `project_id`, name and created date. A client asks its user and calls again with `reuse: true`. The CLI's prompt becomes exactly that loop. |
| D9 | `watcher.status` works with no watcher in the calling process: it reports `{ running, holder? }` from the watch lock file's `pid` and `started_at`. When the caller is the process running the watcher, it also returns each project's alias, `project_id` and availability with the reason, and the hash of each settings file it loaded. |
| D10 | Event normalization: `{ source, id, at, project_id, run_id?, step_id?, kind, detail }`, with `detail` the stored JSON. `source` plus `id` is unique. The sources are merged by `at` across sources, and each source's own events always stay in `id` order (a k-way merge), so what a read returns is always a prefix of each source. |
| D11 | The cursor holds a per-source high-water row id and the current `boot_id` for the operation events. A read takes at most `limit` rows from each source after its mark, merges them, returns the first `limit`, and advances only the marks of the sources it returned rows from, up to the last returned row of each. No schema change and no new table. |
| D12 | The protocol version is a constant, `PROTOCOL_VERSION = "1.0"`, returned by `watcher.status`. Within a major version changes are additive (a new operation, a new optional input field, a new output field, a new event kind). `docs/api/operations.schema.json` is generated from the registry and committed, and a test fails when it differs from the code, so a contract change is always visible in the diff. |
| D13 | The CLI becomes a client of this API for the commands covered here (`project add`, `project list`, `prune`, `export run`, `validate`, `backup`): each parses its arguments, calls `invoke` (or `operations.start` and waits for the result, rendering progress events), and renders. Their user-visible output and exit codes do not change. |
| D14 | `project remove` is in the owner's operation table but no such command exists, and removing a project needs its own decision (what happens to history and to the config record). It is not built here. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | The registry, the result convention, JSON-safety, `CoreClient`, the protocol version and the schema snapshot with a drift test | `contract-types` |
| R2 | Background operations: start, get, list, cancel, ids with `boot_id`, `interrupted` after a restart, a bounded finished list | `background-operations` |
| R3 | The event cursor over the insert-only tables and the operation events | `event-cursor` |
| R4 | The read operations and the store reads they need | `read-operations` |
| R5 | `projects.add` with `confirmation_required`, `prune.run`, `backup.take` | `write-operations` |
| R6 | The CLI commands become clients with unchanged output | `cli-clients` |
| R7 | One shared contract suite on the in-process `Core`, written against `CoreClient` | `contract-suite` |
| R8 | Docs, including how a later spec registers an operation | `docs` |

## 4. Deferred work

none. Non-goals: any wire protocol (spec 24); eval, report and verdict operations (the Stage 3 specs that build them register them here); `project remove` (D14); hot reload of settings; operations for `init`, `update`, `restore`; authentication (spec 24).

## 5. Design

**Layout.** `src/core/api/registry.ts` (the operations), `result.ts`, `client.ts` (`CoreClient`), `operations.ts` (the background manager), `events.ts` (normalization and the cursor), `schema.ts` (JSON Schema emission). Each operation's implementation sits next to the module it wraps and takes `CoreDeps` and a store. `createCore(deps)` from spec 21 grows `invoke`, `events` and `operations` and keeps `watch`.

**Registry entry.**

```ts
interface OperationDef<I, O> {
  name: string;               // "projects.add"
  kind: "read" | "write" | "background";
  input: TSchema;             // typebox
  output: TSchema;            // the type of `value` on success
  errors: readonly string[];  // the `error.code` values it can return
  run(ctx: OperationContext, input: I): Promise<OperationResult<O>>;
}
interface OperationContext { deps: CoreDeps; store: Store; signal: AbortSignal; emit(event: OperationProgress): void }
```

Input is validated against its schema before `run`; a failure is `ok: false` with the code `invalid_input` and the schema path. An output that does not match its schema is a programmer error and throws (caught in tests).

**Events.** The in-memory ring holds the last 1000 operation events. Operation events have `source: "operation"`, ids from a counter, and kinds `operation.started`, `operation.progress` (`{ phase, message, done?, total? }`), `operation.finished` (`{ state, result? }`). A cursor whose `boot_id` is not the current one resets only the operation part and returns one `operations.reset` event; the durable sources continue from their marks.

**`runs.list`.** Input: `project_id?`, `state?`, `issue_key?`, `limit` (default 50, at most 200), `after?` (a run id). Output: summaries (`run_id`, `project_id`, `issue_key`, `state`, `started_at`, `finished_at?`, `outcome?`, `cost` totals with their billing flag). It adds the read methods it needs to the Store and to the `ReadOnlyStore` subset, with no change to the schema.

**`runs.export`.** Output is the existing `argonyx export run` JSON, now described by a typebox `ExportedRunSchema`, with a test that validates a real export against it.

**CLI.** `cli/project.ts`, `prune.ts`, `export.ts`, `validate.ts`, `backup.ts` shrink to argument parsing and rendering; the logic they contain moves into the operation implementations. The commands that are not operations keep their current code.

**Tests.** The contract suite lives in `test/support/core-contract.ts`, as the `Git` contract does: `runCoreContract(makeClient)`. It is run here against the in-process `Core` and in spec 24 against the HTTP client. It uses fakes for git, providers and clocks and a temp-file store; it never starts a real watcher. Tests name the plan task id in brackets.

## 6. Relevant Files

`packages/argonyx/src/core/` (from spec 21), `src/core/api/` (new), `src/cli/project.ts`, `prune.ts`, `export.ts`, `validate.ts`, `backup.ts`, `src/db/store.ts`, `src/db/repositories/runs.ts`, `events.ts`, `export.ts`, `src/backup/` (spec 22), `src/watcher/lock.ts`, `test/support/core-contract.ts` (new), `docs/core-api.md` (new), `docs/api/operations.schema.json` (generated).

## 7. Step-by-step breakdown

1. Write the registry types, the result convention, `CoreClient`, schema emission and the drift test.
2. Write the background-operation manager and its contract cases.
3. Write the event normalization and the cursor, with contract cases for exactly-once reads and reconnects.
4. Implement the read operations, adding store reads.
5. Move `project add`, `prune` and `backup` logic into operations.
6. Convert the CLI commands to clients and check their output is unchanged.
7. Finish the contract suite and the docs.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: contract-types
    agent: builder
    description: Add the operation registry types, OperationResult, CoreClient, the JSON-safety check, PROTOCOL_VERSION, and the committed schema snapshot with a drift test.
    dependencies: []
    acceptance_criteria:
      - Registering an operation requires an input schema, an output schema, a kind and its error codes
      - An input that does not match its schema returns ok false with the code invalid_input and the schema path, and the operation does not run
      - docs/api/operations.schema.json is generated from the registry and the test fails when it differs from the code
      - A value with a Date, bigint, Map or undefined field is rejected by the JSON-safety check
    scope:
      - packages/argonyx/src/core/api
      - packages/argonyx/test/core
      - docs/api
  - id: background-operations
    agent: builder
    description: Add the background-operation manager with start, get, list and cancel, boot-scoped ids, a bounded finished list and operation events.
    dependencies: [contract-types]
    acceptance_criteria:
      - start returns an id at once and the operation's progress and its typed result arrive as operation events
      - cancel aborts the operation signal and the operation ends in the state cancelled
      - get on an id from an earlier boot returns the state interrupted, and on an evicted current-boot id returns unknown_operation
      - Only the last 100 finished operations are kept
    scope:
      - packages/argonyx/src/core/api
      - packages/argonyx/test/core
  - id: event-cursor
    agent: builder
    description: Add events.read, the normalization of the six insert-only event tables and the operation events, and the opaque cursor.
    dependencies: [background-operations]
    acceptance_criteria:
      - Reading with no after and then repeatedly with the returned cursor yields every event in the tables exactly once, in merged at order with each source in id order
      - Events written between two reads appear in the second read and nothing already returned appears again
      - project_id and run_id filters return only matching events and the cursor still advances
      - A cursor from an earlier boot resets only the operation part and returns one operations.reset event
      - limit bounds the result, more is true when events remain, and no event is skipped at a limit boundary
    scope:
      - packages/argonyx/src/core/api
      - packages/argonyx/src/db
      - packages/argonyx/test/core
  - id: read-operations
    agent: builder
    description: Implement watcher.status, projects.list, runs.list, runs.get, runs.export and definitions.validate, adding the store reads they need and the ExportedRunSchema.
    dependencies: [contract-types]
    acceptance_criteria:
      - watcher.status reports running false with no lock, running true with the holder's pid and started_at when a lock is held, and per-project availability when the caller hosts the watcher
      - runs.list filters by project, state and issue key, pages with after and limit, and returns costs with their billing flag
      - runs.get on an unknown id returns ok false with the code unknown_run
      - runs.export returns a value that validates against ExportedRunSchema and equals the output of argonyx export run
      - definitions.validate returns the same findings as argonyx validate --json
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/db
      - packages/argonyx/src/config
      - packages/argonyx/test
  - id: write-operations
    agent: builder
    description: Move project add, prune and backup into the operations projects.add, prune.run and backup.take, with the confirmation_required loop for an unconfirmable identity.
    dependencies: [event-cursor, read-operations]
    acceptance_criteria:
      - projects.add with an alias whose identity cannot be confirmed returns ok false with the code confirmation_required and details, and writes nothing
      - The same call with reuse true succeeds and changes no database row
      - Every refusal projects.add has today is a distinct error code with the same message text and writes nothing
      - prune.run and backup.take run as background operations that report progress and end with a typed result, and prune.run with dry_run true removes nothing
    scope:
      - packages/argonyx/src/core
      - packages/argonyx/src/cli
      - packages/argonyx/src/backup
      - packages/argonyx/test
  - id: cli-clients
    agent: builder
    description: Make project add, project list, prune, export run, validate and backup thin clients of the API, with unchanged output and exit codes.
    dependencies: [write-operations]
    acceptance_criteria:
      - Each converted command prints byte-for-byte what it printed before for the same fakes, including --json output
      - project add asks its confirmation question when it receives confirmation_required and calls again with reuse true on yes, and writes nothing on no or with no terminal
      - A converted command contains argument parsing and rendering only
    scope:
      - packages/argonyx/src/cli
      - packages/argonyx/test/cli
  - id: contract-suite
    agent: builder
    description: Write the shared contract suite against CoreClient and run it on the in-process Core.
    dependencies: [cli-clients]
    acceptance_criteria:
      - Every operation in the registry has at least one contract case for success and one for each of its declared error codes
      - Every result in the suite survives a JSON round trip with deep equality
      - The suite imports only CoreClient and fakes, never an in-process internal, so spec 24 can run it unchanged over HTTP
      - The suite fails when an operation is added to the registry without a case
    scope:
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/core-api.md, covering the operations, the result convention, background operations, the cursor, the JSON-safety and additive-change rules and how a later spec registers an operation.
    dependencies: [contract-suite]
    acceptance_criteria:
      - docs/core-api.md lists every operation with its kind, input, output and error codes, and says which commands are not operations and why
      - The document tells a spec author exactly how to register a new operation and which test to extend
    scope:
      - docs
      - README.md
```

## 9. Validation

`pnpm check` and `pnpm test:integration`. Then by hand: run `argonyx project add`, `prune --dry-run`, `export run <id>`, `validate --json` and `backup` and compare them with the output before this spec (kept from a build of the previous commit); regenerate the schema snapshot and confirm the diff is only the new operations.

## 10. Stage criteria

Enabling. It advances S4.5 by giving the audit trail one supported read surface, so a later change of store does not break any client.

## 11. Risks

Moving the logic of five CLI commands into operations is the largest change here; the output-unchanged criterion and the existing command tests are the safety net, and the work should land command by command. The cursor merges six tables with per-source marks; its correctness depends on SQLite serializing writers so a lower row id cannot commit after a higher one, which holds for one database file in WAL mode with a single writer at a time. A later move to another database must keep that property or replace the cursor.

## 12. Choices for review

| # | Choice |
|---|---|
| 1 | D14: `project remove` is not built. The ticket's operation table lists it, but no command exists and it needs a decision about history and the config record. |
| 2 | D5: after a restart an old operation id reads as `interrupted` through the `boot_id` in the id, since nothing durable records operations. |
| 3 | D11: the cursor is per-source row-id marks, so there is no new events table and nothing duplicated. The cost is that order across tables is by timestamp, not by a global sequence. |
| 4 | D12: additivity is enforced by the visible schema diff and review, not by a compatibility checker. A checker can be added when the first non-Node client ships. |
| 5 | D13: converting six commands here, rather than leaving them for later, keeps the in-process CLI as a real second consumer of the API before the HTTP adapter exists. |
