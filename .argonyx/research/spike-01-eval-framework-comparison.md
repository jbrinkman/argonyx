# Spike 01: Eval Framework Comparison

**Status**: Proposed, not yet executed
**Date**: 2026-11-07
**Decision this spike informs**: Which eval framework Argonyx builds on to deliver Stage 3 certification evidence.
**Candidates**: `looprig/eval`, `liliang-cn/eval-go`, and the Kairon eval framework extracted into a standalone library.
**Working hypothesis (to be tested, not assumed)**: Extract the Kairon eval framework into a standalone module with no dependency on Kairon or Argonyx.
**Governing documents**: `docs/maturity-model/stage-3.md` (primary), `stage-4.md` and `stage-5.md` (constraints on the design), `AGENTS.md`.

## 1. Why this spike exists

Stage 3 is an evidence requirement. For a specific agent or skill, Argonyx must be able to produce verifiable evidence that its prompt is deliberately designed, that it is backed by substantive repeatable evals, and that it evolved through measured iterations. The eval framework is the engine that produces most of that evidence, so choosing it is a foundational decision.

Three facts shape the choice:

1. The Go options found so far are young. Both libraries are pre-1.0 and show no known importers (section 4).
2. Kairon's framework has been built over about six months (first commit 2026-02-09) specifically against these Stage 3 criteria, but it is coupled to Kairon and to the kiro-cli backend.
3. Argonyx will run agents through several harnesses (`vibe-01`, `vibe-02`), so the framework must treat the thing under test as a pluggable target, not as one tool.

## 2. Stage 3 evidence the framework must support

The Stage 3 checkboxes, restated as evidence a certification reviewer must be able to inspect for one agent or skill. "Framework" means the candidate library, "workflow" means process and documentation Argonyx adds on top.

| ID | Stage 3 criterion | Evidence required | Expected source |
|---|---|---|---|
| E1 | 1.1 Structured prompting (RTCC or similar) | A machine-checkable structure check of the prompt (for example Role, Task, Context, Constraints sections in order) | Framework (static audit) |
| E2 | 1.2 Deliberate instruction design | Instructions traceable to a purpose; reviewer-readable rationale | Workflow, supported by E3 |
| E3 | 1.3 At least 90% of instructions load-bearing | A mapping from each instruction to the evaluation criterion and the case or check that would notice its removal, with a computed percentage | Framework (audit) plus authored table |
| E4 | 1.4 No dead weight or filler | Detection of duplicate and unmapped instructions | Framework (audit) |
| E5 | 2.1 At least 3 distinct evaluation criteria | A count of criteria that are not variations of one check, each backed by checks | Framework (audit and rubric model) |
| E6 | 2.2 Substantive quality checks | Checks that inspect artifacts and behavior (files, diffs, commands, tool calls, judged questions), not only keyword scans of output | Framework (check types) |
| E7 | 2.3 Capable of 95%+ scores | A recorded run at or above 95% on real agent output | Framework (scoring, repeats) |
| E8 | 2.4 Runs on mid-tier models or lower | Recorded agent and judge model for every run, with no frontier requirement | Framework (provenance) |
| E9 | 2.5 Clear pass/fail thresholds | Declared thresholds, a verdict per agent, and a failing exit code | Framework (verdicts) |
| E10 | 3.1 and 3.2 At least 2 documented iterations with baseline, hypothesis, change, measured results, reasoning | A structured log per iteration that references recorded runs | Framework (log format and verifier) plus authored logs |
| E11 | 3.3 EDD Red/Green/Refactor | Evidence that a failing check was added first, then fixed, then a refactor held the score | Framework (phase verification against per-check results) |
| E12 | 3.4 Chronological cause and effect | Logs chain run to run and dates do not go backward; each score ties to a prompt version | Framework (chain and provenance) |
| E13 | Anti-fabrication (implied) | A way to prove a logged score matches a recorded run, because lower-tier models will author logs | Framework (verifier) |

