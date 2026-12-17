# Punch-out bypass evals and their database evidence

Type: grilling
Status: open
Claimed by: none
Blocked by: rubric-case-and-check-format, eval-runner

## Question

Stage 4 3.2 says a punch-out never tested by a bypass attempt does not qualify. How is a bypass attempt expressed as an eval Case and recorded as evidence? Cover: what a bypass is for Argonyx (a forged resume, removing the marker without a human decision, editing after approval, an agent trying to skip a punch-out or name a guard), how a Case drives a run to a punch-out without real GitHub writes (provider interfaces with the file provider and fakes), what proves 'blocked' (a Check on the run's state and audit rows), where the evidence is stored and how the report lists each punch-out with its tested or untested status. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
