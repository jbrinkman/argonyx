-- The open questions a plan revision carried, stored as a payload under this hash. Nullable, so
-- revisions recorded before this column keep their rows. New revisions always write the list,
-- including an empty one. The insert-only triggers from 0001 stay in force.
ALTER TABLE plan_revisions ADD COLUMN questions_hash TEXT;
