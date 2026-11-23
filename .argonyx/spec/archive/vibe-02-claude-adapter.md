> **Archived, superseded.** Argonyx moved to Node/TypeScript on the Pi SDK. Pi providers replace the Harness interface and adapter specs. Kept as a historical record only; do not implement. Mined by the map ticket "What survives from the archived vibe-01".

# Design Specification: Claude Harness Adapter

**Status**: Draft for review. Stage 5 ruling recorded 2026-11-07 (section 3).
**Source**: Design discussion, 2026-11-07. Vibe spec (`vibe-<nn>-<name>.md`). Second concrete provider for the `Harness` interface defined in `vibe-01-harness-profiles-and-orchestrator-runtime.md`.
**Depends on**: `vibe-01` (interface, registry, contract suite, delegate server, workflow runtime, Pi adapter).

## 1. Goal

Add a Claude adapter that runs the Claude Code CLI headless as a local subprocess, so that an Argonyx workflow can run on a `claude` profile exactly as it does on a Pi profile. Switching between them changes only the active profile.

This spec exists to validate the interface. Pi needs a URL, a key, and a model backend. Claude only spawns a local application and needs none of those. If shared types or core packages assume a URL or key anywhere, this adapter exposes it. Any interface change this adapter needs is made by amending `vibe-01` first and then updating the existing adapters (D10 in `vibe-01`, `AGENTS.md` "Designing interfaces").

## 2. Decisions

| # | Decision | Rationale |
|---|---|---|
| C1 | The adapter runs `claude -p` with `--input-format stream-json --output-format stream-json --verbose`, one subprocess per session. | Stream JSON gives structured events, usage, and multi-turn input without scraping text. Flags confirmed present in Claude Code 2.1.319 (`claude --help`). Event details are verified by task `claude-verify`, not assumed here. |
| C2 | Messages go to the process on stdin. Neither prompts nor user input appear in argv. The system prompt is delivered by a mechanism the spike confirms (prompt file or flag), never inlined in a way that exposes it in the process list. | Argv is visible to other local users. Matches the secrets rule in `AGENTS.md`. |
| C3 | Tool restriction uses `--tools ""` (disable built-in tools), `--strict-mcp-config` with a generated `--mcp-config` that names only the delegate endpoint, and an allow list containing only the delegate tool. | Enforces D8 structurally (orchestrator can only delegate). The `system init` event is checked to prove the tool list. |
| C4 | The model is passed with `--model` from the agent's resolved model. The adapter never maps tiers or picks models. | Models are set by the agent, not the harness. |
| C5 | `url`, `key` and `backend` are not required. Optional settings: `command` (default `claude`), `base_url` (maps to `ANTHROPIC_BASE_URL` for a gateway), `api_key_ref` (maps to `ANTHROPIC_API_KEY` in the child environment only), `pass_env` (names of environment variables inherited from the parent, for example Bedrock or Vertex selection; values never appear in config), and `bare` (see C6). With none set, the adapter relies on the user's existing Claude login. | The adapter must prove the interface does not require connection settings. |
| C6 | Isolation mode `bare` maps to Claude's `--bare` flag (skips hooks, CLAUDE.md discovery, auto-memory, keychain reads). The spike decides the default. It must be stated in `docs/harnesses/claude.md` with its authentication consequence (`--bare` skips keychain reads, so it may require an API key). | Reproducible runs matter for Stage 4 and 5, but subscription-login users may need it off. |
| C7 | Per-session usage and cost come from the harness result event and are mapped into `harness.Result`. The result records whether cost was reported by the harness, computed, or unknown. | Stage 4 requires per-step model, token, and cost data. |
| C8 | Cancellation terminates the process group with a bounded grace period and leaves no orphan. | Same contract as every adapter. |

## 3. Stage alignment and open decision

Advances: Stage 4 "Audit Trail" (per-step model, token, cost data, from C7) and Stage 5 "Dispatch-Only Coordinator" (orchestrator tool list proven by C3). `docs/maturity-model/stage-3.md` is not advanced directly.

