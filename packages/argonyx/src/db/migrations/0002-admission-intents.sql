-- External writes that happen before any run exists (an admission notice: a comment and a
-- marker on an issue Argonyx refused to start). They need the same exactly-once record as a
-- run's writes (`intents`), but belong to an issue, not a run. Insert-only, like `intents`.
CREATE TABLE admission_intents (
  intent_id  TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id),
  issue_ref  TEXT NOT NULL,
  action_key TEXT NOT NULL,
  kind       TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (project_id, issue_ref, action_key)
) STRICT;

CREATE TABLE admission_intent_events (
  intent_id  TEXT NOT NULL REFERENCES admission_intents(intent_id),
  kind       TEXT NOT NULL CHECK (kind IN ('pending','done','failed')),
  effect_ref TEXT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;

CREATE TRIGGER admission_intents_no_update BEFORE UPDATE ON admission_intents BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER admission_intents_no_delete BEFORE DELETE ON admission_intents BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER admission_intent_events_no_update BEFORE UPDATE ON admission_intent_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
CREATE TRIGGER admission_intent_events_no_delete BEFORE DELETE ON admission_intent_events BEGIN SELECT RAISE(ABORT, 'insert-only'); END;
