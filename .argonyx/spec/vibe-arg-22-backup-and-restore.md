# vibe-arg-22: Backup, snapshot and restore for the global SQLite store

Status: draft for owner review
Issue: none yet (created after review)
Epic: stage-3
Depends on: vibe-arg-21 (the boundary, `CoreDeps` and the notice sink)
Read first: `.argonyx/spec/README.md`, `.argonyx/map/tickets/database-backup-and-restore.md`, `.argonyx/map/tickets/core-api-and-client-boundary.md`
Advances: S4.5 (audit trail) by making it durable. It also protects the evidence that S3.2 (evaluation) and S3.3 (iteration) will keep only in this database.

## 1. Goal

The one global SQLite store holds the audit trail and, from Stage 3 on, all eval evidence. Nothing backs it up today. The owner states that data loss is unacceptable. After this spec, `argonyx backup` takes a verified snapshot on demand, one is taken automatically before any pending migration (and a failure of that snapshot blocks the migration), the watcher takes one daily, retention keeps the newest, and `argonyx restore` puts one back without deleting anything.

## 2. Decisions

Settled with the owner on 2026-12-21 in `database-backup-and-restore`. The table restates them as build rules. D13 to D16 are details this spec had to choose; they are listed again under "Choices for review".

| # | Decision |
|---|---|
| D1 | A snapshot is `VACUUM INTO` run through `Db.run` with a bound path parameter, written under a temporary name (`<final>.partial`) and renamed into place only after verification. A crash never leaves a half-written file that looks like a snapshot. There is no new `Db` method, and the `.db`, `-wal` and `-shm` files are never copied raw. |
| D2 | Triggers: `argonyx backup` (reason `manual`); automatically before any pending migration (reason `pre-migration`), which also covers `argonyx update` because migrations run on the next open; and the watcher (reason `scheduled`). A brand-new database (`user_version` 0) has nothing to protect and gets no pre-migration snapshot. |
| D3 | The watcher schedule: at start, take one if the newest snapshot of any reason is older than `backup.interval_hours`, then one every `backup.interval_hours`. `interval_hours: 0` disables the schedule. Default 24. |
| D4 | Settings, in `settings.yaml`: `backup.directory` (default `<data dir>/backups`), `backup.keep` (14), `backup.keep_pre_migration` (5), `backup.interval_hours` (24). Both `keep` values are at least 1. Settings are additive and read once at start, like every other setting. |
| D5 | Names: `argonyx-<UTC timestamp>-v<schema version>-<reason>.db`, with the timestamp as `YYYYMMDDTHHMMSSZ` (no colons, so it is valid on Windows). Retention counts `manual` and `scheduled` together against `backup.keep`, and `pre-migration` against `backup.keep_pre_migration`. Pruning runs after a successful snapshot, orders by the timestamp in the name, and touches only files that match the name pattern exactly. |
| D6 | Integrity: before the rename, the snapshot is opened read-only, `PRAGMA integrity_check` must return `ok`, and its `user_version` must equal the source's. A snapshot that fails is deleted and reported. There is no periodic re-verification. `argonyx restore --verify-only <file>` runs the same check on demand. |
| D7 | Outcomes are typed values, never thrown: `SnapshotOutcome`, `PruneOutcome`, `RestoreOutcome`, and the new `OpenStoreResult`. A failed pre-migration snapshot blocks the migration: the store stays at its old schema, `openStoreGuarded` returns the reason, and nothing is migrated. A failed scheduled snapshot is logged, reported as a notice and retried later; it never stops runs. A failed manual snapshot exits non-zero. Unexpected I/O failures still throw, as AGENTS.md says. |
| D8 | Restore is offline. It holds the watch lock for its whole duration (so a watcher cannot start in the middle), and refuses when the lock is held, when the snapshot fails the integrity check, when its schema is newer than this Argonyx, and when the file is not a SQLite database. It never deletes the current store: `argonyx.db`, `-wal` and `-shm` move to `<data dir>/replaced/<timestamp>/`, the snapshot is copied in under a temporary name and renamed, migration happens at the next normal open, and the outcome lists what moved and where. The operator deletes the old files by hand. |
| D9 | The first snapshot written into a directory that holds no snapshot returns the notice `backup_same_disk`: a snapshot on the same disk as the store does not survive losing the disk, and a remote copy is the operator's folder sync. Argonyx uploads nothing and stores no credentials. Argonyx cannot reliably tell whether two paths share a disk, so the notice depends only on the directory being empty. |
| D10 | The snapshot file is the portable form. No full-store export is added (`argonyx export run` stays a one-run JSON dump). No second redaction pass (payloads were redacted when written) and no encryption. The directory is created owner-only (`0o700`) and each snapshot `0o600` where the OS supports it; the backup directory belongs on a volume the operator trusts. |
| D11 | Everything here follows the boundary of spec 21: paths, the clock and the platform come from `CoreDeps`; functions return typed values; nothing prints. The CLI prints. Notices go through the `CoreNotice` sink. |
| D12 | `argonyx backup` and `argonyx restore` are CLI commands built on core functions. Exposing them as Core API operations is done by spec 23. |
| D13 | A scheduled snapshot that failed is retried after 15 minutes, not on every watcher tick, and a repeated failure with the same message is not reported again (the first failure and each different message are). |
| D14 | The newest snapshot, for the "older than the interval" test and for `argonyx backup`'s report, is found by the timestamp in the name of the matching files, never by file modification time. |
| D15 | A command that opens the store uses one helper, `openCoreStore(deps)`, which reads the `backup` block of the user settings when the config folder resolves and uses the code defaults when it does not, then calls `openStoreGuarded`. `watch`, `project` and `prune` use it. `export` opens read-only and applies no migrations, so it takes no snapshot. |
| D16 | `openStore(path, options)` keeps returning a `Store` and takes no snapshot, for tests. `openStoreGuarded(path, options): OpenStoreResult` is the production entry point; it takes `options.backup`, snapshots before a pending migration when the database is not new, and otherwise behaves like `openStore`. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | The `backup` settings block, shape, defaults and warnings | `settings` |
| R2 | The snapshot module: `VACUUM INTO`, temporary name and rename, naming, integrity check, permissions, the same-disk notice | `snapshot` |
| R3 | Retention pruning for the two groups | `snapshot` |
| R4 | `openStoreGuarded`, the pre-migration snapshot that blocks a migration on failure, and `openCoreStore` | `pre-migration` |
| R5 | `argonyx backup` | `backup-command` |
| R6 | `argonyx restore` and `--verify-only`, with every refusal and the keep-the-old-files rule | `restore` |
| R7 | The watcher schedule, its failure handling and notices | `schedule` |
| R8 | Docs | `docs` |