**Ruling (2026-11-07, recorded in `docs/maturity-model/README.md`).** Stage 5 section 5 says "Fully custom harness: no CLI shells for runtime inference". The Claude adapter is a CLI shell around Claude Code, so it does not satisfy that criterion. The product owner ruled that Pi is the certifying runtime and CLI harnesses are supported as a non-certifying mode, because they are useful to many users. This spec therefore builds the Claude adapter as a non-certifying harness and ships it alongside Pi from day one, so Argonyx is not tied to a single harness. Consequences for this spec: the documentation states that Claude configurations do not follow the strict Improving Maturity Model (D11 in `vibe-01`), and nothing certification-relevant may depend on the adapter.

## 4. Scope Coverage

Requirements are quoted from the design discussion.

| # | Requirement | Delivered by |
|---|---|---|
| R1 | "the claude provider is just spawning a local application so a URL is not needed" | `claude-adapter` (`TestNoConnectionSettingsRequired`) |
| R2 | "make sure that the interface is properly abstracted" against "multiple implementations which may be substantially different" | `claude-verify`, `interface-reconcile`, `claude-adapter` (contract suite) |
| R3 | "define a separate spec for each concrete provider" | this spec; `vibe-03` to `vibe-05` remain separate |
| R4 | "implemented by lower tier models" granularity | task sizing in section 8 |
| R5 | Switching between a Pi and a Claude profile changes only the active profile | `claude-e2e` |
| R6 | Orchestrator may only delegate (`vibe-01` D8) under Claude | `claude-adapter`, `claude-e2e` |
| R7 | Per-step model, token, cost data (Stage 4) | `claude-adapter` |
| R8 | No secret in argv, logs, events, or errors | `claude-adapter` |

## 5. Deferred work

none. Codex, Kiro, and Devin adapters are separate specs (`vibe-03` to `vibe-05`, listed in `vibe-01` section 11). They are not part of this spec's scope.

## 6. Solution Approach

```
workflow-runtime ──> harness.New(profile{harness: claude}) ──> claude adapter
                                                                 │ builds argv + env + temp mcp config
                                                                 ▼
                                   claude -p --input-format stream-json --output-format stream-json --verbose
                                          --model <resolved> --tools "" --strict-mcp-config --mcp-config <delegate only>
                                                                 │ stdin: user messages   stdout: JSON events
                                                                 ▼
                                                  event translator ──> harness.Event, harness.Result{usage, cost}
```

Elements:

- **Command builder**: pure function from `SessionSpec` and profile settings to argv, env, and temp files. Unit-tested without any process.
- **MCP config**: a temp file (mode 0600, removed on session end) describing the delegate endpoint with its bearer token header. The spike confirms the exact config shape for an HTTP MCP server and header auth.
- **Process runner**: starts the child in its own process group, wires stdin and stdout, captures stderr for errors (redacted), and implements bounded cancellation.
- **Event translator**: maps Claude stream-JSON messages (system init, assistant text and tool use, tool results, partial messages when enabled, final result) into `harness.Event` and `harness.Result`. Unknown message types are passed as opaque events and logged at debug level, never fatal.

### 6.1 Interface pressure points to check

The spike and reconcile tasks must answer each of these explicitly in `docs/harnesses/claude.md`. Each answer is "interface fits" or a proposed amendment.

1. **Usage and cost.** Claude reports cost and token usage itself. Pi may not. Does `harness.Result` express source (reported, computed, unknown) and optional fields?
2. **Session identity and resume.** Claude has session IDs and resume. Does the interface need an optional session ID, or is it adapter-internal?
3. **Multi-turn `Send`.** Claude's stream-JSON input supports several user messages per process. Is Pi one-shot? Is `Send` semantics (once, or many) defined clearly?
4. **Tool restriction intent.** The interface expresses "no built-in tools, only this endpoint". Does Claude's mapping (C3) fit the same intent Pi's adapter implements?
5. **Prompt delivery.** System prompt as file versus flag. Does `AgentSpec` need a delivery hint, or is it adapter-internal?
6. **Streaming granularity.** Partial message chunks are optional in Claude. Does the event model make partials optional?
7. **Process model.** Event channel closure and `Wait` ordering for a subprocess with buffered output.
8. **Optional settings.** Confirm `base_url`, `api_key_ref`, `backend` are optional throughout shared code (R1).

## 7. Relevant Files

Create:

