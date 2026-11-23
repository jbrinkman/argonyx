# Argonyx subagent capability

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: none (Node/TS stack and repo layout is closed)

## Question

How does Argonyx own its subagent (delegation) capability? Argonyx must not depend on any Pi extension being installed on the machine, and it must not be affected by extensions discovered on it. This ticket produces a design for a spec, not code.

Settled before this ticket:

- In-app only at MVP. Packaging as a Pi extension is a post Stage 4 item. The code must stay isolated enough to package later.
- There is no LLM orchestrator and no `delegate` tool (see the amendment in "What survives from the archived vibe-01" and the Workflow and agent definition format ticket). The workflow engine runs agent sessions directly, deterministically, from the ordered workflow and the architect's plan. This capability provides the agent session runner the engine calls: it starts a session for an agent definition, streams events, enforces the tool allowlist, timeouts, and cancellation, and returns the validated result envelope. Guards, gates, loops, and routing belong to the engine, not here. Sequential steps per run in the MVP.
- Isolation rules to carry into the spec: one package with no imports from Argonyx workflow, DB, or project code; a narrow API; guards, step recording, and project logic injected as hooks; no global state and no reads of Argonyx config; its own tests; a lint rule enforcing the import boundary.

Inputs from the Node/TS stack and repo layout ticket: the package is `packages/subagents` in a pnpm workspace, `engines >=22.19.0` (Pi's floor, so no Node 26-only features), it depends only on the Pi SDK, it receives its logger and every hook as parameters (the logger typed structurally, no pino import), pnpm's strict layout plus a Biome restricted-imports rule enforce the boundary, tests use Vitest and run on Node 22.19 and 26 across Ubuntu, macOS, and Windows, and Pi packages are pinned to an exact version.

Questions to decide:

1. **Starting point.** Compare three bases and recommend one: (a) fork pi-subagents (`github.com/nicobailon/pi-subagents`, MIT, pinned commit) and trim unneeded features, (b) build up from Earendil's example (`examples/extensions/subagent/`, about 1,400 lines, MIT per package.json), (c) from scratch against the Pi SDK. Judge by effort, how much must be removed or added, how well each fits the engine-owned guard design, and long-term maintenance (upstream drift, whether Argonyx tracks upstream at all). Read source from the GitHub repos, not the compiled npm bundle.
2. **Execution model.** In-process `createAgentSession` versus a separate `pi` process per subagent (the example's approach). Cover the `pi` binary dependency, event access for the SQLite store, crash isolation, cancellation, concurrency (depends on the Pi concurrency spike), and how the engine's pre and post guards and gate runs wrap a session in each model. Whether a second backend is ever needed.
3. **Isolation from the machine's Pi setup.** What `DefaultResourceLoader` discovers automatically (global and project extensions, skills, AGENTS.md files) and how to lock a session to exactly the extensions, skills, tools, and context files Argonyx names (`noExtensions`, `additionalExtensionPaths`, `extensionFactories`, `agentsFilesOverride`, `skillsOverride`). Verify by running, not by reading docs alone.
4. **Prompt context.** Agent prompts run on top of Pi's base system prompt. Project context files (AGENTS.md) are inherited by default with a per-agent switch to turn them off. User-global context is excluded. Each agent session starts with fresh context, never a fork of the parent. Confirm the exact settings.
5. **Hook interface.** The shape of the narrow API and hooks: run an agent from a spec, stream events, step and LLM-call recording hooks, cancellation, timeouts (per step and per tool), result envelope validation. Pre and post guards live in the engine and call this API.
6. **Features to take from pi-subagents.** Candidates: per-tool timeouts and runtime deadlines, acceptance and `mutationTools` concepts for guard design, run and step status artifacts, stop and cancel handling. Out: missions, external CLI runners, machine placement, persistent memory, nesting.
7. **Licensing and notices.** A `THIRD_PARTY_NOTICES` file at the repo root and a header comment on any file substantially derived from another project, with the upstream commit recorded. Verify the upstream Pi repository LICENSE text before copying anything from Pi. Improving's own review of the policy still applies.
8. **Evidence.** Which tests prove the isolation requirements (a session on a machine with extra extensions installed behaves the same), the import boundary, and cancellation.

Output: a decision record for the questions above, and the inputs the MVP skeleton spec needs.

## Resolution

Closed. Decided live with the owner, except items 6 to 8, which are recommendations filed for review (marked below). Evidence: [argonyx-subagent-capability.findings.md](argonyx-subagent-capability.findings.md).

1. **Starting point.** Build `packages/subagents` from scratch against the Pi SDK. Forking `pi-subagents` is rejected (380 files, 5.7 MB of TypeScript, a single 485 KB executor file, built around its own orchestration). Building on Pi's example is rejected (about 1,260 lines, and it spawns a `pi` process per subagent, which conflicts with decision 2). No code is copied from either; only concepts are taken.
2. **Execution model.** One in-process `createAgentSession` per agent step. No `pi` binary dependency, direct access to SDK events for the SQLite store, and cancellation through `abort()`. Concurrency across runs is supported (verified, see findings), which closes the Pi concurrency spike for in-process sessions. A separate-process backend is not needed now; the narrow API leaves room for one. Tradeoff accepted: a host crash ends all active runs, covered by decision 9.
3. **Isolation from the machine.** Verified by running. Default discovery loads global and project extensions, skills, and AGENTS.md files from the user directory, parent directories, and the project. The package always builds its loader with `noExtensions`, `noSkills`, `noPromptTemplates`, `noThemes`, an `agentsFilesOverride` that keeps only the worktree's own AGENTS.md (or none when the agent opts out), in-memory settings and session manager, and `extensionFactories` for anything Argonyx names. Callers cannot re-enable discovery. Tool allowlists were exact in the resulting session.
4. **Prompt context.** Confirmed: the agent body goes in through `appendSystemPrompt`, on top of Pi's base prompt. Project AGENTS.md is inherited by default and an agent can turn it off. User-global and parent-directory context is excluded. Each session starts fresh.
5. **API and hooks.** One function, `runAgent(spec, hooks, signal)`, returning an `AgentRunResult` (`completed`, `aborted`, `timeout`, `error`, `invalid_result`). The spec carries everything already resolved by the engine: `cwd`, an explicit `provider/id` model (the engine maps tiers), optional `thinking`, `promptAppend`, a required `tools` allowlist, explicit extension and skill lists, `contextFiles` (`project` or `none`), `task`, `resultSchema`, and `limits` (`stepTimeoutMs`, optional `toolTimeoutMs`, `maxResultRetries` default 2). Hooks are all optional and injected: `onEvent` (Pi session events passed through), `onUsage`, `beforeToolCall` (`allow` or `deny` with a reason), and a structurally typed `logger`. The result envelope is returned through a built-in `submit_result` tool whose parameters are the agent's schema; invalid input returns to the agent as a tool error, up to the retry limit, then `invalid_result`. One `AbortSignal` carries cancellation, and the step timeout aborts the session. Guards, gates, retries, routing, and step records are the engine's. Open for the spec: whether Pi's built-in `bash` tool accepts a runtime deadline.
6. **Features from pi-subagents (recommendation, unreviewed).** Concepts only: per-tool and runtime deadlines, the acceptance idea behind engine guards, run and step status artifacts, and stop and cancel handling. Out: missions, external CLI runners, machine placement, persistent memory, nesting, parallel handoff, scheduled runs.
7. **Licensing and notices (recommendation, unreviewed).** Because no code is copied, no derived-file headers and no `THIRD_PARTY_NOTICES` entry are needed for these two projects. Create the notices file and the header comments (with the upstream commit) the first time any file is derived from another project. Verify the upstream Pi LICENSE text before copying anything from Pi. Improving's own review of the policy still applies.
8. **Evidence (recommendation, unreviewed).** Package tests, run with a fake provider (no network, as in the findings): (a) isolation, a session in a fake machine setup with a global extension, skill, and AGENTS.md files in the user, parent, and project directories sees none of them; (b) the exact tool list; (c) import boundary, a lint rule plus a test that fails if the package imports Argonyx workflow, DB, or project code or reads Argonyx config; (d) cancellation, `abort()` and step timeout end a session with the right status and leave a concurrent session untouched; (e) concurrency, two sessions with different `cwd` and tools do not cross; (f) `submit_result` validation, retry, and `invalid_result`; (g) `beforeToolCall` deny. Run on Node 22.19 and 26 in the CI matrix.
9. **No crash recovery of sessions.** Agent sessions are in-memory and not resumable. A crash is handled by discarding the run's worktree and starting a new run (see the amendment to the GitHub integration shape ticket). The runner needs no checkpoint hooks.

### Inputs for the MVP skeleton spec

- Package `packages/subagents`, `engines >=22.19.0`, depends only on the Pi SDK, pinned exactly.
- Spike tasks in the spec: Node 22.19 verification of the tests above, `node:sqlite` on 22.19 (from the observability ticket), Pi `bash` runtime deadline, loading a real provider extension (for example claude-cli) through `extensionFactories`.
- The Pi concurrency spike is closed for in-process sessions, with a note that it was verified on Node 24 with a fake provider.

## Impact on other tickets

- **GitHub integration shape:** crash recovery simplified (amendment added there).
- **Observability and audit schema:** `interrupted` is a terminal outcome and recovery-specific events are removed (amendment added there).
- **Workflow and agent definition format:** the settings key `max_resumes` becomes `max_consecutive_interruptions` (amendment added there).
- **Node/TS stack and repo layout:** no change.

## Amendment (from the MVP scope and spec breakdown ticket)

The Node floor is 24 for both packages (see the stack ticket amendment). Wherever this resolution says `engines >=22.19.0` or "Node 22.19", read `>=24` and Node 24. The package tests run on Node 24 and 26. The Node 22.19 verification task is dropped, and the `node:sqlite` spike runs on Node 24. The package may use Node 24 features.
