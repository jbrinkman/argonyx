-- The hash of the settings that applied to a run: the user settings and the project settings as
-- the watcher loaded them at start. The text is stored as a payload under this hash. Nullable,
-- so runs recorded before this column keep their rows. `library_commit_sha` is no longer set
-- for new runs: the library comes from the config folder, not from a Git commit.
ALTER TABLE runs ADD COLUMN settings_hash TEXT;
