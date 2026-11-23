# Observability and audit schema (SQLite)

Type: grilling (HITL)
Status: closed
Claimed by: charting session (live with owner)
Blocked by: none

## Question

What does Argonyx record, and how, so that the Stage 4 audit trail and the Stage 3 evidence are both satisfied from one SQLite store? Cover: per-step records (step, agent, prompt version, model, input and output tokens, cost, duration, outcome), tracing a failure to its origin step, coverage of every workflow step, eval run and iteration records, how estimates are produced and flagged where a provider reports no token or cost data (the estimation methodology must be documented), schema versioning and migration, the SQLite library choice, retention, and what a later move to a more robust database must not break. Blocks the MVP skeleton spec.

Constraint already decided: always record an estimate when actuals are missing, flagged as an estimate, with the methodology documented.

## Resolution

Closed with one question carved out (DB location, see "Project model" ticket). Decisions:

1. **Hierarchy.** Run, then step (one agent invocation), then LLM calls and tool calls under each step. Guardrail checks and punch-outs are step-level records between steps. Every row carries `run_id` and `step_id`. The origin of a failure is the first failed step in the run.
2. **Source and transcript.** Rows are written in-process from Pi SDK events, not parsed from Pi's JSONL. The full transcript lives in the DB: assistant, tool-call, and tool-result messages are stored once, attached to the LLM call that produced them, with only the messages new since the previous call (no resent history). System prompt stored once per prompt version, by hash. Reasoning blocks stored when the provider returns them readably. Pi's session path and entry ids are kept as a pointer only.
3. **Payloads.** Step inputs, outputs, and guardrail verdicts go in a `payloads` table keyed by content hash, in SQLite.
4. **Library and portability.** Node's built-in `node:sqlite`, numbered SQL migrations tracked by `PRAGMA user_version`, a thin repository layer holding all SQL, no ORM. Spike to confirm `node:sqlite` on Pi's Node baseline (22.19); fall back to `better-sqlite3` behind the same layer if it fails.
5. **Cost and estimates.** Per LLM call: tokens (input, output, cache read, cache write), cost, `token_source` (`provider_reported`, `estimated`, `unknown`), `cost_basis` (`billed`, `notional`, `estimated`), and `method_id` naming the documented estimation method. v1 estimator is a documented characters-per-token heuristic used only when a provider reports zero tokens. Pricing is a versioned table so costs can be recomputed. Pi's `totalFromProvider` maps onto `cost_basis`.
6. **Integrity.** Event and step tables are insert-only, enforced by triggers that reject UPDATE and DELETE. A step's outcome is a separate "step finished" event. A per-run hash chain is reserved for the Stage 3 anti-fabrication work.
7. **Never stored.** Credentials, resolved secret values, authorization headers, and raw provider request payloads. Inputs, outputs, and transcripts pass through a redaction filter first (masks resolved secret values and common token patterns). Documentation states the DB may contain repository content, which is why the DB is never committed to GitHub.
8. **Outcome and the end-to-end number.** A run has a machine outcome (`success`, `failed`, `punched_out`, `cancelled`) and an optional later human verdict (`accepted`, `needed_rework`). The Stage 4 end-to-end success rate uses the human verdict where one exists and the machine outcome otherwise, per workflow over time windows, and is reported together with verdict coverage.
9. **Prompt version.** Every LLM-call row carries a `prompt_version_id` (hash of prompt text plus settings). Eval and iteration tables are not designed here; they belong to the Stage 3 spec. The schema reserves the link and shares the migration mechanism.
10. **Retention.** Nothing is deleted by default. An explicit `archive` command (not in the MVP) will move whole runs older than a threshold into a separate archive file. The schema only requires that every row belongs to a run.
11. **Exports.** A read-only `export` command writes a run's records as JSON. Certification packaging stays out of scope.
12. **Project awareness.** Every run row carries a `project_id` from day one, so a single-project or multi-project model can both be supported without a schema change. Where the DB file lives is decided by the Project model ticket.

## Amendment (from the GitHub integration shape ticket)

