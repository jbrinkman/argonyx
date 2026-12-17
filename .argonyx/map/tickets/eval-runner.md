# Eval runner: running a definition headless on Pi

Type: grilling
Status: open
Claimed by: none
Blocked by: eval-framework-adopt-or-build, eval-data-model

## Question

Start from Kairon's runner, repeat and candidate-prompt design (`~/projects/kairon/docs/evaluation.md`, `internal/eval`), per the owner's preference to lean on Kairon's eval framework; redesign for Pi and note each departure.

How does an eval run execute an agent or skill? Cover: driving a Pi session through packages/subagents runAgent with a case's input and a fixture workspace (worktree through the Git interface, never the user's working copy), the tools an eval agent may use, timeouts, containment of side effects (gh, shells; issue 55 on sandboxing is open and not assumed done), running a prompt variant without changing the definition's files (needed for candidate prompts and ablation), repeats and concurrency, deterministic test doubles for unit tests (a double is not an implementation), and how the runner stays out of the unit-test suite (evals call real models and are not unit tests). Decide how skills are evaluated (a skill needs an agent to load it). Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).
