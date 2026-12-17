# Reports and verdicts: the per-checkbox Stage 3 report and the CLI

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-data-model, prompt-structure-audit, iteration-evidence-and-edd

## Question

What does an operator or reviewer run to see Stage 3 status? Cover: the report as queries over the database, one verdict per Stage 3 checkbox per definition with the evidence rows behind it, the CLI surface (for example argonyx eval run, audit and report, and how it fits the existing argonyx validate and update), exit codes, JSON output, how pass status follows status_hash (a changed definition or eval is stale until re-run), how a run's recorded eval status replaces never_evaluated, and a trend view of scores over time per definition. Certification packaging stays out of scope. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
