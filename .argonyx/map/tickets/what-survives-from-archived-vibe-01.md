# What survives from the archived vibe-01

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: Pi SDK capability check

## Question

Walk decisions D1 to D11 and the requirements R1 to R10 of the archived vibe-01 and rule on each: keep, change, or drop under the Node/TS and Pi-provider direction. Candidates likely to survive in some form: one orchestrator that only delegates, profiles as switchable config, tiers mapped to models, credentials as references only, no imposed provider or model restrictions, profile resolved once per run. Candidates likely to drop: Harness interface, adapter matrix, Go-hosted delegate MCP server, contract test suite. Output: the surviving requirements, stated fresh, for the workflow definition and MVP skeleton tickets to consume.

## Resolution

Closed. Each archived decision (D1 to D11) and requirement (R1 to R10) was ruled on under the Node/TS and Pi-provider direction. Pi owns provider connections and auth, which removes most of what vibe-01 put into profiles.

### Dropped

The `Harness` interface (D10, R10), the adapter matrix and per-adapter specs (D3, `vibe-02` to `vibe-05`), the Go-hosted delegate MCP server (D9), the contract suite, the adapter part of R6, and the `env:NAME` credential reference mechanism (D6, R8). Pi providers are the extension point. D11 survives as documentation only: Pi is the certifying mode, CLI-backed Pi providers (claude-cli, kiro-cli-acp, devin-cli-acp) are supported but non-certifying, and nothing certification-relevant may depend on them. The Kiro and Devin extensions are owned by the project, so their token estimation is our code and its methodology must be documented under the observability decision.

### Surviving requirements, stated fresh

1. **Profile (D1, D2, D7, R2, R5).** A profile is a named tier-to-model map of Pi `provider/model` ids. It holds no URL, key, or harness kind. Profiles live in user settings in the config repo. One active profile per installation, overridable per invocation (`--profile`, then environment, then the setting). It is resolved once at the start of each workflow run and snapshotted on the run record. A switch affects new runs only. Per-project profile selection is not MVP.
2. **Models (D4, R3).** An agent names a tier or an explicit model, which overrides the tier. Tier names are user-defined. At definition load time Argonyx validates that every tier any agent uses is mapped by the active profile, and fails before the run if not. The harness never chooses a model.
3. **No restrictions (D5, R4).** Argonyx imposes no provider or model restrictions. An optional `allowed_models` setting, empty by default, rejects resolved models not on the list. The run records the model actually used.
4. **Credentials (D6, R8).** Argonyx stores no credentials and no references to them. GitHub goes through `gh`; LLM provider auth belongs to Pi. The rule that Argonyx never logs, prints, or commits secrets stays and applies to the redaction filter and transcripts. A preflight may confirm the profile's models resolve through Pi.
5. **Orchestrator (D8, R1, R9).** One orchestrator per workflow, an ordinary agent session whose only tool is `delegate` (Pi `noTools` plus `customTools`). The delegate tool is the engine's step boundary, and routing is dynamic only among legal next steps:
   - **Guards run inside `delegate`.** Engine code runs pre-guards, then the subagent, then post-guards, and returns only a structured verdict or the validated result envelope. The orchestrator never sees unguarded output and cannot name, skip, or reorder guards. Guards are attached to agents or transitions in the workflow definition.
   - **Transitions are enforced.** The workflow declares legal handoffs. A `delegate` call that breaks the order is rejected by the engine.
   - **Completion is engine-decided.** The workflow declares required steps. A run succeeds only when records show every required step ran with passing guards. Side effects such as opening a PR happen only as a gated step or engine action.
   - **Punch-out is engine state.** A punched-out run is marked in the DB. The orchestrator has no tool to resume it; only a human action does.
   - **Bypass evidence.** Stage 4 bypass tests attempt out-of-order calls, early completion claims, prompt-injected "skip the check" instructions, and subagent output telling the orchestrator to proceed. Blocked results are recorded in the DB as evidence.
   - **Residual limits.** Guards guarantee a check runs, not that the check is good (Stage 3 evals cover guard quality). Guards on write-capable steps check resulting state (diff, scope), not only the agent's report. Adversarial reviewers get fresh context, never the producer's history.