## 4. Deferred work

none. Non-goals: encryption, a second redaction pass, remote upload, a full-store portable export, periodic re-verification of old snapshots, a restore that runs while the watcher is up, exposing the commands as Core API operations (spec 23).

## 5. Design

**Module.** `src/backup/` holds `names.ts` (build and parse a snapshot name), `snapshot.ts` (`takeSnapshot`, `verifySnapshot`), `retention.ts` (`pruneSnapshots`), `restore.ts` (`restoreSnapshot`), `schedule.ts` (`BackupSchedule`) and `types.ts`. Every function takes its roots, clock and platform as parameters and returns a typed value.

```ts
type SnapshotReason = "manual" | "scheduled" | "pre-migration";
type SnapshotOutcome =
  | { ok: true; path: string; reason: SnapshotReason; schemaVersion: number; bytes: number; notices: CoreNotice[] }
  | { ok: false; reason: SnapshotReason; failure: "directory" | "write" | "integrity" | "version_mismatch"; message: string };
type RestoreOutcome =
  | { ok: true; restoredFrom: string; replacedDir: string; moved: string[] }
  | { ok: false; refusal: "watcher_running" | "not_a_database" | "integrity_failed" | "newer_schema" | "missing_file"; message: string };
type OpenStoreResult =
  | { ok: true; store: Store; snapshot?: SnapshotOutcome }
  | { ok: false; reason: "pre_migration_snapshot_failed"; message: string };
```

**Snapshot.** `takeSnapshot({ db, directory, reason, now, platform, keep })` makes the directory if needed, builds the final name, runs `VACUUM INTO` to the `.partial` path, opens it read-only through `openDb`, checks `integrity_check` and `user_version`, applies permissions, renames it into place and then prunes. A failure at any step deletes the partial file and returns the typed failure. `VACUUM INTO` is synchronous in `node:sqlite`; see Risks.

**Pre-migration.** In `openStoreGuarded`, after `applyStorePragmas` and before `migrate`: if `user_version` is above 0 and below the latest migration, call `takeSnapshot` with `pre-migration`. On failure, close the connection, run no migration and return `{ ok: false, ... }` with the message. A database newer than this Argonyx keeps throwing, as it does today.

