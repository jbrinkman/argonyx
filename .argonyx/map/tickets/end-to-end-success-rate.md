# End-to-end success rate and its trend

Type: grilling
Status: closed
Claimed by: jbrinkman (claude session)
Blocked by: eval-data-model

## Question

Stage 4 4 asks for the end-to-end number over full runs, and a trend. Define it: which run outcomes count as success, failure and punch-out (a punch-out a human resolves is not the same as a failed run), the denominator (runs admitted, runs not interrupted), how interrupted and re-admitted runs count, how it is broken down per workflow and per project, how it is trended, and where it appears (the report CLI now, the TUI later). It is computed from the existing run tables. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).

## Resolution

Closed. Decided with the owner (2026-12-21).

- **Unit.** One count per finished run, read from `runs.outcome`. Per issue chains (`previous_run_id`) are not counted; a re-admitted run is a new run.
- **Denominator.** Every run with outcome `success` or `failed`. `cancelled` (the user chose to stop) and `interrupted` (the system lost the run) are excluded. Runs still `running` or `paused` are not finished and enter the window when they end. Pre-workflow failures (`definitions_invalid`, `setup_failed`, worktree and marker failures) are failures and stay in.
- **Success slices.** The headline is `success / (success + failed)`. Success is split into `automated` (the run has no `paused` run event) and `with punch-out` (a human resumed it and it succeeded), so "fail workflow" and "punch to human" stay separate (Stage 4 3). A rejected punch-out ends `failed` with reason `rejected` and counts as a failure.
- **Failure causes.** All failures count; the report breaks them down by reason class (workflow, environment, rejected), taken from the run's failure reason code. The reason-to-class table lives in code beside the failure reasons, and an unmapped code falls into `unclassified` so none is lost.
- **Window and minimum.** The number is computed over the last N finished runs (N = 30 by default) and is reported only when at least M finished runs exist (M = 10 by default); below M it reads `insufficient data`. Both are configurable: `quality.window` and `quality.min_runs` in user settings, overridable in a project's `settings.yaml`, additive like every setting, with `--window` and `--min` flags on the command for one invocation.
- **Breakdown.** Per `(project, workflow name)`, plus an all-projects row per workflow. Never merged across workflows. A workflow edit does not reset the series (the workflow's `content_hash` is recorded per run and shown, but not a grouping key).
- **Trend.** A sliding point per finished run: the rate over the trailing N finished runs of the same series, starting at the Mth run. The series is the evidence for "stability or improvement over time"; no stable/improving/declining label is computed (the reader judges it, and a label is a later addition if wanted).
- **Where it appears.** A query over existing run tables and run events (no new table), exposed by the report CLI (a section in the `argonyx eval report` family or a sibling command, shape left to the reports spec) with `--json`; the TUI reads the same query later.

Handed to other tickets: the spec breakdown owns the exact command name and `--json` schema, and should reconcile this ticket's configurable window and minimum with the fixed 30 and 10 constants in production-quality-signal (one setting, or two).
