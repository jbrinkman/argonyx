# End-to-end success rate and its trend

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-data-model, production-quality-signal

## Question

Stage 4 4 asks for the end-to-end number over full runs, and a trend. Define it: which run outcomes count as success, failure and punch-out (a punch-out a human resolves is not the same as a failed run), the denominator (runs admitted, runs not interrupted), how interrupted and re-admitted runs count, how it is broken down per workflow and per project, how it is trended, and where it appears (the report CLI now, the TUI later). It is computed from the existing run tables. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