6. **Tools per agent.** Every agent definition has an explicit tool allowlist with no default; a missing list is a load error. Enforced through Pi `tools`, `noTools`, and `customTools`. No extensions or MCP tools unless listed. The orchestrator's list is fixed to `delegate`. Every agent works in the run's worktree.
7. **Results.** Each agent declares a small result envelope (`status`, `summary`, artifact references) validated by a structural guard. Bulk content stays in the worktree and in `payloads` by hash. The orchestrator receives the envelope and the payload hash. An invalid envelope counts as a guard rejection.
8. **Cancellation, timeouts, loops.** Cancelling a run cancels the orchestrator and any active subagent; the run is recorded `cancelled`. Each step has a timeout from its definition with a configurable default. Each run has a maximum number of `delegate` calls, so a looping orchestrator ends in an engine-decided failure. Per-run cost budgets are not MVP.
9. **Concurrency.** One active step per run in the MVP, sequential delegation. Parallelism comes from many runs across projects under the two caps. Parallel steps within a run wait for the Pi concurrency spike.
10. **Definition format must express** (format and syntax belong to the Workflow ticket). Agent: name, prompt (versioned by content hash), tier or explicit model, tool allowlist, result schema, evals alongside. Workflow: orchestrator prompt and tier, delegable agents, legal transitions, required steps, pre and post guards per agent or transition, named punch-out points, step timeouts, call cap. Both fit the settings versus definitions split, the shared library with override and fork, and a load-time validator that rejects any definition missing a field above.
11. **Non-goals survive.** No automatic profile fallback when credits run out, no switching profiles mid-run, no persistent memory beyond a Pi session. One change: an agent's explicit `model` may name a different provider than the profile's, so mixing providers within one workflow is allowed through that override, not as a profile feature.

### Amendment (from the Workflow and agent definition format ticket)

Surviving requirements 5 to 10 above were written around an LLM orchestrator. That orchestrator is dropped. The engine executes the workflow deterministically, driven by an architect-authored plan, and routes from conditions on validated step results. Changes:

- **Requirement 5 (orchestrator):** reversed. There is no orchestrator agent and no `delegate` tool. The guard, enforced-transition, and engine-decided-completion rules survive, now enforced by the engine against its own routing. Punch-out remains engine state. Bypass evidence targets forged result envelopes, prompt injection carried in artifacts, and out-of-scope changes.
- **Requirement 6 (tools per agent):** survives for every agent; the orchestrator's fixed `delegate` tool list no longer exists.
- **Requirement 7 (results):** survives unchanged. Result envelopes are validated, and enum or boolean fields drive routing.
- **Requirement 8 (cancellation and loops):** cancellation applies to the engine and any active agent session; the `delegate` call cap becomes `max_step_executions`.
- **Requirement 9 (concurrency):** unchanged, one active step per run.
- **Requirement 10 (definition format):** the orchestrator prompt and tier fields are gone; the format is defined in the Workflow ticket.
- **Original R1 of vibe-01** ("single orchestrator whose sole job is to route") is explicitly dropped by the owner. Stage 5's dispatch-only coordinator is a separate later concept.

### Open item

Whether Pi supports concurrent in-process sessions is unverified (see the Pi SDK findings). It becomes a spike in the MVP skeleton spec and gates parallel steps.

## Impact on other tickets

- **Workflow and agent definition format:** now unblocked. Consumes surviving requirements 5 to 10.
- **Node/TS stack and repo layout:** the AGENTS.md rewrite drops the harness-neutrality section and the credential-reference rule, and keeps the "never log, print, or commit secrets" rule.
- **Observability schema:** guard verdicts, rejected transitions, punch-out and bypass-attempt records, the profile snapshot, and call-cap and timeout outcomes must fit the step-level records already decided. Document the Kiro and Devin estimation methods.
- **Stage 4 guardrails and punch-outs (not yet specified):** consumes requirement 5, including bypass testing.
- **Stage 3 evals:** guards and their schemas need evals like any definition.
