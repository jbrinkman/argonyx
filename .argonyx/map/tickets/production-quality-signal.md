# Production quality signal: '95 percent on real work' and 'needs manual correction'

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-data-model

## Question

Stage 4 1.3 and 1.4 ask that every agent pass its quality bar on real work and need no regular manual correction. What in the run data measures that per agent? Candidates: first-pass guard and reviewer acceptance, replans attributed to a task, task retries, punch-outs and human edits after delivery. Decide the metric definitions and denominators, how an agent's production number relates to its eval score, what threshold applies, and which of these the engine already records. Use the Argonyx vocabulary in GLOSSARY.md (replan, punch-out, guard). Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
