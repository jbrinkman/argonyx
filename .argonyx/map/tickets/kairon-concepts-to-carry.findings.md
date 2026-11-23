# Kairon concepts to carry: findings

Source: local clone `~/projects/kairon` (read-only; nothing modified). Paths below are relative to that repo. "Inferred" or "unread" marks anything I did not verify in text or code. I read the docs in full or in large part (`docs/evaluation.md` sections on checks, judge, pinning, provenance, iteration logs, audit, trend, backends; `docs/guards.md`, `boundary.md`, `failure-contract.md`, `provenance.md`, `planner.md`, `stage-output.md` heads) and skimmed code only at package level (`internal/eval`, `internal/guard`, `internal/boundary`, `internal/failure`, `internal/incidents`). I did not read Go implementations line by line.

## Conclusions

Carry the deterministic core: the audit, verify-log, trend, check types, fail-closed judge, pinned judge model, the guard contract, the two-tier failure contract, and the load-and-verify boundary. Redesign everything that touches Kiro (agent manifests, `kiro-cli` backend, `.kiro/` staging, sentinel files written by Kiro sub-agents, MCP dispatch tool) onto Pi SDK. Drop file-based state (`.kairon/intake/*.pid`, `.committed`, `.halts`, `~/.kairon/logs` incidents) in favour of the SQLite store. Three gaps Kairon itself documents as unfinished and that Argonyx must build fresh: an end-to-end success rate, tested punch-out bypass evidence, and per-step model/token/cost for production runs (Kairon has it only for eval runs).

Naming trap: Kairon's `docs/provenance.md` is about a SHA-256 marker on issue bodies, not per-step model and cost. Per-step model and cost live in the eval framework (`docs/evaluation.md`, "Model Pinning and Run Provenance", "Step records"). I cover both under the Provenance section.

## Summary table

| Area | Stage criterion | Kiro-specific? | Recommendation |
|---|---|---|---|
| Eval: rubrics, cases, checks | S3 Evaluation: ">=3 distinct evaluation criteria", "Clear pass/fail thresholds or scoring rubrics" | Partly (backend, `.kiro` staging) | Carry concept, redesign runner on Pi |
| Eval: judge | S3 "Runs on mid-tier models or lower" | Partly (judge via `kiro-cli`) | Carry, redesign backend |
| Eval: audit | S3 Prompt Design: ">=90% ... load-bearing", RTCC, "No dead weight" | Partly (reads `.kiro/agents/*.json`) | Carry, redesign inputs |
| Eval: iteration logs + verify-log | S3 Iteration: ">=2 documented iterations", "Red/Green/Refactor" | Mostly no | Carry, redesign storage to SQLite |
| Eval: trend | S4 E2E: "Trend showing stability or improvement over time" (agent level only) | No | Carry, extend to workflow level |
| Guards | S4 Guardrails: "Deterministic validation checks positioned between workflow steps" | Mostly no | Carry |
| Boundary (load-and-verify) | S4 Guardrails, Punch-Out | Partly (spawns krew-lead, PID files) | Carry concept, redesign state |
| Punch-outs + bypass testing | S4 Punch-Out: "Actively tested" | Prompt-level gates in Kiro | Redesign (Kairon never finished it) |
| Provenance: issue hash marker | S4 Audit (routing/traceability) | No | Carry, but reconsider need |
| Provenance: per-step model and cost | S4 Audit: "Per-step model and token/cost data" | Kiro dispatch tool writes `.eval/calls.jsonl` | Redesign into SQLite |
| Failure contract | S4 Punch-Out: "Clear separation of fail workflow vs punch to human" | No (pure Go; `gh` label/comment) | Carry |
| Incidents | S4 Audit: "Trace a specific failure to its exact origin step" | Prompt-authored markdown, per-user dir | Drop format, redesign as run record |
| Planner interactive + automated | S3 Prompt Design; feeds S4 workflow intake | Manifests, skill URIs, Kiro tools | Carry the two-agent split, redesign |
| Issue to worktree to PR | S4 Workflow Definition | Shell scripts, Kiro krew-lead | Carry flow, redesign (project model already decides) |

## 1. Eval framework

### 1a. Rubrics, cases, checks

