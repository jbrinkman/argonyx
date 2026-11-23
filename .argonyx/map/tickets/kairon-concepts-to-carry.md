# Kairon concepts to carry

Type: research (AFK)
Status: closed
Claimed by: scout subagent (826372d8), reviewed live with owner
Blocked by: none

## Question

Read-only. Which Kairon designs map to Stage 3 and Stage 4 criteria and are worth carrying into Argonyx as concepts? Cover the eval framework (audit, rubrics, judge, iteration logs, verify-log, trend), guards, boundary (punch-outs and their bypass testing), provenance (per-step model and cost), the failure contract, incidents, the planner's interactive and automated modes, and the issue to worktree to PR flow. For each: what it does, which stage criterion it satisfies, what is Kiro-specific and must be redesigned, and a recommendation (carry, redesign, drop). Source is `github.com/jbrinkman/kairon` and its `docs/`. No code is copied or ported.

## Resolution

Closed. Findings: [kairon-concepts-to-carry.findings.md](kairon-concepts-to-carry.findings.md). The findings are inputs to discussion, not decisions. Argonyx exists partly because Kairon took ever more effort to reach full Stage 3 and Stage 4 support, so Kairon's patterns are not assumed. Nothing carries over by default; each item is argued again in the ticket that owns it.

Reliability: the research read Kairon's docs and package-level code, not the Go bodies. Claims that Kairon lacks something (bypass tests, production per-step cost, workflow success rate) rest on docs and name searches.

What the research suggests worth considering:

- Stage 3 audit (RTCC, 90% load-bearing mapping, at least 3 distinct criteria) is a static, model-free check and the cleanest match to the Stage 3 text.
- Rubrics and cases with deterministic checks first and a fail-closed yes/no judge last, with the judge model pinned and recorded.
- Guards as pure checks between steps that may not do I/O.
- A two-tier failure contract: bounded retry, then punch-out that only a human clears.
- A fresh read through `gh` before every spawn.
- Interactive and automated planner as two agents sharing one skill.

Kairon gaps that Argonyx must design fresh: workflow-level end-to-end success rate, tested punch-out bypass evidence, adversarial review agents, and per-step model and cost for production runs.

## Open questions handed to other tickets

1. **Planner provenance (GitHub integration, planner).** Replace the in-body marker with a DB record: when the Argonyx planner creates an issue it stores `project_id`, issue number, canonicalized body hash, and creating run. At spawn the issue is re-read and compared: match means planner-created and unedited, no row means manual or foreign (goes through intake), differing hash means edited after planning. Limit: the DB is local to one installation, so an issue created elsewhere or after DB loss looks manual, which fails safe. A visible label could be added later.
2. **Iteration evidence (Stage 3 eval design).** Kairon has agents hand-write iteration logs and a `verify-log` command audit them against saved eval results (scores within tolerance, baseline-to-result chain, chronology, same models and sandbox, prompt or suite hash changed as claimed, red/green/refactor phase semantics). Argonyx could instead generate iteration numbers from the DB so an agent supplies only hypothesis and reasoning, which may remove most of the verifier. Open: which design, and how fork-copied lineage entries are treated (project-model decision 9).
3. **Initial eval check set (Stage 3 eval design).** Start from `command`, `file_*`, `changed_files`, `output_*`, and `judge`. Amend as real agent and skill evals require. Sandbox and simulated-user cases come later if needed.
4. **Model allowlist (config).** Argonyx imposes no model restrictions, so any allowlist is optional operator config. Runs record tier and model so Stage 3 "mid-tier or lower" can be checked afterwards.
5. **Inference backends.** Pi SDK only. A deterministic stub for tests is a test double, not a second implementation.
6. **Sentinels and retries (Stage 4 guardrails).** Engine-owned, not prompt-instructed. QA retry enforced in engine code.
7. **Punch-out bypass evidence and workflow success rate (Stage 4).** New design work; record blocked bypass attempts as evidence in the DB.
8. **Planner write path (GitHub integration).** Whether interactive planning creates issues through `gh` directly or through the same commit step as automated planning.
9. **Observability diff.** Compare Kairon's `calls[]` fields (role, step, model, tokens, price source, unknown-cost flag) against the closed observability schema.

## Impact on other tickets

- **GitHub integration shape:** questions 1 and 8; the fresh-read-before-spawn idea.
- **Stage 3 eval framework (not yet specified):** questions 2 and 3; hash-keyed definition identity from the project model.
- **Stage 4 guardrails and punch-outs (not yet specified):** questions 6 and 7; guard and failure-contract ideas.
- **Workflow and agent definition format:** the two-agent planner split and shared skill.
