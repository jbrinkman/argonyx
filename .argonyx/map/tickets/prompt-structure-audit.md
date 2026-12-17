# Prompt structure audit: RTCC, load-bearing mapping and ablation-based dead-weight detection

Type: grilling
Status: open
Claimed by: none
Blocked by: rubric-case-and-check-format

## Question

Start from Kairon's `eval audit` (`~/projects/kairon/docs/evaluation.md`, Prompt Audit), per the owner's preference to lean on Kairon's eval framework; ablation is new work on top of it.

How does Argonyx check Stage 3 section 1 (prompt design) for an agent prompt or a skill? Cover: the structure check (RTCC or similar; what 'similar' accepts), what counts as one instruction, how the load-bearing mapping is represented (each instruction tied to a Criterion and to a Check that would notice its removal) and whether it is hand-written, derived, or both, the 90 percent threshold, duplicate and unmapped-instruction detection, and ABLATION: removing each instruction or section and re-running the relevant Cases to measure whether any Check result changes, so dead weight is found by measurement and not only by a claimed mapping. Decide the ablation unit, the repeat count needed to separate signal from model noise, cost and when it runs, how ablation results are recorded in the database, whether ablation is required evidence for the 90 percent or supporting evidence, and how a mapping claim that ablation contradicts is reported. The static structure audit makes no model call. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