- `docs/harnesses/claude.md` (verified behavior, defaults, interface findings)
- `internal/harness/claude/` (builder, runner, translator, adapter, tests)
- `internal/harness/claude/testdata/fake-claude` or a Go test helper binary emitting scripted stream-JSON
- `.argonyx/config.yaml.example` additions (a `claude-native` profile)

Modify:

- `internal/harness/` registry: register `claude`, replacing the not-implemented placeholder
- `internal/harness/harnesstest/` only if a contract gap is found (through `interface-reconcile`)
- `internal/config/` only if a gap is found (through `interface-reconcile`)
- `.argonyx/spec/vibe-01-harness-profiles-and-orchestrator-runtime.md` if an amendment is required
- `docs/configuration.md`, `README.md`

## 8. Team Orchestration

```
claude-verify ──> interface-reconcile ──> claude-adapter ──> claude-e2e ──> update-docs ──> validate-all
```

The chain is sequential on purpose. Each task is small enough for a lower-tier model:

- `claude-verify` produces facts, no code.
- `interface-reconcile` is the only task allowed to change shared interfaces, and only through the amendment process.
- `claude-adapter` and `claude-e2e` touch only `internal/harness/claude/` and tests, plus registry registration.
- All work lands in one PR.

## 9. Step-by-Step Task Breakdown

1. **claude-verify**: Run the installed Claude CLI and document actual behavior for every item in section 6.1 and C1 to C8. Record the CLI version. No adapter code.
2. **interface-reconcile**: Apply any amendments from the findings to `vibe-01` and the shared harness packages, update the Pi adapter and fakes if affected, and re-run contract suites for the fake variants and Pi. If no amendment is needed, record that in `docs/harnesses/claude.md`.
3. **claude-adapter**: Implement the adapter and its unit tests against a fake Claude executable, run the shared contract suite against it, and register it.
4. **claude-e2e**: A gated real-Claude test and a fake-based workflow test proving profile switching and the orchestrator tool restriction.
5. **update-docs**: Finalize docs.
6. **validate-all**: Read-only verification.

## 10. Machine-Readable Execution Plan

Agent names assume the `builder`, `validator`, and `documenter` agents. The block keeps the `kiro-plan` identifier for Kairon compatibility while Argonyx bootstraps itself.

