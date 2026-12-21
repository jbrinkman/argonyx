# Database backup, snapshot and restore for the global SQLite store

Type: grilling
Status: open
Claimed by: none
Blocked by: none

## Question

The one global SQLite store in the user data directory holds the audit trail and, once Stage 3 lands, all eval evidence: eval runs, check results, judge calls and iterations (with their authored hypothesis, change and reasoning, which will live only in the database). It is never committed, and nothing backs it up today (the only related things are `argonyx export run`, a read-only JSON dump of one run, and the config folder's `.backup/` for definition updates). Losing it would lose the Stage 3 evidence and the audit trail, and the owner states data loss is unacceptable.

Raised by the owner (2026-12-20) while grilling iteration-evidence-and-edd, which decided that iterations are database rows with no maintained files.

Open: how to take consistent snapshots of a live SQLite store (online backup, `VACUUM INTO`, WAL handling, while the watcher runs); whether snapshots are manual (`argonyx backup`), automatic (on a schedule, before migrations, before `argonyx update`) or both; where they go and how many are kept (retention); how a restore works and how it is tested; integrity checks; whether eval evidence and the audit trail need an exportable, portable form beyond a raw file copy; what is encrypted or redacted, since payloads may hold transcripts (the shared redaction filter already applies); and whether this belongs with the core boundary question (core-api-and-client-boundary). Binding: AGENTS.md (one global SQLite store, insert-only event tables, `node:sqlite` behind the repository layer with numbered migrations, never log or commit secrets, unit tests hermetic with fakes, Pi is the only runtime). Not part of the Stage 3 eval effort, but eval evidence depends on it.