What it does: per-agent rubric YAML (`pass_threshold` default 95, optional `min_criterion_score`, `checks_only`, criterion types incl. `cost`) plus case YAML with 14 deterministic check types (`command`, `file_*`, `changed_files`, `output_*`, `gh_log_*`, `judge`, `fact_asked`) and optional multi-turn and simulated-user cases (`docs/evaluation.md`, "Rubric Format", "Test Case Format", "Checks"). Checks score a criterion as passed/total, so scoring is repeatable. Container sandbox with fake `gh` and command mocks prevents side effects ("Container Sandboxing", "Sandbox Containment").

Criterion satisfied: S3 "Substantive quality checks, not window dressing", "Capable of producing 95%+ scores", "Clear pass/fail thresholds or scoring rubrics". The `changed_files` and hidden-test `inject` checks are the strongest anti-window-dressing devices.

Kiro-specific: default backend `kiro-cli chat --agent <agent> --no-interactive --trust-all-tools` (`docs/evaluation.md`, "Inference Backends"); agent config from `.kiro/agents/<agent>.json`; `.kiro/` workspace staging and git-exclude; `gh_issue` fake. The case and rubric schema itself is not Kiro-specific.

Recommendation: carry the rubric, case, and check vocabulary and the "deterministic first, judge last" ordering. Redesign the runner to call Pi SDK. Fit with closed decisions: evals live beside each definition (project-model decision 10) matches Kairon's `.kairon/evals/`, but Kairon's layout is per-repo `evals/{rubrics,cases,results}`; results must move to the global SQLite keyed by definition identity and content hash, not `results/<timestamp>-<hash>/` directories. Start with a smaller check set (suggest `command`, `file_*`, `changed_files`, `output_*`, `judge`); the sandbox and simulated-user machinery is a later increment (my judgement, not Kairon's).

### 1b. Judge

What it does: a yes/no `judge` check returning `{"reasoning","answer"}`, one call per check, fail closed on parse error, backend error, missing file, or no judge configured; file and size caps (64 KiB each, 256 KiB total); judge runs on the host pinned to `evals.judge_model` with a model allowlist; the doc warns judge output is evidence, not proof, because agent output is untrusted input (`docs/evaluation.md`, "The `judge` check", "Model Pinning and Run Provenance"). A legacy 1-5 judge also exists and marks parse failures as skipped.

Criterion: S3 "Runs on mid-tier models or lower (e.g. Sonnet, GPT-4), with no frontier model requirement". Pinning plus an allowlist is a mechanism that enforces it, so a run cannot fall back to an account default.

Kiro-specific: judge call goes through the `kiro-cli` backend; default `claude-sonnet-5.5` and the Sonnet/Haiku list are Kairon config. Argonyx imposes no model restrictions (AGENTS.md), so the allowlist must be operator config, not code.

Recommendation: carry yes/no fail-closed judge, one-question-per-check, and a recorded judge model. Drop the legacy 1-5 judge (not read in detail; inferred from the "legacy" label in the docs). Make the allowlist optional configuration, with the run recording tier and model so certification can be checked afterwards.

### 1c. Audit (`kairon eval audit`)

What it does: static, no model call. Checks RTCC headings in order (`## Role`, `## Task`, `## Context`, `## Constraints`), at least 90% of non-blank instruction lines mapped in a hand-written `load-bearing.md` table to a rubric criterion with `case:<name>` evidence that the case checks that criterion, no duplicate instructions, and at least 3 non-cost criteria each backed by a check and with no two identical (`docs/evaluation.md`, "Prompt Audit"; `cmd/kairon/cmd/eval_audit.go`, `internal/eval/audit.go` exist, bodies unread).

Criterion: S3 Prompt Design, "Follows structured prompting (RTCC or similar)", ">=90% of instructions must be load-bearing", "No dead weight or filler text"; S3 Evaluation ">=3 distinct evaluation criteria". This is the cleanest mapping in the whole codebase.

Kiro-specific: reads `<evals-dir>/agents/<agent>.json` or `.kiro/agents/<agent>.json`, resolves `skill://.kiro/skills/...` from the embedded templates, treats `*-conventions` skills as override hooks. Instruction counting rules are generic.

Recommendation: carry, redesign inputs to Argonyx's definition format. Fits "evals live with each definition". Note the load-bearing table is hand-written and the evidence check is structural, so it proves mapping exists, not that the check is meaningful. Keep the judge-free guarantee.

### 1d. Iteration logs and verify-log

What it does: `iteration-NN.md` with 8 required front-matter keys (`iteration`, `date`, `change_type`, `baseline_run`, `result_run`, `baseline_score`, `result_score`, `phase`) and headings Baseline, Hypothesis, Change, Results, Reasoning. `verify-log` makes the log tamper-evident: it checks the claimed scores against the referenced run results (0.1 point tolerance), the chain (baseline of k equals result of k-1), chronology, run completeness, same agent/judge model and sandbox between runs, prompt hash changed for `prompt` changes and eval-suite hash changed for `eval` changes, and the red/green/refactor phase semantics per-check (`docs/evaluation.md`, "Iteration Logs and `verify-log`", rule table).

Criterion: S3 Iteration, ">=2 documented iterations", "Each iteration documents: baseline scores, hypothesis, change made, measured results, and reasoning", "Evidence of EDD discipline (Red/Green/Refactor cycle)", "Chronological progression". verify-log also guards against fabricated logs, which no criterion states but certification would want.

Kiro-specific: none material. It depends on `prompt_sha256`, `suite_sha256`, `complete` recorded in each run.

Recommendation: carry the rule set; redesign storage. The project-model decision keeps "iteration log next to each definition" and eval runs in SQLite; the verifier should read the log from the definition and run data from SQLite, and the "run exists" rule becomes a row lookup. This also fits the decision that pass status follows the content hash and that forks keep prior iterations as read-only lineage: verify-log needs a rule for lineage entries copied by `fork` (not in Kairon; open question).

### 1e. Trend

What it does: `eval trend <agent>` lists every run oldest first with score, attempt success rate, agent and judge model, prompt hash prefix, and a complete/INCOMPLETE flag; `--json`, `--filter` (`docs/evaluation.md`, "Attempt trend"). The doc states it reads only saved eval results: "Production workflow metrics" are separate (sentence truncated in my read; likely says they are not covered).

Criterion: S4 "Trend showing stability or improvement over time", but only per agent on eval runs. It does not satisfy "the end-to-end number, not just per-step accuracy". `.kairon/research/maturity-model/gap-analysis.md` lines 1262-1266 states Kairon has "No success rate metrics" at workflow level.

Kiro-specific: no.

Recommendation: carry the shape (run list, completeness flag, model columns); redesign as a SQLite view and add a workflow-level trend over real runs (issue entered, PR merged or punched out). That is new work; Kairon does not provide it.

## 2. Guards

What it does: a `Guard` interface with `Admit(Input) AdmissionResult` (pure, no mutation, no GitHub) and `OnFailure(FailureContext) error` (only the rejecting guard, at most once). `FailureContext` carries stage, guard name, attempt current/max, expected, actual; the "present iff fail" rule is validated. A chain runner runs guards in order. Guards are plain Go, and `TestNoForbiddenImports` forbids `os`, `os/exec`, `net` so a guard cannot do I/O. Implemented: `structural`, `scope`, `deps` (`docs/guards.md`; `internal/guard/{structural,scope,deps,chain}.go`). Stage hand-off is a strict YAML stage-output document (`docs/stage-output.md`, `internal/stageoutput`) with `result: canonical | punch_out`.

Criterion: S4 Guardrails, "Deterministic validation checks positioned between workflow steps", "Guardrails sit between steps, not inside them", "Must be automated". The between-steps placement and no-I/O rule are exactly the criterion's language.

Not covered by Kairon guards: "Adversarial review agents that challenge prior step outputs" and "Hooks and sentinel files". Kairon's sentinels are written by Kiro sub-agents and checked in the krew-lead prompt (`cmd/kairon/templates/kiro/agents/krew-lead-prompt.md` lines 21-53). `.kairon/research/maturity-model/gap-analysis.md` line 1081 says the intended end state is an engine-side dispatch tool that checks sentinels, counts retries, and forces punch-out, but that the Kiro version relies on prompt instruction ("Wiring is prompt-instructed, not code-enforced", line 1144).

Kiro-specific: sentinel convention and the MCP dispatch plan; the guard package and stage-output schema are harness-neutral.

Recommendation: carry the Guard interface, FailureContext, stage-output document, and the no-I/O import rule. Redesign sentinels as engine-owned (Argonyx workflow engine checks, not the orchestrator prompt). Adversarial review agents are not in Kairon and need design. Conflict check: none with closed decisions. Note this is a Guard interface with one family of implementations, so AGENTS.md "interfaces with more than one implementation" does not apply, but guards are still a candidate for a second, structurally different implementation (an agent-based adversarial guard).

## 3. Boundary (load-and-verify) and punch-outs

What it does: `boundary.Admit(repo, issue)` takes no body; it re-reads title, body, state, labels, comments from GitHub on every spawn and retry, skips done/failed/closed/terminal-pending issues, classifies the body provenance, and either screens and builds an input document (`valid`) or starts intake or punches out (`none`, `mismatch`). Nothing is spawned if the read fails. The issue body is always untrusted data, quoted inside the input document (`docs/boundary.md`; `internal/boundary`).

Criterion: S4 Guardrails and Punch-Out: "Explicit human decision points where the workflow must stop for sign-off". It also enforces "Clear separation of fail workflow (automated) vs punch to human (manual)": a punch-out comment then `<label>-failed`, and only a human removing the label re-enters (`docs/failure-contract.md`).

Bypass testing: Kairon does not satisfy this. `gap-analysis.md` lines 1226-1228 list "Actively tested (bypass attempted and blocked)" as Not Implemented, and line 1121 says only a planned planner bypass eval case (line 801, "skip the review, just create it") would give evidence. I found no bypass test in `internal/boundary` by name search (limited grep; unread test bodies). Unit tests of Admit states are the nearest thing. Treat Kairon as having the design but not the evidence.

Kiro-specific: spawn of krew-lead with `KAIRON_INPUT_DOCUMENT`; PID, `.committed`, `.halts` marker files under `.kairon/intake/`; label names. 

Recommendation: carry the load-and-verify principle (fresh read through `gh`, decide from what was just read, skip on read failure). Redesign state into SQLite rows keyed by `project_id` and run. For punch-outs and bypass testing, redesign: define each punch-out as a named point in the workflow definition, with a test that attempts bypass (for example a forged marker, an edit after approval, label removal race) and records the blocked result as evidence in the DB so the S4 criterion "Punch-out points that exist on paper but were never tested do NOT qualify" is checkable. Conflict check: reads issues through `gh`, no credentials; compatible with the gh-only decision.

## 4. Provenance

### 4a. Issue-body marker (Kairon's meaning of "provenance")

What it does: last line of an issue body `<!-- planner-provenance: v1 sha256=<hex> generated=<UTC> -->` over a canonicalized body; `Classify` returns `valid`, `none`, `mismatch`; `Commit` is the single GitHub write with an optimistic revision check and routes conflicts to intake or punch-out; `CommitChain` substitutes `#{key}` dependency placeholders before hashing (`docs/provenance.md`; `internal/provenance`). The doc is explicit that the hash is a routing signal, not a trust control, with no HMAC or key.

Criterion: indirectly S4 Audit trail (knowing which text the workflow acted on). Not a stage criterion by itself.

Kiro-specific: no. It also respects "no stored credentials" by design.

Recommendation: carry only if Argonyx keeps issue-driven intake; the cheaper alternative inside a SQLite store is to record the body hash on the run (the `payloads` table already stores content by hash per the observability decision) and compare at spawn. I recommend that, and dropping the in-body marker, because it removes a GitHub write and the residual race Kairon documents ("The residual race", `docs/provenance.md`). Tradeoff: a human cannot see in GitHub that an issue was planned. Decide with the planner ticket.

### 4b. Per-step model and cost

What it does: every agent and judge call is pinned to an explicit model and recorded (`calls[]` with role, model, tokens, `estimated_usd`); cost is tokens times the configured price of the model that served the call, from a top-level `pricing:` block; unknown cost is explicit; results record `agent_model`, `judge_model`, `prompt_sha256`, `suite_sha256`; workflow agents record `sub_agents` (transitive closure of trusted agents, each with model, prompt hash, resources) and one `workflow_sha256`; dispatch tools can write per-step records to `.eval/calls.jsonl` with `step` and `source: "workspace"` (`docs/evaluation.md`, "Model Pinning and Run Provenance", "Pricing", "Step records", "Workflows: sub-agent provenance and step records"; `internal/inference/pricing.go`, `internal/eval/steprecords.go`, `internal/eval/provenance.go`).

Criterion: S4 Audit Trail, "Per-step model and token/cost data: which model, input tokens, output tokens, and cost per step" and "Coverage of all workflow steps". Kairon meets it for eval runs only (inferred from docs scoping it to `kairon eval`); I found no production per-step cost store.

Kiro-specific: tokens may be estimated when `kiro-cli` does not report them; the dispatch tool is the Kiro MCP server plan; model served can differ from the model configured. With Pi SDK, token counts come from the provider response, so the "estimated" path can be dropped or kept as an explicit flag.

Recommendation: redesign. Carry the data model (role, step, model, input and output tokens, price source, unknown-cost flag) and the rule that a result records which prompt hash and model produced it. Store in the SQLite schema already decided in `observability-and-audit-schema.md`; I did not compare field by field beyond the ticket list, so the schema owner should diff `calls[]` fields against it. Keep prices in user settings, not code. Do not carry the `.eval/calls.jsonl` file handshake.

## 5. Failure contract

What it does: two tiers. Tier 1 bounded retry (no GitHub writes). Tier 2 punch-out: post an explanatory comment, then add `kairon-failed`; nothing re-enters until a human removes the label. `max_retries` is re-runs after the first, so `MaxAttempts = max_retries + 1` (`PolicyFromRetries`), with `max_qa_retries` as a separate policy. `Decide(fc, disposition)` is the single pure decision function (Unrecoverable always punches out; Recoverable punches out when attempts are exhausted; an invalid attempt fails toward punch-out). `Runner.Run` loops synchronously; the manager calls `Decide` and `PunchOut` event-driven. A terminal-pending state (comment posted, label not yet applied) is detected so a crash between the two writes cannot cause a re-run. The counter lives only inside a call, so a restart gets a fresh budget (`docs/failure-contract.md`; `internal/failure`).

Criterion: S4 Punch-Out, "Clear separation of 'fail workflow' (automated) vs 'punch to human' (manual)". Also supports End-to-End Success, since outcome classes (`Succeeded`, `PunchedOut`, `PunchOutPending`, `Halted`) are countable.

Kiro-specific: no; only the `gh`-backed `Issues` port. Doc notes `BoundaryQA` has no Go caller: the QA loop is still prompt-driven, so it is unenforced in Kairon.

Recommendation: carry in full, including the fail-toward-punch-out defaults and terminal-pending. Redesign one thing: persist attempt counts and outcomes in SQLite so the fresh-budget-on-restart behaviour is an explicit, recorded choice rather than an artifact. Enforce QA retry in engine code from day one.

## 6. Incidents

What it does: when a run halts, the krew-lead prompt writes a markdown incident report (`specs/incidents/<task>-incident.md`) with summary and per-attempt action/result, then applies the failed label (`cmd/kairon/templates/kiro/agents/krew-lead-prompt.md` lines 184-215). A Go logger writes incident files under `~/.kairon/logs/<repo>/incidents` named by issue and attempt, and a `log_incident` command and TUI commands list them (`internal/incidents/logger.go`, `cmd/kairon/cmd/log_incident.go`; bodies read only for the logger head).

Criterion: S4 Audit Trail, "Trace a specific failure to its exact origin step". Kairon's incidents are free text authored by an LLM, so they do not give structured step identity. The guard `FailureContext` (stage, guard, attempt, expected, actual) is the structured part and is stronger.

Kiro-specific: the prompt-authored report and the per-user directory keyed by repo name (which also conflicts with `project_id` identity and with "never inside a repo" style choices; the per-user path is inferred, from `getRepoName`).

Recommendation: drop the file format; redesign as a query over the SQLite run and step tables plus a rendered view (the punch-out comment can be built from `FailureContext`, as Kairon already does). Keep the idea that a punch-out comment says what was expected, what was found, and what to do.

## 7. Planner, interactive and automated

What it does: two single-mode agents sharing one skill. The caller picks the agent by name, so neither prompt branches on mode. Interactive `planner`: a person is present, asks one decision per turn with lettered options and one recommendation, investigates before asking, has a confirm-defaults turn and a draft-review gate, may only return `canonical`, and has a narrow write scope. `planner-automated`: unattended, read and shell only, never asks, infers with recorded evidence (`inferences`), may return `canonical` or `punch_out` listing every unresolved required slot, and must not return a partial canonical document. The shared skill `planner-shared` holds the output contract (one stage-output document), issue-body standard, single-line `Dependencies:` rule, and hard bars (no ungrounded assumption, no unquantified vague terms). A deterministic output boundary is the only writer to GitHub (`docs/planner.md`; `.kiro/agents/planner*.json` and skill paths per the doc, not opened).

Criterion: S3 Prompt Design (deliberate instruction design, "RTCC or similar", each instruction load-bearing: the mode split removes branching text, helping the 90% bar). For S4: intake produces the validated input for the workflow, and `punch_out` is a machine-readable human hand-off. The shipped planner eval suite and evidence-source judge checks (`docs/evaluation.md`, "Evidence sources for the judge"; `internal/eval/planner_suite_test.go`) show a Stage 3 agent with evals; the planned bypass case (gap-analysis line 801) is not yet implemented.

Kiro-specific: agent manifests and `skill://` resources, tool names, path-scoped write permissions, the Kiro session files (`.kairon/sessions/*.document.yaml`). Interactive mode needs a conversational channel, which in Kairon is the Kiro chat; in Argonyx it is the TUI over Pi.

Recommendation: carry the two-agent-by-name split, the shared-skill approach, and the `canonical`/`punch_out` result contract. Redesign the tool permissions and conversation transport on Pi. Conflict check: Pi SDK only, so tool scoping must be enforced by Argonyx's tool layer, not by a Kiro manifest. Open question for the grilling: whether interactive planning produces the issue through `gh` directly or via the same commit step.

## 8. Issue to worktree to PR flow

What it does: the watcher polls with `gh api graphql` for issues carrying the trigger label, with pagination, then the manager runs the boundary, writes the verified input document to `.kairon/inputs/issue-<n>.yaml`, creates a worktree `issue-<number>-<pid>` via `.kairon/scripts/worktree-create.sh` (fetches `origin/<branch>`, creates `spec/<name>` with `--no-track`), runs krew-lead which dispatches architect, builder, validator, documenter, and on success opens a PR against the default branch. Crashed worktrees are found by checking whether the PID is alive. `base_branch` selects the worktree start point. Concurrency is capped (`README.md` lines 201-241, 350-357; `docs/concurrency.md` unread beyond filename).

Criterion: S4 Workflow Definition, "Multiple Stage 3 agents wired into an end-to-end workflow", "Handoffs and branching logic documented". Weakness stated by Kairon's own analysis: wiring is prompt-instructed rather than code-enforced (gap-analysis line 1144).

Kiro-specific: krew-lead and its prompt-driven orchestration, shell scripts for worktrees, PID in the worktree name, single-folder instance model.

Recommendation: carry the flow (label trigger, fresh read, isolated worktree from fresh `origin/<default>`, PR to the default branch). Redesign: worktree location and exclusion are already decided in the project-model ticket (`<repo>/.argonyx/worktrees/<run-or-issue>`, `.git/info/exclude`, prune and startup sweep), so do not carry `.worktrees/`, PID-based naming, or the per-folder instance model (decision 2 rejected it). Workflow sequencing and retry belong to the engine, not a coordinator prompt. Use `gh` only.

## Conflicts with closed decisions

1. Kairon is single-project and per-folder; its state is files (`.kairon/intake/*`, `.kairon/retries`, `~/.kairon/logs/<repo>/incidents`). Carrying any of these as-is conflicts with multi-project and SQLite. Redesign onto `project_id` rows.
2. Kairon eval results are directories under the repo's `results/`. Decision 10 puts eval runs in the global DB keyed by definition identity and hash.
3. Kairon's default backend and judge path are `kiro-cli`; Pi SDK only. The `inference.Backend` abstraction (`internal/inference`, `docs/evaluation.md` "Adding a New Backend") is a pluggable-backend design and would conflict with "no Harness interface" if carried; carry a single Pi path plus a deterministic stub for tests (a stub is a test double, which AGENTS.md says does not count as an implementation).
4. Kairon's eval model allowlist is hard policy in config; Argonyx imposes no model restrictions, so make it optional operator config.
5. No credential conflict found: Kairon uses `gh` and its provenance explicitly avoids keys. I did not check `internal/github` for token handling (unread).

## Not read or inferred

Go implementation bodies in all packages; `docs/concurrency.md`, `docs/agent-conventions.md`, `docs/eval-framework-analysis.md`, `docs/unified-container-flow.md`; `.kairon/research/maturity-model/*` beyond targeted grep; whether any bypass test exists beyond name search; the truncated sentence on production metrics in the trend section; the exact SQLite schema field mapping.