Argonyx-specific evidence the framework must also support, drawn from other stages and `vibe-01`:

| ID | Requirement | Source |
|---|---|---|
| A1 | Evaluate an orchestrator whose only tool is `delegate`: assert it delegated to the right subagent and did no work itself | `vibe-01` D8, Stage 5 section 1 |
| A2 | Record per-step model, input tokens, output tokens, and cost, with the cost source | Stage 4 section 5 |
| A3 | Drive the target through the `Harness` interface (Pi first, Claude second) with no framework-specific agent type | `vibe-01`, `vibe-02`, Stage 5 harness ruling |
| A4 | No hard-coded provider or model lists, and an empty policy restricts nothing | `AGENTS.md`, `vibe-01` D5 |
| A5 | Evaluations run on the certifying runtime (Pi) and produce the same evidence on any harness | `docs/maturity-model/README.md` ruling |

## 3. Kairon eval: what exists (grounded in code and docs)

Sources read for this section: `docs/evaluation.md` (about 4,300 lines), `.kairon/research/maturity-model/gap-analysis.md` section S3, `docs/eval-framework-analysis.md`, `internal/inference/inference.go`, the shipped planner rubric and cases, and the package layout. The spike must re-verify anything marked "verify" against current `main`.

### 3.1 Footprint and coupling

| Package | Role | Non-test LOC | Test LOC |
|---|---|---|---|
| `internal/eval` | Runner, scoring, verdicts, provenance, candidate prompts, repeat, resume, diff, trend, audit and verify-log logic | about 11,500 | about 29,700 |
| `internal/inference` | `Backend` interface, kiro-cli backend, stub backend, pricing, trust gate, call recording | about 1,200 | about 3,000 |
| `internal/eval/sandbox` | Container sandbox: base image, mounts, fake `gh`, resource limits | about 1,800 | about 2,700 |
| `internal/checks` | The 14 deterministic and judge check types | about 2,300 | about 3,000 |
| `cmd/kairon/cmd/eval*.go` | CLI: `eval`, `audit`, `verify-log`, `trend`, `check` | not measured | not measured |

The test-to-source ratio is high (about 2.5 to 1 in `internal/eval`), and a deterministic stub backend lets the framework test itself without model calls.

Imports of other Kairon packages from the eval stack (these are the extraction work):

- `internal/eval` imports `internal/inference` (29 files), `internal/eval/sandbox` (16), `internal/config` (4), `internal/checks` (4), `internal/stageoutput` (2).
- `internal/checks` imports `internal/inference` and `internal/stageoutput`. The `output_document_valid` check calls Kairon's stage-output parser, so it is Kairon-specific.
- `internal/eval/sandbox` imports `internal/config` and references the Kairon module path.
- `internal/config` carries evals settings such as `allowed_models`, `judge_model`, and sandbox limits.

### 3.2 Feature inventory

Case and rubric model (YAML):

- Cases: `input`, scripted `turns`, `simulated_user` (answer-bank elicitation), `setup` context files, `workspace` fixture, `min_score`, per-turn `timeout`, free-form `metadata` with a `--filter` expression language, `requires_sandbox`, `gh_issue` and `mocks` for containment, `stub` scripts for the deterministic backend.
- Rubrics: `pass_threshold` (default 95), `min_criterion_score` floor, `checks_only` mode, criteria of type `cost`, per-criterion check pooling.

Checks (14 types, strictly validated, unknown fields are load errors): `command`, `file_exists`, `file_absent`, `file_contains`, `file_not_contains`, `changed_files`, `output_contains`, `output_not_contains`, `output_document_valid`, `gh_log_contains`, `gh_log_not_contains`, `judge` (yes/no, fail closed, files shown to the judge), `fact_asked`, `fact_not_asked`. Checks score artifacts (workspace, diff, logs, final message), not harness stdout formatting.

Scoring and verdicts:

- Criterion score is passed checks over total checks. Skipped, errored, and no-output criteria count as 0 and stay in the denominator, so a failed measurement can never raise a score.
- Per-case threshold resolution (case `min_score`, rubric `pass_threshold`, default 95), per-agent verdict, per-criterion floor, attempt success rate, and a non-zero exit code on failure.
- `--repeat N` reports mean, min, max, and per-repeat scores. The verdict is decided on the mean.

Provenance and reproducibility:

- Recorded per run: agent model, judge model, `prompt_sha256`, `suite_sha256`, `complete` and `case_filter`, sandbox mode, per-call records (`calls[]`), usage with reported-versus-estimated source, pricing, and unknown-cost handling.
- Model pinning and an allowlist pre-flight that refuses to start when a model is empty, `auto`, or not on `allowed_models`. An empty `allowed_models` permits nothing (see risk R2 in section 9).
- Candidate prompt evaluation (`--prompt-file`) so iterations never edit the live prompt, plus resume with refusal rules when the suite or settings changed.

Stage 3 specific tooling:

- `kairon eval audit`: RTCC heading structure, load-bearing coverage (at least 90 percent, via a hand-written instruction-to-criterion-to-case table whose Evidence column is verified against real checks), duplicate-instruction detection, and distinct-criteria rules (`rubric`, `unchecked`, `identical`).
- `kairon eval verify-log`: iteration log format (eight front-matter keys, five required headings) with rules for sequence, chain, chronology, run existence, run data, run completeness, run config equality, score match within 0.1 points, prompt-change versus suite-change by `change_type`, and Red, Green, Refactor phase verification against per-check results with an any-repeat rule.
- `kairon eval trend`, `kairon eval diff`, and `kairon check` (run the check types on any directory).

Isolation: per-case temp git workspace from fixtures, optional container sandbox with read-only root, fake `gh`, tool trust, and mocks. Backend contract: `inference.Backend` (`Name`, `Available`, `StartupProbe`, `Invoke`) with `Request` carrying `Turn`, `WorkDir`, `Model`, `ToolTrust`, `YesNo`, and `Route`. The package is described as stdlib-only.

### 3.3 Known limitations relevant to this decision

- **Single real backend.** kiro-cli plus a stub. The design anticipates a direct-API backend (gap analysis section S3.5) but it does not exist.
- **Kairon layout assumptions.** `.kairon/` and `.kiro/` directories, `kiro-cli` agent JSON, `*-conventions` override hooks, embedded templates, and the `kairon init` installation model.
- **Judge settings** run through the same backend with a 2-minute timeout and an unpinned default unless configured.
- **Stage 3 certification has not been completed in Kairon.** The gap analysis (2026-10-05) put readiness at about 10 percent with the planner as the first rebuilt agent, and at the time of this spike `.kairon/iterations/planner/` holds only `ITERATIONS.md` (verify). The tooling exists, the evidence for a certified agent was still being produced.
- **No tool-call or trajectory assertions.** `docs/eval-framework-analysis.md` lists tool-call evaluation as a desired addition. Checks inspect artifacts and the fake `gh` log, which is a narrow form of tool-call evidence (verify whether anything newer exists). This matters for A1.
- **Docs-as-spec risk.** The behavior is specified by a 4,300-line document and about 30,000 lines of tests, which is strong evidence but also means extraction must preserve semantics, not only code.

## 4. Library candidates: what is known

Facts from the package pages fetched 2026-11-07. Both pages warn that the version shown is not the latest, so the spike must check current versions.