**Restore.** `restoreSnapshot({ file, dataDir, now, ... })`: take the watch lock (a refused lock is `watcher_running`), verify the file, compare `user_version` with the latest migration count, move the live files to `replaced/<timestamp>/`, copy the snapshot to `argonyx.db.partial`, rename it, release the lock and return what moved. Any step that fails before the move leaves the live store untouched. A failure after the move reports where the old files are.

**Schedule.** `BackupSchedule` is injected into the `Watcher` as an optional dependency with `dueAt`, `run`. The watcher calls it from its existing tick, never blocks polling on a failure, and passes notices to the sink. A snapshot runs between polls, not inside one.

**Tests.** All hermetic: temp-file stores, an injected clock, injected directories. A snapshot failure is produced by pointing `directory` at an existing regular file, which makes the real `mkdir` fail with no mock. Corruption is produced by writing garbage bytes into a file. Permissions are checked through an injected `chmod` called only when `platform` is not `win32`, so the test runs on every OS. Test names start with the plan task id in brackets.

## 6. Relevant Files

`packages/argonyx/src/backup/` (new), `src/db/open.ts`, `src/db/sqlite.ts`, `src/config/user-settings.ts`, `src/core/` (from spec 21), `src/cli/backup.ts` and `restore.ts` (new), `main.ts`, `project.ts`, `prune.ts`, `watch.ts`, `src/watcher/watch.ts`, `src/watcher/lock.ts`, `docs/backup.md` (new), `docs/configuration.md`, `docs/watcher.md`, `README.md`.

## 7. Step-by-step breakdown

1. Add the `backup` settings block, with tests for defaults, bounds and unknown-key warnings.
2. Write the snapshot, verify and prune functions test-first.
3. Add `openStoreGuarded` and `openCoreStore`, and route `watch`, `project` and `prune` through it.
4. Add `argonyx backup`.
5. Add `restoreSnapshot` and `argonyx restore [--verify-only]`.
6. Add `BackupSchedule` to the watcher.
7. Write `docs/backup.md` and update the settings and watcher docs.

## 8. Machine-readable plan

```argonyx-plan
tasks:
  - id: settings
    agent: builder
    description: Add the backup block to the user settings with its defaults, shape and bounds.
    dependencies: []
    acceptance_criteria:
      - With no settings file the defaults are directory unset (meaning <data dir>/backups), keep 14, keep_pre_migration 5, interval_hours 24
      - keep and keep_pre_migration below 1, and a negative interval_hours, are errors; interval_hours 0 is accepted
      - An unknown key under backup produces a warning and not an error
    scope:
      - packages/argonyx/src/config
      - packages/argonyx/test/config
  - id: snapshot
    agent: builder
    description: Write the snapshot, verify and prune functions with typed outcomes, the name format, the temporary name and rename, owner-only permissions and the same-disk notice.
    dependencies: [settings]
    acceptance_criteria:
      - A snapshot of a store with rows is a file named argonyx-<timestamp>-v<version>-<reason>.db that opens read-only, passes integrity_check, has the source user_version and contains the same rows
      - No file that looks like a snapshot exists while the snapshot is being written, and a failed snapshot leaves no partial file behind
      - A snapshot that fails the integrity check or the user_version comparison is deleted and returns the typed failure
      - With 16 manual and scheduled snapshots and keep 14 the two oldest are removed, and pre-migration snapshots are counted separately against keep_pre_migration
      - Pruning never removes a file whose name does not match the pattern exactly
      - The first snapshot in an empty directory returns the backup_same_disk notice and the second does not
      - chmod is requested with 0o700 on a new directory and 0o600 on each snapshot except when the platform is win32
    scope:
      - packages/argonyx/src/backup
      - packages/argonyx/test/backup
  - id: pre-migration
    agent: builder
    description: Add openStoreGuarded and openCoreStore so a snapshot is taken before a pending migration and its failure blocks the migration.
    dependencies: [snapshot]
    acceptance_criteria:
      - Opening a database at an older schema takes a pre-migration snapshot with that schema version in its name and then migrates
      - Opening a brand-new database takes no snapshot
      - When the snapshot fails, openStoreGuarded returns ok false with the reason, the database is still at its old schema_version and no migration ran
      - openStore with no backup options takes no snapshot, so existing tests are unchanged
      - watch, project and prune open the store through openCoreStore, and export does not
    scope:
      - packages/argonyx/src/db
      - packages/argonyx/src/core
      - packages/argonyx/src/cli
      - packages/argonyx/test
  - id: backup-command
    agent: builder
    description: Add argonyx backup, which takes a manual snapshot and prints its path, size and schema version and what was pruned.
    dependencies: [pre-migration]
    acceptance_criteria:
      - argonyx backup writes one manual snapshot into backup.directory and prints its path and schema version
      - A failed manual snapshot prints the reason and exits non-zero
      - The command works while a watcher is running
    scope:
      - packages/argonyx/src/cli
      - packages/argonyx/test/cli
  - id: restore
    agent: builder
    description: Add restoreSnapshot and argonyx restore with --verify-only, every refusal, and the rule that the current store is moved aside and never deleted.
    dependencies: [snapshot]
    acceptance_criteria:
      - restore refuses and changes nothing while the watch lock is held
      - restore refuses a file that is not a database, one that fails the integrity check, and one with a newer schema than this Argonyx
      - A successful restore moves argonyx.db, argonyx.db-wal and argonyx.db-shm (those that exist) to replaced/<timestamp>/, leaves the snapshot as the store, and prints what moved and where
      - restore never deletes a file, and the old store can be copied back by hand
      - restore --verify-only runs the integrity and schema checks, prints the result and changes nothing
      - After a restore from an older schema, the next openCoreStore migrates the store after taking a pre-migration snapshot
    scope:
      - packages/argonyx/src/backup
      - packages/argonyx/src/cli
      - packages/argonyx/test
  - id: schedule
    agent: builder
    description: Add BackupSchedule to the watcher so it takes a snapshot at start when the newest is too old and then every interval, without blocking polling on a failure.
    dependencies: [snapshot]
    acceptance_criteria:
      - At start the watcher takes a scheduled snapshot when the newest snapshot of any reason is older than interval_hours or none exists, and takes none otherwise
      - After that it takes one every interval_hours of the injected clock
      - interval_hours 0 takes none
      - A failed scheduled snapshot is reported as a notice and logged, polling and runs continue, a retry happens after 15 minutes, and the same message is not reported twice in a row
    scope:
      - packages/argonyx/src/backup
      - packages/argonyx/src/watcher
      - packages/argonyx/src/core
      - packages/argonyx/test
  - id: docs
    agent: documenter
    description: Write docs/backup.md and update the settings table and the watcher doc.
    dependencies: [backup-command, restore, schedule]
    acceptance_criteria:
      - docs/backup.md describes the three triggers, the settings, the name format, retention, the integrity check, restore and its refusals, and the same-disk warning
      - docs/configuration.md lists the four backup settings with their defaults
    scope:
      - docs
      - README.md
```