```kiro-plan
version: "1.0"
tasks:
  - id: "claude-verify"
    agent: "builder"
    description: "Run the installed Claude Code CLI and document its actual headless behavior in docs/harnesses/claude.md. Cover: stream-json input and output event shapes (init, assistant text, tool use, tool result, partial messages, final result with usage and cost), the exact MCP config for an HTTP server with a bearer header and whether --strict-mcp-config with --tools \"\" yields a tool list containing only the delegate tool (read from the init event), how the system prompt can be delivered without exposing it in argv, how model selection and ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY and pass-through environment variables behave, what --bare changes and its authentication consequence (and recommend a default), multi-turn input behavior, cancellation behavior (signals, process group, orphan check), and the exit codes and stderr shape for auth failure, invalid model, and MCP failure. End with an 'Interface findings' section answering each pressure point in section 6.1 of the spec as 'interface fits' or a concrete proposed amendment. Do not write adapter code. If a required capability is missing, record it and stop with a BLOCKED note naming what a person must decide."
    dependencies: []
    acceptance_criteria:
      - "docs/harnesses/claude.md records the Claude Code version tested and the exact command lines used"
      - "The document shows the observed init event proving the tool list with --tools \"\" and --strict-mcp-config, and states whether it contains only the delegate tool"
      - "The document states for each of C1 to C8 whether it works as written, with the evidence observed, or what must change"
      - "The Interface findings section answers all eight pressure points with 'interface fits' or a concrete amendment proposal"
      - "No API key, token, or session credential value appears in the document"
    validation_commands:
      - "test -s docs/harnesses/claude.md"
      - "grep -n 'Interface findings' docs/harnesses/claude.md"
      - "! grep -nE 'sk-[A-Za-z0-9_-]{10,}' docs/harnesses/claude.md"

  - id: "interface-reconcile"
    agent: "builder"
    description: "Apply the interface findings from docs/harnesses/claude.md. For each proposed amendment, first amend .argonyx/spec/vibe-01-harness-profiles-and-orchestrator-runtime.md, then change internal/harness (and internal/config only if required), update internal/harness/fake, the Pi adapter, and internal/harness/harnesstest, and re-run the contract suites. If every pressure point is 'interface fits', change no code and add a dated note to docs/harnesses/claude.md saying so. Change nothing beyond what the findings require."
    dependencies: ["claude-verify"]
    acceptance_criteria:
      - "Every amendment proposed in the findings is either applied (vibe-01 amended first, shared code and the Pi adapter updated) or explicitly rejected with a reason recorded in docs/harnesses/claude.md"
      - "The contract suite passes for both fake variants and for the Pi adapter after the change"
      - "If no amendment is needed, docs/harnesses/claude.md contains a note recording that"
      - "No file outside internal/harness, internal/config, docs/harnesses, and the vibe-01 spec is modified"
    validation_commands:
      - "go build ./..."
      - "go vet ./..."
      - "go test ./internal/harness/... ./internal/config/... -count=1"
      - "test -z \"$(gofmt -l cmd internal)\""

  - id: "claude-adapter"
    agent: "builder"
    description: "Implement internal/harness/claude from docs/harnesses/claude.md. Provide a pure command builder (argv, environment, temp files) from SessionSpec and profile settings, a process runner with its own process group, stdin message delivery, redacted stderr capture and bounded cancellation, and an event translator from Claude stream-JSON into harness.Event and harness.Result including usage and cost with source. Generate a 0600 temp MCP config naming only the delegate endpoint and remove it when the session ends. Support optional profile settings command, base_url, api_key_ref, pass_env and bare, none of them required. Register the 'claude' kind, replacing the not-implemented placeholder. Provide a fake Claude executable emitting scripted stream-JSON for tests."
    dependencies: ["interface-reconcile"]
    acceptance_criteria:
      - "harness.New for a profile with only harness 'claude' (no base_url, backend or api_key_ref) returns the Claude adapter (TestNoConnectionSettingsRequired)"
      - "The command builder produces argv with --tools \"\", --strict-mcp-config, a generated --mcp-config naming only the delegate endpoint, and the resolved model, verified by unit test without starting a process"
      - "The system prompt, user messages and secrets do not appear in argv; the API key reaches the child only through its environment and is absent when api_key_ref is unset"
      - "The temp MCP config file has mode 0600 and is removed after the session ends, including after cancellation and failure"
      - "Scripted stream-JSON from the fake executable is translated into events and a final result carrying model, input and output tokens, and cost with its source"
      - "Unknown message types are passed through as opaque events and do not fail the session"
      - "Cancelling a session terminates the process group within a bounded time and leaves no orphan process"
      - "The shared harnesstest contract suite passes against this adapter with no special cases in shared code"
      - "A missing claude binary returns an error naming the configured command; auth, invalid model and MCP failure scripted cases map to distinct typed errors"
      - "A plain 'go test ./...' starts no real Claude process"
    validation_commands:
      - "go build ./..."
      - "go vet ./internal/harness/..."
      - "go test ./internal/harness/... -count=1"
      - "test -z \"$(gofmt -l cmd internal)\""

  - id: "claude-e2e"
    agent: "builder"
    description: "Add end-to-end tests. First, with the fake Claude executable and the fake Pi variant, run the same workflow under a claude profile and a pi profile through internal/workflow and show that only the active profile differs. Second, add a real-Claude test gated on ARGONYX_CLAUDE_INTEGRATION=1 and the claude binary being present: an orchestrator session receives the delegate endpoint, its init event lists only the delegate tool, and a delegate call reaches a stub delegate function and returns its output. Add a claude-native profile to .argonyx/config.yaml.example."
    dependencies: ["claude-adapter"]
    acceptance_criteria:
      - "The same workflow definition runs under a claude profile and a pi profile using only an active_profile change, and the recorded models equal each profile's resolved tier models"
      - "The orchestrator session under the Claude adapter exposes only the delegate tool (checked from the init event in the gated test and from the generated argv in the fake-based test)"
      - "The gated real-Claude test is skipped with a message naming ARGONYX_CLAUDE_INTEGRATION when the variable or binary is absent, and its result, or the fact it could not run, is recorded in the task sentinel"
      - "The example config contains a claude-native profile with no base_url, backend or api_key_ref and still validates with 'argonyx profiles validate'"
    validation_commands:
      - "go build ./..."
      - "go test ./internal/workflow/... ./internal/harness/... -count=1"
      - "go run ./cmd/argonyx profiles validate --config .argonyx/config.yaml.example"
      - "test -z \"$(gofmt -l cmd internal)\""

  - id: "update-docs"
    agent: "documenter"
    description: "Finalize docs/harnesses/claude.md (verified flags, defaults including bare, optional settings, authentication options, event mapping, usage and cost source, known limits). Update docs/configuration.md with the claude profile fields and a worked example of switching between a Pi profile and a Claude profile. Update README.md harness list. State that Claude runs are non-certifying under the Stage 5 ruling."
    dependencies: ["claude-e2e"]
    acceptance_criteria:
      - "docs/harnesses/claude.md documents every profile setting the adapter accepts and marks all as optional"
      - "docs/configuration.md shows a Pi to Claude profile switch using only secret references and an active_profile change"
      - "docs/harnesses/claude.md and docs/configuration.md state that Claude configurations do not follow the strict Improving Maturity Model under the Stage 5 ruling, and link docs/maturity-model/README.md"
      - "No secret value appears in any document"
    validation_commands:
      - "grep -n 'claude' docs/configuration.md"
      - "grep -n 'bare' docs/harnesses/claude.md"
      - "! grep -rnE 'sk-[A-Za-z0-9_-]{10,}' docs"

  - id: "validate-all"
    agent: "validator"
    description: "Read-only verification of every requirement R1 to R8, that the adapter honors the Stage 5 ruling (documented as not following the strict model), and that build, vet, tests, and formatting pass."
    dependencies: ["update-docs"]
    acceptance_criteria:
      - "R1: a Claude profile with only a harness kind validates and starts; no shared package assumes a URL, backend, or key"
      - "R2: the contract suite passes for both fake variants, Pi, and Claude; every pressure point has a recorded answer; any amendment was made to vibe-01 first"
      - "R5: profile switching between pi and claude requires only an active_profile change, demonstrated by a test"
      - "R6: the orchestrator session exposes only the delegate tool under Claude"
      - "R7: results carry model, token usage, and cost with source"
      - "R8: no secret appears in argv, logs, events, errors, temp config contents beyond the bearer header, or docs; the temp MCP config is 0600 and removed"
      - "The documentation states that Claude configurations do not follow the strict model, and nothing in shared code or the certification path depends on the adapter (the same workflow runs on Pi alone)"
      - "go build, go vet, go test, and gofmt checks pass; the result of the gated real-Claude test, or the fact it could not run, is stated"
    validation_commands:
      - "go build ./... && go vet ./..."
      - "go test ./... -count=1"
      - "test -z \"$(gofmt -l cmd internal)\""
```

## 11. Risks and Notes

- **Certification boundary.** Claude runs are non-certifying (section 3). The risk is a user assuming otherwise, so the documentation must say so plainly, and no certification-relevant behavior may be implemented only for Claude.
- **CLI behavior drifts.** Flags and event shapes were checked against Claude Code 2.1.319 only for flag presence. The spike pins the tested version, and the adapter should treat unknown event types as non-fatal.
- **Authentication variety.** Login-based, API key, gateway, Bedrock, and Vertex setups behave differently. `bare` may change which are usable. The spike documents the matrix. The adapter never stores secrets and passes only an API key reference value to the child environment.
- **Tool restriction depends on Claude honoring `--tools ""` and `--strict-mcp-config`.** The `init` event check in the gated test is the proof. If Claude exposes extra tools in some modes, that is a finding for the spike, not something to paper over.
- **Permission prompts.** A restricted orchestrator should not hit them, but subagent sessions in later specs may. Permission handling for subagents is out of scope here and belongs with the subagent tool-policy design.
- **Models.** The adapter passes whatever model string the agent resolves. It contains no model list and imposes no restriction. Operators set policy through configuration.
- **Org note.** This spec contains no credentials. Real-Claude tests use the operator's own login or key at run time.
