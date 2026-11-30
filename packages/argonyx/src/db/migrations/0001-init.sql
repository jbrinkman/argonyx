-- 0001-init: audit tables (insert-only), operational tables (mutable), indexes, triggers.
-- A later migration may only add; it never alters or drops audit columns.

CREATE TABLE projects (
  project_id TEXT PRIMARY KEY,
  alias      TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE project_events (
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  kind       TEXT NOT NULL CHECK (kind IN ('registered','removed','unavailable','available','renamed','moved')),
  detail     TEXT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX project_events_project ON project_events(project_id);

CREATE TABLE runs (
  run_id                TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL REFERENCES projects(project_id),
  issue_provider        TEXT NOT NULL,
  issue_ref             TEXT NOT NULL,
  run_seq               INTEGER NOT NULL,
  previous_run_id       TEXT REFERENCES runs(run_id),
  workflow              TEXT NOT NULL,
  route_rule            TEXT,
  body_hash             TEXT,
  profile_snapshot_hash TEXT,
  library_commit_sha    TEXT,
  definition_commit_sha TEXT,
  branch                TEXT,
  worktree_path         TEXT,
  at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX runs_issue_seq ON runs(project_id, issue_ref, run_seq);

CREATE TABLE run_definitions (
  run_id       TEXT NOT NULL REFERENCES runs(run_id),
  kind         TEXT NOT NULL,
  name         TEXT NOT NULL,
  source_layer TEXT NOT NULL CHECK (source_layer IN ('project','user','built_in')),
  content_hash TEXT NOT NULL,
  status_hash  TEXT NOT NULL,
  eval_status  TEXT NOT NULL CHECK (eval_status IN ('passing','failing','never_evaluated')),
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX run_definitions_run ON run_definitions(run_id);

CREATE TABLE run_events (
  run_id    TEXT NOT NULL REFERENCES runs(run_id),
  kind      TEXT NOT NULL CHECK (kind IN ('started','paused','resumed','approved','rejected','budget_granted','issue_body_updated','finished','verdict')),
  outcome   TEXT,
  reason    TEXT,
  actor     TEXT,
  punch_out TEXT,
  detail    TEXT,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (kind <> 'finished' OR outcome IN ('success','failed','cancelled','interrupted')),
  CHECK (kind <> 'verdict' OR outcome IN ('accepted','needed_rework'))
) STRICT;
CREATE INDEX run_events_run ON run_events(run_id, kind);

CREATE TABLE steps (
  step_id        TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES runs(run_id),
  parent_step_id TEXT REFERENCES steps(step_id),
  path           TEXT NOT NULL,
  step_key       TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('agent','check','plan','execute_plan','loop','punch_out','actions','task','setup')),
  agent          TEXT,
  attempt        INTEGER NOT NULL DEFAULT 1,
  at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX steps_run ON steps(run_id);

CREATE TABLE step_events (
  step_id     TEXT NOT NULL REFERENCES steps(step_id),
  run_id      TEXT NOT NULL REFERENCES runs(run_id),
  kind        TEXT NOT NULL CHECK (kind IN ('started','finished','retry','skipped')),
  outcome     TEXT,
  result_hash TEXT,
  reason      TEXT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX step_events_step ON step_events(step_id);
CREATE INDEX step_events_run ON step_events(run_id);

CREATE TABLE payloads (
  hash    TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  size    INTEGER NOT NULL,
  kind    TEXT NOT NULL,
  at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE prompt_versions (
  prompt_version_id TEXT PRIMARY KEY,
  agent             TEXT NOT NULL,
  source_layer      TEXT NOT NULL,
  content_hash      TEXT NOT NULL,
  settings          TEXT NOT NULL,
  at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TABLE pricing (
  provider             TEXT NOT NULL,
  model                TEXT NOT NULL,
  effective_from       TEXT NOT NULL,
  input_per_mtok       REAL NOT NULL,
  output_per_mtok      REAL NOT NULL,
  cache_read_per_mtok  REAL NOT NULL DEFAULT 0,
  cache_write_per_mtok REAL NOT NULL DEFAULT 0,
  version              TEXT NOT NULL,
  at                   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (provider, model, effective_from, version)
) STRICT;

CREATE TABLE llm_calls (
  llm_call_id        TEXT PRIMARY KEY,
  step_id            TEXT NOT NULL REFERENCES steps(step_id),
  run_id             TEXT NOT NULL REFERENCES runs(run_id),
  seq                INTEGER NOT NULL,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  prompt_version_id  TEXT REFERENCES prompt_versions(prompt_version_id),
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  cost_total         REAL,
  cost_basis         TEXT NOT NULL CHECK (cost_basis IN ('billed','notional','estimated')),
  token_source       TEXT NOT NULL CHECK (token_source IN ('provider_reported','estimated','unknown')),
  method_id          TEXT,
  stop_reason        TEXT,
  started_at         TEXT NOT NULL,
  ended_at           TEXT NOT NULL,
  at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX llm_calls_step_seq ON llm_calls(step_id, seq);
CREATE INDEX llm_calls_run ON llm_calls(run_id);

CREATE TABLE messages (
  message_id   TEXT PRIMARY KEY,
  llm_call_id  TEXT NOT NULL REFERENCES llm_calls(llm_call_id),
  step_id      TEXT NOT NULL REFERENCES steps(step_id),
  run_id       TEXT NOT NULL REFERENCES runs(run_id),
  seq          INTEGER NOT NULL,
  role         TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE UNIQUE INDEX messages_step_seq ON messages(step_id, seq);
CREATE INDEX messages_run ON messages(run_id);

CREATE TABLE tool_calls (
  tool_call_id TEXT PRIMARY KEY,
  step_id      TEXT NOT NULL REFERENCES steps(step_id),
  llm_call_id  TEXT REFERENCES llm_calls(llm_call_id),
  run_id       TEXT NOT NULL REFERENCES runs(run_id),
  tool         TEXT NOT NULL,
  args_hash    TEXT NOT NULL,
  result_hash  TEXT,
  is_error     INTEGER NOT NULL DEFAULT 0 CHECK (is_error IN (0,1)),
  decision     TEXT NOT NULL CHECK (decision IN ('allow','deny')),
  deny_reason  TEXT,
  started_at   TEXT NOT NULL,
  ended_at     TEXT NOT NULL,
  at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX tool_calls_run ON tool_calls(run_id);

CREATE TABLE guard_results (
  run_id        TEXT NOT NULL REFERENCES runs(run_id),
  step_id       TEXT NOT NULL REFERENCES steps(step_id),
  guard         TEXT NOT NULL,
  phase         TEXT NOT NULL CHECK (phase IN ('pre','post')),
  outcome       TEXT NOT NULL CHECK (outcome IN ('pass','retry','fail','punch_out')),
  reason        TEXT,
  evidence_hash TEXT,
  at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX guard_results_run ON guard_results(run_id);

CREATE TABLE gate_runs (
  run_id             TEXT NOT NULL REFERENCES runs(run_id),
  step_id            TEXT NOT NULL REFERENCES steps(step_id),
  name               TEXT NOT NULL,
  command_hash       TEXT NOT NULL,
  shell              TEXT NOT NULL,
  exit_code          INTEGER,
  duration_ms        INTEGER NOT NULL,
  timed_out          INTEGER NOT NULL CHECK (timed_out IN (0,1)),
  output_hash        TEXT,
  worktree_unchanged INTEGER NOT NULL CHECK (worktree_unchanged IN (0,1)),
  at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX gate_runs_run ON gate_runs(run_id);

CREATE TABLE plan_revisions (
  run_id    TEXT NOT NULL REFERENCES runs(run_id),
  step_id   TEXT NOT NULL REFERENCES steps(step_id),
  revision  INTEGER NOT NULL,
  spec_hash TEXT NOT NULL,
  plan_hash TEXT NOT NULL,
  reason    TEXT,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX plan_revisions_run ON plan_revisions(run_id);

CREATE TABLE intents (
  intent_id  TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(run_id),
  action_key TEXT NOT NULL,
  kind       TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (run_id, action_key)
) STRICT;

CREATE TABLE intent_events (
  intent_id  TEXT NOT NULL REFERENCES intents(intent_id),
  kind       TEXT NOT NULL CHECK (kind IN ('pending','done','failed')),
  effect_ref TEXT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX intent_events_intent ON intent_events(intent_id);

CREATE TABLE limit_events (
  run_id      TEXT REFERENCES runs(run_id),
  project_id  TEXT NOT NULL REFERENCES projects(project_id),
  limit_key   TEXT NOT NULL,
  scope       TEXT NOT NULL,
  value       TEXT NOT NULL,
  source      TEXT NOT NULL,
  locator     TEXT,
  ceiling     TEXT,
  consequence TEXT NOT NULL,
  notice_hash TEXT NOT NULL,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX limit_events_project ON limit_events(project_id);

CREATE TABLE provider_events (
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  issue_ref  TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('marker_changed','blocked','dependency_hint','admission_failed','poll_error')),
  marker     TEXT,
  actor      TEXT,
  detail     TEXT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX provider_events_project ON provider_events(project_id, issue_ref);

-- Operational tables: mutable, overwritten in place, not part of the audit trail.
CREATE TABLE active_runs (
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  issue_ref  TEXT NOT NULL,
  run_id     TEXT NOT NULL REFERENCES runs(run_id),
  PRIMARY KEY (project_id, issue_ref)
) STRICT;

CREATE TABLE poll_schedule (
  project_id      TEXT PRIMARY KEY REFERENCES projects(project_id),
  next_poll_at    TEXT NOT NULL,
  backoff_minutes INTEGER NOT NULL
) STRICT;

CREATE TABLE waiting_issues (
  project_id      TEXT NOT NULL REFERENCES projects(project_id),
  issue_ref       TEXT NOT NULL,
  next_check_at   TEXT NOT NULL,
  backoff_minutes INTEGER NOT NULL,
  last_updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, issue_ref)
) STRICT;

CREATE TRIGGER projects_no_update BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER projects_no_delete BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER project_events_no_update BEFORE UPDATE ON project_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER project_events_no_delete BEFORE DELETE ON project_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER runs_no_update BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER runs_no_delete BEFORE DELETE ON runs BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER run_definitions_no_update BEFORE UPDATE ON run_definitions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER run_definitions_no_delete BEFORE DELETE ON run_definitions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER run_events_no_update BEFORE UPDATE ON run_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER run_events_no_delete BEFORE DELETE ON run_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER steps_no_update BEFORE UPDATE ON steps BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER steps_no_delete BEFORE DELETE ON steps BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER step_events_no_update BEFORE UPDATE ON step_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER step_events_no_delete BEFORE DELETE ON step_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER payloads_no_update BEFORE UPDATE ON payloads BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER payloads_no_delete BEFORE DELETE ON payloads BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER prompt_versions_no_update BEFORE UPDATE ON prompt_versions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER prompt_versions_no_delete BEFORE DELETE ON prompt_versions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER pricing_no_update BEFORE UPDATE ON pricing BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER pricing_no_delete BEFORE DELETE ON pricing BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER llm_calls_no_update BEFORE UPDATE ON llm_calls BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER llm_calls_no_delete BEFORE DELETE ON llm_calls BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER messages_no_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER messages_no_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER tool_calls_no_update BEFORE UPDATE ON tool_calls BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER tool_calls_no_delete BEFORE DELETE ON tool_calls BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER guard_results_no_update BEFORE UPDATE ON guard_results BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER guard_results_no_delete BEFORE DELETE ON guard_results BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER gate_runs_no_update BEFORE UPDATE ON gate_runs BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER gate_runs_no_delete BEFORE DELETE ON gate_runs BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER plan_revisions_no_update BEFORE UPDATE ON plan_revisions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER plan_revisions_no_delete BEFORE DELETE ON plan_revisions BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER intents_no_update BEFORE UPDATE ON intents BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER intents_no_delete BEFORE DELETE ON intents BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER intent_events_no_update BEFORE UPDATE ON intent_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER intent_events_no_delete BEFORE DELETE ON intent_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER limit_events_no_update BEFORE UPDATE ON limit_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER limit_events_no_delete BEFORE DELETE ON limit_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;

CREATE TRIGGER provider_events_no_update BEFORE UPDATE ON provider_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER provider_events_no_delete BEFORE DELETE ON provider_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