## 9. Validation

`pnpm check`; `pnpm test:integration` is unchanged and not needed for this spec. Then by hand: `argonyx backup` and open the file with `sqlite3 <file> "PRAGMA integrity_check"`; add a new migration file locally, run `argonyx watch --once`, and see a `pre-migration` snapshot appear before the store migrates; point `backup.directory` at a regular file and see the migration refuse; run `argonyx restore --verify-only <file>`; stop the watcher, run `argonyx restore <file>` and see `replaced/<timestamp>/`.

## 10. Stage criteria

S4.5 (audit trail): the trail survives corruption and disk mistakes. S3.2 and S3.3: eval runs, check results, judge calls and iterations will live only in this database, and this spec is the reason losing them is not a single point of failure.

## 11. Risks

`VACUUM INTO` is synchronous in `node:sqlite` and blocks the event loop for the length of the copy, which stalls polling and agent hooks in the watcher process. A store of tens of megabytes takes well under a second; a multi-gigabyte store would not. The spec accepts this and makes the daily snapshot the only one that runs while the watcher is up; the first spec that makes the store large enough to matter should measure it. A snapshot on the same disk does not survive disk loss, which is why D9 warns once. Restore moves files and renames; on a network file system SQLite is unsupported anyway (spec 21, rule 4).

## 12. Choices for review

These were not settled in the ticket. Each is a decision for the owner to confirm or change.

| # | Choice |
|---|---|
| 1 | D13: a failed scheduled snapshot is retried after 15 minutes, not on every tick, and repeated identical failures are reported once. The ticket said "retried on the next tick", which would repeat a failing multi-megabyte copy every second. |
| 2 | D14: the newest snapshot is found from the name, not the file's modification time, so a restored or copied folder does not look fresh. |
| 3 | D15 and D16: `openStore` stays unguarded for tests and `openStoreGuarded` is the production path, so no existing test changes and no production caller can forget the snapshot because they all go through `openCoreStore`. |
| 4 | D9: the same-disk warning fires on the first snapshot in an empty directory, since Argonyx cannot reliably detect a shared disk. |
