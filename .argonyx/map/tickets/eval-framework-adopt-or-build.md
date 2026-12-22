# Adopt or build: existing eval frameworks versus our own

Type: research (AFK)
Status: closed
Claimed by: research subagent
Blocked by: none

## Question

Read-only. Which existing TypeScript or Node eval frameworks (Promptfoo is named in Stage 3 as acceptable; find others) could carry part of this work, and should Argonyx adopt one or build its own on Pi? For each candidate: license (MIT, Apache-2.0, BSD or ISC only), whether it can drive a Pi session through packages/subagents' runAgent, whether results can be written to our SQLite store instead of its own, how it models rubrics, cases, checks and a yes/no judge, repeat runs, and prompt variants (needed for ablation), and what it would cost to keep in step. Also record Pi's own facts that matter here: per-message token and cost reporting, mid-tier model availability, rough time and cost per case. Output: findings file .argonyx/research/eval-framework-adopt-or-build.findings.md with a recommendation per candidate (adopt, borrow ideas, drop). Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).

## Resolution

Closed. Findings: [eval-framework-adopt-or-build.findings.md](../../research/eval-framework-adopt-or-build.findings.md). The findings are inputs to the tickets that follow, not binding decisions; those tickets argue each point again.

Recommendation: build a thin eval runner on `runAgent` that writes every result to our SQLite store, and borrow ideas (not code) from Promptfoo and vitest-evals. No candidate writes to our store or provides the Stage 3 evidence tooling (instruction-to-criterion audit, ablation, iteration verification). Promptfoo is MIT but heavy and keeps its own store. vitest-evals is the closest design (Apache-2.0). Autoevals is useful only for judge prompt templates. OpenEvals, `@mastra/evals`, Evalite (archived 2026-11-09) and Langfuse are dropped; Inspect AI and DeepEval are Python.

Useful for later tickets: a prompt variant is a different `promptAppend` in `AgentRunSpec`, so ablation maps directly (eval-runner, prompt-structure-audit); Pi's own eval package expands (case, variant, repetition) tasks and withholds a comparison when an arm errors instead of scoring it zero (prompt-structure-audit); Pi cost reporting already maps to `cost_basis` (eval-data-model).

Unverified, to measure on the first eval runs: mid-tier model ids in Pi's catalog and time and cost per case; whether vitest-evals judges fail closed and its peer scope against ours; transitive licenses.

Owner steer after closing: beyond Promptfoo and vitest-evals, lean heavily on the Kairon eval framework, especially its rubric and case formats. This refines the recommendation: the runner is built in Argonyx, and Kairon's formats and vocabulary are the default design it implements. See the map's Notes.
