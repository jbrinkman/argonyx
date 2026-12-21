# Database backup, snapshot and restore for the global SQLite store

Type: grilling
Status: closed
Claimed by: jbrinkman (claude session 2026-12-21)
Blocked by: none

## Question

The one global SQLite store in the user data directory holds the audit trail and, once Stage 3 lands, all eval evidence: eval runs, check results, judge calls and iterations (with their authored hypothesis, change and reasoning, which will live only in the database). It is never committed, and nothing backs it up today (the only related things are `argonyx export run`, a read-only JSON dump of one run, and the config folder's `.backup/` for definition updates). Losing it would lose the Stage 3 evidence and the audit trail, and the owner states data loss is unacceptable.

Raised by the owner (2026-12-20) while grilling iteration-evidence-and-edd, which decided that iterations are database rows with no maintained files.

Open: how to take consistent snapshots of a live SQLite store (online backup, `VACUUM INTO`, WAL handling, while the watcher runs); whether snapshots are manual (`argonyx backup`), automatic (on a schedule, before migrations, before `argonyx update`) or both; where they go and how many are kept (retention); how a restore works and how it is tested; integrity checks; whether eval evidence and the audit trail need an exportable, portable form beyond a raw file copy; what is encrypted or redacted, since payloads may hold transcripts (the shared redaction filter already applies); and whether this belongs with the core boundary question (core-api-and-client-boundary). Binding: AGENTS.md (one global SQLite store, insert-only event tables, `node:sqlite` behind the repository layer with numbered migrations, never log or commit secrets, unit tests hermetic with fakes, Pi is the only runtime). Not part of the Stage 3 eval effort, but eval evidence depends on it.

## Resolution

Closed. Decided with the owner (2026-12-21). Not part of the Stage 3 eval effort, but eval evidence depends on it.

- **Mechanism.** `VACUUM INTO` through the `Db` interface, written under a temporary name and renamed into place, so a crash never leaves a half-written file that looks like a snapshot. No new `Db` method, and never a raw copy of the `.db`, `-wal` and `-shm` files.
- **Triggers.** All three: `argonyx backup` on demand; automatically before any pending migration (which also covers `argonyx update`, because migrations run on the next open); and a watcher schedule that takes one at start if the newest is over 24 hours old, then every 24 hours (`backup.interval_hours`, default 24, 0 disables). A brand-new database has nothing to protect and gets no pre-migration snapshot.
- **Destination.** `backup.directory`, default `<data dir>/backups`. Argonyx never uploads anything and stores no credentials; a remote copy is the operator's folder sync. The first snapshot warns once that a same-disk snapshot does not survive disk loss.
- **Naming and retention.** `argonyx-<UTC timestamp>-v<schema version>-<reason>.db`, reason `manual`, `scheduled` or `pre-migration`. `backup.keep` (default 14) covers manual and scheduled snapshots together; `backup.keep_pre_migration` (default 5) is counted separately. Pruning runs after a successful snapshot and touches only files matching the name pattern.
- **Integrity.** Before the rename, the snapshot is opened read-only, `PRAGMA integrity_check` must pass and `user_version` must match the source. A snapshot that fails is deleted and reported. No periodic re-verification; `argonyx restore --verify-only <file>` runs the same check on demand.
- **Failure handling.** Outcomes are typed values, never thrown. A failed pre-migration snapshot blocks the migration (fail closed; the store stays at its old schema and the reason is reported). A failed scheduled snapshot is logged and reported and retried on the next tick; it never stops runs. A failed manual snapshot exits non-zero.
- **Restore.** `argonyx restore <file>`, offline only. It refuses while the watch lock is held, refuses a snapshot that fails the integrity check or has a newer schema than this Argonyx, and never deletes the current store: `argonyx.db`, `-wal` and `-shm` move to `<data dir>/replaced/<timestamp>/`, the snapshot is copied in, migration happens at the next normal open, and the command prints what it moved and where. The operator deletes the old files by hand.
- **Portable form, encryption, redaction.** The snapshot file is the portable form; no full-store export (`argonyx export run` stays a one-run JSON dump). Snapshots are plain SQLite copies, created owner-only where the OS supports it, with no second redaction pass (payloads were redacted when written) and no encryption; the backup directory belongs on a volume the operator trusts.
- **Core boundary.** Settled alone. Backup and restore are core operations that take injected paths and a clock, return typed results and never print, so any client can call them. Where the typed core API lives is left to core-api-and-client-boundary.
- **Tests.** Hermetic unit tests on temp-file stores with an injected clock and paths, one named test per acceptance criterion: snapshot, integrity failure, retention, pre-migration blocking, scheduled failure, restore refusals and restore keeping the old files. No integration-suite test is needed.

Handed to the spec breakdown: the settings (`backup.directory`, `backup.keep`, `backup.keep_pre_migration`, `backup.interval_hours`), the `argonyx backup` and `argonyx restore` commands with `--verify-only`, the snapshot module and its typed results, the pre-migration hook in `openStore`, the watcher schedule, the retention pruner, and the tests above.