| Property | `looprig/eval` | `liliang-cn/eval-go` |
|---|---|---|
| Version at fetch | v0.2.4, published 2026-10-16 | v0.5.0, published 2026-08-15 |
| License | Apache-2.0 | MIT |
| Stable (v1)? | No | No |
| Known importers | 0 | 0 |
| Positioning | Application-neutral evaluation framework for agentic systems | Framework for LLM, RAG, and agent outputs, library and CLI |
| Execution model | Ordinary Go under `go test`: `Suite`, `Scenario`, `Target`, `Evaluator`, `Assessment`, `Report`, `Sink`, `Run`; `evaltest.Run` makes subtests, `RequirePass` and `RequireVerified` gate | `Suite.RunT(t)` makes parallel subtests; CLI `evalgo` with `bench`, `gen`, `redteam`, `diff`, `metrics` |
| Case format | JSONL via a versioned `dataset` codec; `Scenario` with optional `Expectation` (expected tool calls, forbidden actions) | JSON, JSONL, or CSV rows with `input`, `output`, `expected`, `context`, `rubric`, `plan`, `trajectory`, `tool_calls`, `expected_tools`, `turns`, `persona`, `meta` |
| Deterministic checks | `exact` package (`RequiredTool`, `ForbiddenText`, others) | `nonempty`, `valid_json`, `exact_match`, `citation`, `refusal`, `Contains`, `MatchesRegex`, `ForbidsRegex`, `tool_correctness` (Jaccard on tool set) |
| LLM judge | `judge` package, strict structured output revalidated locally, seven versioned rubrics, unverified instead of guessed on schema failure | `rubric` (G-Eval style), RAG and safety metrics, `DAG` of yes/no judge questions, judge cache, rate limit, judge-versus-human alignment |
| Agent and trajectory | `Observation` with `Trace` of timed operations, `AgenticMessages` threads | Record-then-evaluate metrics: `argument_correctness`, `task_completion`, `step_efficiency`, `plan_quality`, `plan_adherence`; `ExecTarget` runs an agent as a subprocess in any language |
| Multi-turn | Message threads preserved; no dedicated multi-turn scoring described | `conversation_completeness`, `knowledge_retention`, `conversation_relevancy`, `role_adherence` |
| Reports and comparison | Typed `Report` with provenance, `reportjson` v1 codec, atomic `FileSink`, `compare` package classifies added, removed, changed, unchanged, errored, unverified, failed, incompatible | Console or JSON report, `diff` labels regressed, fixed, improved, exits 1 on regression, `--fail-under`, `--cache`, token and cost estimates |
| Dependencies | Root depends only on `looprig/core`; `judge` and `target/inference` also depend on `looprig/inference`; Go baseline stated as 1.26.9 | Core has no third-party dependencies per README; judge adapter for `agent-go` is a separate package; OpenAI-compatible judge endpoint via `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` |
| Noted caveats | README says no Harness adapter ships in the module; ecosystem types (`looprig/core`) appear in the public API | Token counts are heuristic (about 4 characters per token); metrics with missing inputs skip and pass |

Stage 3 specific observations to verify, since neither page describes them: prompt structure audit (E1, E3, E4), iteration log format and verifier (E10 to E13), and Red, Green, Refactor phase verification (E11). Neither library appears to provide them, so they would be built on top regardless of the choice. Two behaviors in eval-go conflict with Kairon's fail-closed principle and must be tested: "a metric whose inputs are missing skips and passes", and the heuristic token counting.

## 5. Comparison criteria

Gates are pass or fail. A candidate that fails a gate is eliminated unless the gap can be closed with a bounded, named piece of work agreed before scoring. Weighted criteria are scored 0 to 3 with linked evidence.

### 5.1 Gates

| Gate | Requirement |
|---|---|
| G1 | The candidate can produce every evidence item E1 to E13 and A1 to A5, with each gap closable by a named, bounded task (estimate recorded) |
| G2 | The usable core has no required dependency on Kairon or Argonyx internals, and can live in its own Go module |
| G3 | License permits use, modification, and redistribution in Argonyx |
| G4 | The target under test is a pluggable interface that can wrap the Argonyx `Harness` with no framework-specific agent type |
| G5 | No hard-coded provider or model lists, empty policy restricts nothing, secrets only by reference |
| G6 | Failures in measurement never raise a score: missing output, judge errors, and missing metric inputs fail or count as zero, never skip and pass |

### 5.2 Weighted criteria