The GitHub integration resolution adds the records below. Decision 6 (insert-only) applies to all of them: state changes are new rows or events, never updates. Column-level design stays with the MVP skeleton spec.

1. **Run states.** A run's status is derived from its events. The states are `running`, `paused` (at a named punch-out), `interrupted` (found `running` at startup), and the terminal outcomes of decision 8. Decision 8 has `punched_out` as an outcome. Under this amendment a punch-out is a pause, not an end, so `punched_out` is replaced by `paused` as a non-terminal state. A human rejection ends the run `failed` with reason `rejected`.
2. **Run linkage and uniqueness.** A run carries `issue_ref` (the provider's issue reference), `issue_provider` kind, `previous_run_id` (set when a human re-triggers after a failure or rejection), and `run_seq` per issue. A partial unique index allows at most one run per `issue_ref` in `running`, `paused`, or `interrupted`.
3. **Admission record.** The workflow chosen, the matched route rule (or `default`), and the hash of the issue body read at admission (stored in `payloads`).
4. **Recovery and resume events.** Per event: `interrupted`, `recovered` (with the branch tip SHA checked against the last recorded SHA and the result), `resumed`, `resume_refused` (worktree missing or tip mismatch), with `max_resumes` consumed. Punch-out resolution events (`approved`, `rejected`) carry `actor` (nullable; the file provider has none) and timestamp. A budget grant event records the step, the actor, and the timestamp.
5. **Persisted counters.** Per-run attempt counts, loop iterations, replan counts, and step executions are readable from events so budgets survive a restart (a restart never resets them).
6. **Intent rows.** An `intents` table: one row per external write (marker change, comment, issue creation, push, PR), keyed by `run_id` and an action key, with insert-only `pending` and `done` events and a provider-side effect reference (marker name, comment id, PR URL). Recovery reads them to decide whether to redo a write.
7. **Provider events.** Marker-change events seen on an issue, with provider, actor (nullable), and timestamp, so the Stage 4 bypass tests can check evidence. Provider preflight and rate-limit failures are recorded as project `unavailable` events (project model decision 16).
8. **Follow-ups.** Issues created by the `create_issues` action are linked to the creating run and step, with the per-run count.

### Carried from the Project model ticket (not previously recorded here)

9. **Definition provenance.** Each run records `definition_source` per resolved definition (project, user library, built-in), the library commit SHA, the definition commit SHA, each definition's `content_hash`, and its eval status against the current `status_hash` (passing, failing, never evaluated), with the run flagged if any is not passing.
10. **Eval tables.** Eval runs and iterations key on definition identity: `source`, `project_id` (null for shared), name, and content hash of the definition plus its evals.

## Amendment (from the Argonyx subagent capability ticket)

Crash recovery is replaced by discard-and-restart (see the GitHub integration shape amendment). Changes to the amendment above:

- `interrupted` is a terminal outcome, not a non-terminal state. A run left `running` at startup is closed `interrupted`, or `success` if its PR intent is `done`. Item 1's list of states becomes `running`, `paused`, and the terminal outcomes (`success`, `failed`, `cancelled`, `interrupted`). The partial unique index covers `running` and `paused` only.
- Remove the `interrupted` (non-terminal), `recovered`, `resumed` after a crash, and `resume_refused` events and the `max_resumes` counter. Keep the `resumed` event for a human-approved punch-out.
- Add a per-issue count of consecutive `interrupted` runs (derivable from `previous_run_id` chains), used for `max_consecutive_interruptions`.
- A step does not need a checkpoint to be resumable. Step and attempt records still persist for audit and for budgets across a paused run.

## Amendment (from the Issue mirroring and Projects layout ticket)

- **Admission events.** A `blocked` admission-skip event records the issue reference and its open dependencies. A `dependency_hint` warning event records a legacy dependency phrase found with no `Dependencies:` line. A bad reference fails the issue and records the reason.
- **Dependency check schedule.** A small table keyed by issue reference holds the next-check time and current backoff for waiting issues. It is operational state and is not part of the insert-only audit trail, because it is overwritten each check. The `blocked` events remain as the audit record.
