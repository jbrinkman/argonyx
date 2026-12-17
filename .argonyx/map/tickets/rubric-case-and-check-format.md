# Rubric and case format, the check vocabulary, and scoring semantics

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-framework-adopt-or-build

## Question

Starting point, per the owner: Kairon's rubric YAML, case YAML and check vocabulary (read `~/projects/kairon/docs/evaluation.md`, sections Rubric Format, Test Case Format, Checks, and `internal/checks`), carried over by default and refined where Pi, the database or Argonyx's definitions call for it. For each departure from Kairon, say what changed and why. Then answer:

What do evals/rubric.md and evals/cases/ contain, which Check types exist at the start, and how is a score computed? Cover: the file formats (Markdown or YAML, validated with typebox, unknown keys warn), the initial check set (Kairon's candidates: command, file_exists, file_absent, file_contains, changed_files, output_contains, output_not_contains, judge; amend as real built-in agents and skills require), how a Check maps to exactly one Criterion, the pass threshold (Stage 3 needs a clear threshold and 95 percent attainable), a per-criterion floor, how repeats are scored, and how the rubric makes Stage 3's at least three distinct Criteria checkable (what makes two Criteria distinct). Skills and agents must both be covered. Hashing is already settled: status_hash covers rubric.md and cases, not iterations. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
