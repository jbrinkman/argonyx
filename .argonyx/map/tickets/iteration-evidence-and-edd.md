# Iteration evidence and EDD (red, green, refactor)

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-data-model, rubric-case-and-check-format

## Question

Start from Kairon's iteration-log and verify-log rules (`~/projects/kairon/docs/evaluation.md`, Iteration Logs and verify-log), per the owner's preference to lean on Kairon's eval framework; note each departure, including moving numbers into the database.

How are Stage 3 section 3 criteria evidenced? Settled with the owner: iteration numbers (baseline run, result run, scores, which Checks were red then green) are generated from the database; only hypothesis, change and reasoning are authored, in evals/iterations/*.md files that reference run ids. Open: the file format and front matter, red/green/refactor semantics verified per Check (a failing Check added first, then fixed, then a refactor that held the score), chronology and cause and effect (each result ties to a prompt version through its hash), the rule for iterations copied by a fork (project-model decision 9 keeps them as read-only lineage), how a claim that disagrees with the database is reported, and what stops a lower-tier model from fabricating prose that cites real run ids. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
