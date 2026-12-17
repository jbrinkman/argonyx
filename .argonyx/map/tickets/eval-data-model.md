# Eval data model in the database

Type: grilling
Status: open
Claimed by: none
Blocked by: none

## Question

What tables record evals, and how do they relate to the existing run, step and LLM-call tables? Cover: eval run, case result, check result (with its criterion), judge call, iteration, and a prompt-variant record (for ablation and candidate prompts). Key results by definition identity and status_hash with content_hash recorded; record agent and judge tier and model, token counts and cost with the existing cost flags (billed, notional, estimated) so eval calls meet the same per-step model and cost rule as production calls (Stage 4 5.3 and 5.4). Decide whether eval calls share the production LLM-call table or have their own, what makes a run complete or incomplete, how repeats are stored, how project_id applies to a user-library definition, and how a definition's eval status replaces never_evaluated on a run. Tables are insert-only. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