| # | Criterion | Weight | What to measure |
|---|---|---|---|
| W1 | Stage 3 evidence coverage | 5 | For each E item: native, buildable on top (estimated days), or absent. Count of native items |
| W2 | Check and assertion model | 4 | Artifact checks (files, diff, command), output checks, tool-call checks, yes/no judge, strict validation of case files, ability to add custom checks |
| W3 | Scoring and verdict semantics | 4 | Criterion pooling, thresholds, per-criterion floor, repeats with mean and spread, exit code, fail-closed behavior |
| W4 | Orchestrator and trajectory evaluation (A1) | 4 | Can a case assert "called `delegate` with agent X, did not call any other tool, made no file changes"? Multi-turn and tool trace support |
| W5 | Provenance and reproducibility (A2, E8, E12) | 3 | Model and prompt hash recording, suite hash, run completeness, per-call usage and cost with source, run comparison |
| W6 | Iteration and anti-fabrication support (E10 to E13) | 3 | Existing log format and verifier, or the cost of building one on the candidate's report format |
| W7 | Prompt audit support (E1, E3, E4, E5) | 3 | Existing static audit, or cost to build on the candidate's case and rubric model |
| W8 | Harness agnosticism and isolation (A3, A5) | 3 | Target interface fit, workspace per case, sandbox option, cancellation, timeouts |
| W9 | Authoring ergonomics | 2 | Declarative files versus Go code; can a lower-tier model author valid cases reliably (see experiment X8) |
| W10 | Go and CI ergonomics | 2 | `go test` integration, CLI, build time, deterministic self-test without tokens |
| W11 | Maturity and maintenance risk | 3 | Version stability, release cadence, issue activity, tests, number of maintainers, importers, API churn, bus factor |
| W12 | Extraction or integration cost | 3 | Estimated effort to reach a usable, tested state in Argonyx including the work to close G1 gaps |
| W13 | Dependency footprint | 1 | Direct and transitive module dependencies, ecosystem lock-in through public API types |

Weights are initial. Agree them before running experiments so scoring cannot be tuned to a preferred outcome.

## 6. Method

Timebox: 3 working days of effort across all candidates. Deliver findings even if an experiment is incomplete.

### 6.1 Reference subjects

Use the same small subjects for every candidate so results are comparable.

- **S1, skill-like agent.** A single-turn prompt that writes a named file in a workspace and must not touch other files. Exercises artifact checks, scope-of-change checks, a `command` check, an output structure check, and a yes/no judge check.
- **S2, routing orchestrator.** A prompt for an orchestrator whose only tool is `delegate`, with a fake `delegate` that records calls. Exercises A1: correct subagent chosen, no other tool used, no direct file edits.
- **S3, elicitation conversation (optional).** A multi-turn case with scripted user turns. Exercises multi-turn support and per-turn checks.

Targets: a deterministic scripted target first (no tokens), then one real run on a mid-tier model through the Argonyx `Harness` fake or Pi if available.

### 6.2 Experiments

