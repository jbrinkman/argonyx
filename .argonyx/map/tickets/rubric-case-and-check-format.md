# Rubric and case format, the check vocabulary, and scoring semantics

Type: grilling
Status: closed
Claimed by: jbrinkman (claude session)
Blocked by: eval-framework-adopt-or-build

## Question

Starting point, per the owner: Kairon's rubric YAML, case YAML and check vocabulary (read `~/projects/kairon/docs/evaluation.md`, sections Rubric Format, Test Case Format, Checks, and `internal/checks`), carried over by default and refined where Pi, the database or Argonyx's definitions call for it. For each departure from Kairon, say what changed and why. Then answer:

What do evals/rubric.md and evals/cases/ contain, which Check types exist at the start, and how is a score computed? Cover: the file formats (Markdown or YAML, validated with typebox, unknown keys warn), the initial check set (Kairon's candidates: command, file_exists, file_absent, file_contains, changed_files, output_contains, output_not_contains, judge; amend as real built-in agents and skills require), how a Check maps to exactly one Criterion, the pass threshold (Stage 3 needs a clear threshold and 95 percent attainable), a per-criterion floor, how repeats are scored, and how the rubric makes Stage 3's at least three distinct Criteria checkable (what makes two Criteria distinct). Skills and agents must both be covered. Hashing is already settled: status_hash covers rubric.md and cases, not iterations. Binding: docs/maturity-model/stage-3.md; AGENTS.md (one global SQLite store, insert-only event tables, project_id on every run, Pi is the only runtime, unit tests hermetic with fakes). Vocabulary: GLOSSARY.md (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration).

## Resolution

Closed. Decided with the owner (2026-12-16). Kairon's design is the starting point; each departure is named.

**Files (decided).** Pure YAML, validated with typebox, unknown keys warn. This is a rename from `docs/definitions.md`: `evals/rubric.md` becomes `evals/rubric.yaml`. Nothing in an eval is interpreted from prose, so scoring is repeatable. Layout: `evals/rubric.yaml`, `evals/cases/<name>.yaml`, `evals/cases/fixtures/<name>/**`, `evals/iterations/*.md`. Fixtures sit under `cases/` so that a fixture change changes `status_hash`. A case carries `name`, `description`, `input` (sent verbatim as the agent's `task`), optional `workspace` (a fixture directory copied into a fresh workspace), optional `timeout`, optional `metadata` (labels for the runner's case filter, never scored), and `checks`. Kairon's `output` (pre-captured), `min_score`, `turns`, `simulated_user`, `setup`, `requires_sandbox`, `gh_issue`, `mocks` and `stub` are dropped (non-interactive agents; sandboxing is issue 55; the check engine is unit-tested with in-code fixtures).

**Rubric (decided).** `pass_threshold` (percent in (0, 100], default 95), `min_criterion_score` (default 80, always on), `repeats` (default 3, recorded in the eval run header; the runner may override and records the value used), `rationale` (text, for people), and `criteria`. A criterion has `name`, `description`, and `dimension` from a closed set: `outcome`, `grounding`, `contract`, `scope`, `process`, `communication`. Kairon's `scoring: 1-5`, `deterministic` and `type: cost` are dropped: eval cost comes from `eval_calls`.

**Score (decided).** Checks only, weight 1 each. Score = passed check results / total check results, pooled over every case and repeat, as a percent. An eval passes when the pooled score is at least `pass_threshold` and every criterion's pooled percent is at least `min_criterion_score`. The attempt success rate (attempts at or above threshold) is reported and never decides the verdict. Per-case `min_score` is dropped, so there is one clear threshold. The verdict query and the status view are left to eval-reports-and-verdicts.

**Distinct criteria (decided).** Load validation: at least 3 criteria with at least 3 distinct `dimension` values; every criterion has at least one check in some case; every check names exactly one existing criterion; a criterion with no check is a fatal load error. Distinctness is a database query over dimensions. It is a proxy, so the prompt audit (prompt-structure-audit) still reviews whether criteria really differ.

**Bad endings (decided).** Agent-caused endings (timeout, `invalid_result`, aborted by limits) score 0 for the case result: every check fails, the denominator is kept, no checks or judge calls run. A provider or runner `error` is an `errored` case result, never scored 0, and makes the run incomplete (eval-data-model).

**Checks at the start (decided).** Carried from Kairon: `command`, `file_exists`, `file_absent`, `file_contains`, `file_not_contains`, `changed_files`, `output_contains`, `output_not_contains`, `judge`. New, for Pi and Argonyx: `result_field` (asserts on a field of the validated result envelope; the field path is validated against the agent's `result` schema at load; agents only) and `tool_called` and `tool_not_called` (asserts on the recorded `eval_tool_calls`, with an optional argument pattern, answerable from the database). Dropped from Kairon: `output_document_valid` (it parses a Kairon-only format), `gh_log_*` and the fake `gh`, `fact_asked` and `fact_not_asked`, and the `turn` field. `result_valid` is not added: an invalid envelope already fails the case result.

**Patterns (decided).** `pattern` is a JavaScript RegExp source with an optional `flags` field limited to `i`, `m`, `s`. It is compiled at load and a bad regex is a fatal load error. Kairon's inline flags such as `(?m)` do not exist in JavaScript. Check paths are workspace-relative, forward-slash, with no `..` or absolute path, resolved with `node:path`.

**Skills (decided).** A skill uses the same rubric, cases and checks, run on the eval host. A skill declares its tools in the standard `allowed-tools` field of `SKILL.md`. Pi parses that field and ignores it (`pi-coding-agent` `docs/skills.md`), so there is no conflict, and the eval host enforces it. This is the declared-tools field handed over by eval-data-model. `result_field` does not apply to a skill eval, since the host has no schema of its own.

**Judge check shape.** `type: judge`, `question`, optional `files`, as in Kairon. Fail closed, as already decided in eval-data-model. Who judges, on which tier, the prompt and the trust rules belong to eval-judge-design.

**Consequences to carry into specs.**
- `docs/definitions.md` and `packages/argonyx/src/definitions/hash.ts` (`RUBRIC = "evals/rubric.md"`), with their tests, change to `evals/rubric.yaml`. Both load-bearing statements about `status_hash` change with them.
- The built-in architect's `evals/rubric.md` (numbered prose, applied by a person) and its case are rewritten as `rubric.yaml` and a YAML case. Its prose items map onto criteria: item 2 becomes `tool_called` checks (`process`), item 3 `result_field` and `file`-style checks on plan scope (`outcome`), item 4 a `judge` or `output_contains` check (`contract`). `test/library/architect-existing-tests.test.ts` and the issue-arg-69 spec reference the old file. The spec is frozen once a PR exists, so this is reported to the owner, not edited.
- The skill-definition validation must check each `allowed-tools` name against the known tools.
