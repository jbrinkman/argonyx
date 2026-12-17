# Adversarial review agents, proven with seeded-defect cases

Type: grilling
Status: open
Claimed by: none
Blocked by: rubric-case-and-check-format, eval-runner

## Question

Stage 4 2.1 asks for adversarial review agents that challenge prior step outputs. Which review agents exist (the plan reviewer, QA, others), what each challenges, and how each is certified as an agent? Cover: their result contract (the status enum the engine routes on), Cases that seed a known defect and Checks that the reviewer finds it, Cases with no defect that check it does not invent one (false-positive rate), how reviewer agents plug in as agent-kind guards without breaking the rule that an agent cannot name, skip or reorder a guard, and the Stage 3 criteria these agents must also meet. Guard placement is out of scope. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