| ID | Experiment | Candidates | Output |
|---|---|---|---|
| X1 | Stage 3 evidence walk: produce E1 to E13 for S1 and record per item whether it is native, built on top (with effort), or absent | all three | Filled evidence matrix (section 7.1) |
| X2 | Fail-closed probes: no agent output, judge returns garbage, judge call errors, a metric has no input, a check references a missing file | all three | Pass or fail per probe, with the resulting score |
| X3 | Noise and repeats: run S1 five times with a real judge, report mean and spread, confirm the verdict uses the mean | all three | Table of scores, notes on supported repeat semantics |
| X4 | Red, Green, Refactor drill: add a failing check, record the failing run, change the prompt, record the passing run, refactor without a score drop. Attempt to produce verifiable iteration evidence | all three | Whether evidence is machine-verifiable; effort to build a verifier on each report format |
| X5 | Orchestrator evaluation (A1) on S2 | all three | The eval as written, or the reason it cannot be written |
| X6 | Harness-agnostic target: wrap the Argonyx `Harness` (fake variants, then Pi) as the target | all three | Adapter size in lines, issues found |
| X7 | Library maturity probe: run each library's test suite, read open and closed issues, list tags and dates, inspect `go.mod`, check `go vet` and build time, check for a changelog and breaking changes between tags | `looprig/eval`, `eval-go` | Maturity notes, dependency list |
| X8 | Authoring by lower-tier model: ask Haiku and Sonnet to write three cases from a plain description in each candidate's format, count validation errors on first try and after one retry | all three | Error rates, common mistakes |
| X9 | Extraction dry run (Kairon eval): in a scratch module outside both repos, copy `internal/eval`, `internal/checks`, `internal/inference`, and the CLI, replace imports, stub or remove `stageoutput`, `config`, and `sandbox`, and get the stub-backend self-test passing. Timebox 1 day | Kairon eval | List of coupling points cut, effort actually spent, remaining blockers, size of the resulting core |
| X10 | Policy semantics check: set an empty model allowlist and run | Kairon eval | Confirms or refutes that empty allowlist blocks the run, and what change gives "no restriction by default" (A4) |
| X11 | Cost and usage records: inspect what each candidate records per call (model, tokens, cost, source) against A2 | all three | Gap list |

### 6.3 Decision rule

1. Eliminate any candidate that fails a gate with no bounded fix.
2. Compute weighted scores for the rest from the evidence matrix and experiments.
3. Prefer the highest score. If scores are within 10 percent, prefer the option with the lower dependency on external maintainers, since both libraries are pre-1.0 with no known importers.
4. Valid outcomes: (a) adopt `looprig/eval`, (b) adopt `eval-go`, (c) extract Kairon eval as a standalone library, (d) hybrid: standalone core derived from Kairon with an adapter that lets a library's evaluators or judges plug in as optional checks.
5. Record what would change the decision (section 8).

## 7. Deliverables

All under `.argonyx/research/`, using the same `spike-01-` prefix:

- `spike-01-eval-framework-comparison-findings.md`: evidence matrix, experiment results, scoring table, recommendation.
- `spike-01-artifacts/`: reference subject definitions S1 to S3, the scripts and case files for each candidate, and raw outputs.
- If outcome (c) or (d): a draft spec (`vibe-NN-...`) for the standalone eval library with tasks small enough for lower-tier models, following the format of `vibe-01` and `AGENTS.md`.

### 7.1 Evidence matrix template

| ID | Kairon eval | looprig/eval | eval-go |
|---|---|---|---|
| E1 RTCC structure | Native (`eval audit`), verify | | |
| E2 Deliberate design | Workflow | | |
| E3 Load-bearing at least 90% | Native (`eval audit`), verify | | |
| E4 No dead weight | Native (duplicate rule), verify | | |
| E5 At least 3 distinct criteria | Native (`rubric`, `unchecked`, `identical` rules), verify | | |
| E6 Substantive checks | Native (14 check types), verify | | |
| E7 95%+ capable | Native (thresholds, repeat), verify | | |
| E8 Mid-tier recorded | Native (provenance, allowlist), verify | | |
| E9 Thresholds and exit code | Native, verify | | |
| E10 Iteration logs | Native (`verify-log`), verify | | |
| E11 Red, Green, Refactor | Native (phase rules), verify | | |
| E12 Chronology and chain | Native, verify | | |
| E13 Anti-fabrication | Native (`score-match`, run checks), verify | | |
| A1 Orchestrator delegate eval | Partial at best, verify | | |
| A2 Per-step model, tokens, cost | Native (`calls[]`, usage source), verify | | |
| A3 Harness interface target | Via `inference.Backend`, needs adapter | | |
| A4 No restrictions by default | Likely conflicts (empty allowlist permits nothing), verify | | |
| A5 Same evidence on any harness | Design intent, verify | | |

Fill each cell with one of: native, built on top (effort in days), absent. Link evidence.

## 8. Standalone library target shape (if Kairon extraction wins)

The extraction must satisfy these constraints, listed now so experiment X9 measures progress against them:

- Separate Go module and repository, importing neither Kairon nor Argonyx. Argonyx and Kairon both consume it.
- Public interfaces, no concrete harness inside the core: a `Target` or `Backend` (invoke with turn, working directory, model, tool trust), a `Judge` (yes/no and rubric), a `Workspace` provider, and a `Check` registry so applications add check types. Kairon's `output_document_valid` becomes a registered custom check in Kairon, not part of the core.
- Container sandboxing, fake `gh`, and mocks move to an optional separate module.
- Case and rubric formats stay declarative YAML, with strict validation preserved.
- Policy: model allowlist is optional and empty means unrestricted, matching D5. Kairon's current "empty permits nothing" semantics become a configuration choice at the application layer.
- The audit, verify-log, trend, and diff tooling move with it, because they are the Stage 3 evidence engine.
- Preserve the test suite as the behavior specification, including the stub-backend self-test and the verify-log fixtures.
- No path or directory names baked in (`.kairon`, `.kiro`); layout is configured.
- License chosen explicitly before publication, and the question of who owns and maintains the standalone repository answered.

What would change the decision away from extraction: X9 shows the coupling needs more than about a week to cut, or a library scores within the decision margin while fully covering G1 with less owned code, or Kairon's behavior cannot be preserved without carrying `kiro-cli` assumptions.

What would change the decision away from a library: either library fails G6 (skips and passes on missing input) in a way that cannot be configured off, exposes ecosystem types in its public API that Argonyx cannot isolate behind an adapter, or X7 shows churn or abandonment risk.

## 9. Risks and open questions

| # | Risk or question | Handling |
|---|---|---|
| R1 | Both libraries are v0.x with no known importers, so API churn and abandonment risk are real | X7, and prefer an adapter boundary if adopted |
| R2 | Kairon's allowlist treats an empty list as "permit nothing", which conflicts with Argonyx D5 | X10, make it a configuration choice in the extracted core |
| R3 | Extraction can silently change scoring semantics that Stage 3 evidence depends on | Keep the test suite and verify-log fixtures as the specification, add parity tests against Kairon outputs |
| R4 | Kairon's own Stage 3 evidence is incomplete, so the framework has not yet been proven end to end by a certified agent | The Red, Green, Refactor drill (X4) exercises the full path before commitment |
| R5 | Orchestrator evaluation (A1) may not be expressible in any candidate without new check types | X5, plan a tool-call check type as part of the chosen option |
| R6 | A standalone library creates an ownership and maintenance obligation outside Argonyx | Decide owner, repository, and license before extraction starts |
| R7 | Judge reliability: LLM judges are noisy and can be steered by agent output | Repeats (X3), prefer deterministic checks, keep judge fail-closed |
| Q1 | Which agent or skill is the first Stage 3 certification target (needed to size E3 and E10 realistically)? | Decide before X1, default to a small skill if undecided |
| Q2 | Should evals run only through the Pi harness for certification evidence, with other harnesses supported for development? | Follows the Stage 5 ruling, confirm in the findings |
| Q3 | Will Kairon adopt the extracted library, and does that constrain its design? | Raise with the Kairon maintainers before X9 |

## 10. Sources

- Stage definitions: `docs/maturity-model/stage-3.md`, `stage-4.md`, `stage-5.md`, and the ruling in `docs/maturity-model/README.md`.
- Kairon (local checkout at `~/projects/kairon`): `docs/evaluation.md`, `docs/eval-framework-analysis.md`, `.kairon/research/maturity-model/gap-analysis.md` (section S3), `internal/eval`, `internal/inference`, `internal/checks`, `internal/eval/sandbox`, `.kairon/evals/rubrics/planner.yaml`, `.kairon/evals/cases/planner/`.
- [looprig/eval on pkg.go.dev](https://pkg.go.dev/github.com/looprig/eval)
- [eval-go on pkg.go.dev](https://pkg.go.dev/github.com/liliang-cn/eval-go)
