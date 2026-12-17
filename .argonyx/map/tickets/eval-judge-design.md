# Judge design: pinned model, fail-closed, and trusting the judge

Type: grilling
Status: open
Claimed by: none
Blocked by: rubric-case-and-check-format

## Question

Start from Kairon's yes/no fail-closed `judge` check (`~/projects/kairon/docs/evaluation.md`, The `judge` check and Model Pinning), per the owner's preference to lean on Kairon's eval framework; note each departure.

How is a judged Check run and how do we trust it? Cover: one yes/no question per Check with reasoning recorded, fail closed on parse error, backend error or missing evidence, which tier the judge uses (mid-tier or lower, recorded per call), pinning so a run cannot silently use another model, what the judge sees and size caps, treating agent output as untrusted input to the judge, and how the judge itself is verified (for example known-answer cases that must come out right) so a judged Check is not window dressing (Stage 3 2.2). Deterministic Checks run first. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
