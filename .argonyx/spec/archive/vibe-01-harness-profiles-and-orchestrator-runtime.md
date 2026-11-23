> **Archived, superseded.** Argonyx moved to Node/TypeScript on the Pi SDK. Pi providers replace the Harness interface and adapter specs. Kept as a historical record only; do not implement. Mined by the map ticket "What survives from the archived vibe-01".

# Design Specification: Harness Profiles and Orchestrator Runtime

**Status**: Draft for review
**Source**: Design discussion, 2026-11-07. This is a vibe spec (`vibe-<nn>-<name>.md`, increasing index, no tracking issue). Specs produced by the issue-driven workflow will use `issue-<n>-<name>.md` and `Closes #<n>`.
**Format**: Modeled on Kairon specs (`.kairon/specs/issue-*.md`) and the Kairon architect agent. This document is both the design and the task breakdown. A builder agent can execute the plan block in section 9 task by task.

## 1. Goal

Argonyx must be able to run an agent workflow. Each workflow has exactly one orchestrator agent whose only job is to route work to specialized subagents. The application starts that orchestrator through a headless agent harness. The target harnesses are Devin, Kiro, Claude, Codex, and Pi. Pi is the harness used for direct LLM access (for example through OpenRouter) with a light framework for tool calls and session state.

The core use case is switching the whole application between configured profiles with one setting, for example moving from a paid OpenRouter profile to a free one when paid spend runs out. Models are chosen by each agent according to the task it performs, not by the harness.

## 2. Decisions (settled in discussion)

| # | Decision | Rationale |
|---|---|---|
| D1 | One active profile per application run. All agents in a run use the active profile's harness. | Mixing harnesses is not an MVP need. Provider switching is. |
| D2 | A profile is a named configuration bundle: a harness kind, connection settings, a credential reference, and a tier-to-model map. The top-level name is only a name. | Lets users keep several Pi profiles (paid, free, direct vendor) and switch between them. |
| D3 | The `harness` field selects adapter code. For Pi, `backend` and `base_url` select the provider it talks to. Adapter count equals harness count, not harness times provider. | Avoids an adapter matrix. A new Pi backend is a config entry. |
| D4 | Models are set per agent through a tier (for example `reasoning`, `build`). The active profile maps each tier to a concrete model ID. An agent may set an explicit `model` that overrides its tier. | Task need drives model choice. Tiers keep agent definitions portable across profiles. |
| D5 | The application imposes no provider or model restrictions. Corporate policy is the operator's responsibility through configuration. An optional `policy.allowed_models` list exists, empty by default. | Operators who need enforcement can have it without the app imposing it. |
| D6 | Credentials are stored as references (`env:NAME`), never as values in config files. | Configs stay committable and shareable. |
| D7 | Profile resolution happens once at workflow start. A running workflow keeps its profile. | Avoids a half-switched workflow. |
| D8 | The orchestrator is an ordinary agent whose only available tool is the delegate tool. | Enforces "sole job is routing" structurally, not only by prompt. |
| D11 | Runtime modes follow the Stage 5 ruling in `docs/maturity-model/README.md`. Pi is the certifying mode. Claude, Codex, Kiro, and Devin are non-certifying. The application does not label runs. Documentation (`docs/configuration.md`) states which configurations follow the strict Improving Maturity Model and which do not. Every Stage 3 to 5 capability must be achievable on Pi alone. | Supports both modes from day one while keeping certification status a documentation matter. |
| D9 | Subagent delegation is exposed over MCP by a Go-hosted server so every harness reaches it the same way. Pi's MCP support is new (released the week before this spec), so it is verified by a spike before the adapter depends on it. | One delegation mechanism for all harnesses. |
| D10 | The `Harness` interface is planned against at least two concrete providers that differ substantially: Pi (needs a URL and key, talks to an LLM backend) and Claude (spawns a local application, no URL). Each concrete provider has its own spec. This spec delivers the interface, a shared contract suite, and the Pi adapter. The interface stays provisional until the Claude adapter spec passes the contract suite. | A single implementation overfits the interface. Separate specs keep each task small enough for lower-tier models. |

## 3. Scope Coverage

Requirements are quoted from the design discussion. Every row names at least one plan task in section 9.

| # | Requirement | Delivered by |
|---|---|---|
| R1 | "Each workflow should have a single orchestrator Agent whose sole job is to route work to specialized subagents." | `workflow-runtime`, `delegate-mcp-server` |
| R2 | "Being able to switch the application to a particular provider is the core use case." | `config-loader`, `cli-wiring` |
| R3 | "models should be set by the agent, not by the harness" | `config-loader`, `workflow-runtime` |
| R4 | "The application should not limit anything. It will be up to the user to configure the application based on their corporate policy." | `config-loader` (`TestNoImplicitRestrictions`) |
| R5 | "I might have a couple of pi configurations and then shift between them" and "change one setting and shift to the free openrouter models" | `config-loader`, `cli-wiring` |
| R6 | "spin up an orchestrator using a variety of headless harnesses" | `harness-interface`, `pi-adapter` |
| R7 | "Pi will be used for direct access to LLMs with a light framework to handle tool calls, memory and a few other capabilities" | `pi-spike`, `pi-adapter` |
| R8 | Credentials stored as references only (D6) | `secret-refs` |
| R9 | The orchestrator cannot do work itself, only delegate (D8) | `workflow-runtime`, `delegate-mcp-server` |
| R10 | The harness interface is validated against two substantially different concrete providers (D10), with a shared contract suite and a defined spec for each adapter | `harness-interface` (`harnesstest` suite), section 11 follow-on specs |

## 4. Deferred work

none for the items above. The following are explicit non-goals chosen by the product owner and are not deferred scope of this spec:

- Mixing harnesses within one workflow, and per-agent or per-workflow profile switching (possible later, not MVP).
- Automatic fallback from one profile to another when credits run out.
- Switching profiles mid-run.
- Persistent memory beyond what a harness session provides.

## 5. Solution Approach

Three layers with one owner each:

```
config (data)            runtime (Go)                       harness adapters (code)
profiles, tiers,   -->   resolve profile once, build   -->  one adapter per harness kind,
agents, workflows        AgentSpecs with concrete models     launched as a headless subprocess
                         start orchestrator session
                         serve delegate tool (MCP)  <------  harness calls delegate over MCP
                         start subagent sessions on demand
```

The orchestrator session is given one tool, `delegate(agent, task)`, served by an MCP server hosted inside the Argonyx process. When the orchestrator calls it, the runtime starts a session for the named agent through the same harness and profile, using that agent's resolved model, waits for its result, and returns the result as the tool output. Cancellation of the orchestrator cancels its subagents.

### 5.1 Configuration

File: `.argonyx/config.yaml`. Illustrative shape (the types in task `config-loader` are authoritative):

```yaml
active_profile: pi-openrouter-paid      # overridable by --profile or ARGONYX_PROFILE

profiles:
  pi-openrouter-paid:
    harness: pi
    backend: openrouter
    base_url: https://openrouter.ai/api/v1
    api_key_ref: env:OPENROUTER_PAID_KEY
    tiers: { reasoning: <model id>, build: <model id> }
  pi-openrouter-free:
    harness: pi
    backend: openrouter
    base_url: https://openrouter.ai/api/v1
    api_key_ref: env:OPENROUTER_FREE_KEY
    tiers: { reasoning: <model id>, build: <model id> }

policy:                                  # optional, empty by default
  allowed_models: []

workflows:
  feature-delivery:
    orchestrator:
      tier: reasoning
      prompt_file: prompts/orchestrator.md
    agents:
      planner: { tier: reasoning, prompt_file: prompts/planner.md }
      builder: { tier: build,     prompt_file: prompts/builder.md }
```

Rules:

- Model resolution order for an agent: explicit `model` on the agent, else `profile.tiers[agent.tier]`. A missing result is a load-time error.
- Load-time validation fails fast: unknown `active_profile`, unknown harness kind, a tier used by any agent in any configured workflow that the active profile does not map, a missing prompt file, duplicate agent names, an agent named like the orchestrator.
- `policy.allowed_models`, when non-empty, rejects any resolved model not on the list at load time. When empty, nothing is restricted.
- Profile selection precedence: `--profile` flag, then `ARGONYX_PROFILE`, then `active_profile`.
- Secrets: `api_key_ref` supports `env:NAME`. Resolution happens when a session starts and the value is passed to the harness through its process environment, never logged, never written to disk by Argonyx.

### 5.2 Harness interface

```go
// internal/harness
type Kind string // "pi", "claude", "codex", "kiro", "devin"

type SessionSpec struct {
    Agent    AgentSpec          // name, prompt, tier, resolved model
    Profile  Profile            // connection settings and secret refs for this run
    Tools    ToolEndpoint       // MCP endpoint and bearer token, or empty for no tools
    WorkDir  string
}

type Harness interface {
    Kind() Kind
    Start(ctx context.Context, spec SessionSpec) (Session, error)
}

type Session interface {
    Send(ctx context.Context, message string) error
    Events() <-chan Event     // text deltas, tool calls, errors, completion
    Cancel() error
    Wait() (Result, error)    // final output, usage if available, exit status
}

type Factory func(Profile) (Harness, error)
func Register(kind Kind, f Factory)
func New(profile Profile) (Harness, error) // unknown or unimplemented kind returns a typed error
```

Connection settings are optional in shared types. `Profile` carries a harness kind and an adapter-specific settings block (`command`, `base_url`, `backend`, `api_key_ref`, and others), and each adapter's `Factory` validates what it requires: Pi requires `base_url` and a key reference, Claude requires neither and uses only `command`. Nothing in `internal/config` or `internal/workflow` may assume a URL or key exists.

A shared contract suite in `internal/harness/harnesstest` runs the same behavioral tests against every implementation: start, send, stream events, cancel, final result, usage reporting, and error mapping. This spec's fake harness has two variants that mimic the two shapes (URL-and-key backed, and process-only), so the interface is exercised against both shapes before any real adapter exists. A test double does not count as a concrete provider (D10).

A `fake` harness ships in `internal/harness/fake` for tests. It is scripted, deterministic, records the model and tool endpoint it was given, and can call the delegate tool.

### 5.3 Delegate MCP server

Package `internal/delegate`. Hosts an MCP server (official Go SDK, `github.com/modelcontextprotocol/go-sdk`, version pinned by the builder after checking the current release) on a loopback address with a per-run random bearer token. It exposes one tool:

- `delegate(agent string, task string) -> string`: starts a subagent session for `agent`, sends `task`, returns the final output. Errors if `agent` is unknown, if the caller names the orchestrator, or if the run is cancelled.

Per-call timeout is configurable (`runtime.delegate_timeout`, default 30 minutes). Cancellation propagates in both directions. The server shuts down when the run ends.

### 5.4 Workflow runtime

Package `internal/workflow`. `Run(ctx, cfg, workflowName, input)`:

1. Resolve the profile once and snapshot it (D7). Resolve every agent's model.
2. Create the harness from the profile through the registry.
3. Start the delegate server with a delegate function that creates subagent sessions from the same snapshot.
4. Start the orchestrator session with `Tools` set to the delegate endpoint and no other tools. Where the harness supports disabling built-in tools, the adapter disables them (D8).
5. Send the input, stream events to the caller, return the orchestrator's final result.

### 5.5 Pi adapter

Package `internal/harness/pi`. Launches Pi headless as a subprocess (RPC or JSON mode, whichever the spike confirms), passes provider and model settings from the profile and agent, passes the delegate MCP endpoint, translates Pi's event stream into `harness.Event`, and maps cancellation to process termination. Pi runs on Node, so deployment requires it on `PATH` (configurable `command` field on the profile). Exact flags and config format come from the spike notes, not from assumptions in this spec.

## 6. Relevant Files

Create:

- `.argonyx/config.yaml.example`
- `internal/config/` (types, loader, validation, resolution) with tests
- `internal/secrets/` (reference parsing and resolution) with tests
- `internal/harness/harness.go`, `registry.go`, `event.go`
- `internal/harness/fake/` scripted harness for tests
- `internal/delegate/` MCP server and delegate tool with tests
- `internal/workflow/` runtime with tests
- `internal/harness/pi/` adapter with tests (daemon-free unit tests plus a Pi-gated integration test)
- `docs/harnesses/pi.md` spike findings
- `docs/configuration.md`

Modify:

- `cmd/argonyx/main.go` (currently a placeholder that prints the name): add `run`, `profiles list`, `profiles validate`
- `go.mod` (add YAML and MCP SDK dependencies)
- `README.md` (status line and usage)

## 7. Team Orchestration

```
config-loader ─────────────┐
secret-refs ───────────────┤
harness-interface ─┬───────┼─> workflow-runtime ─┐
                   └─> delegate-mcp-server ──────┤
pi-spike ──> pi-adapter (needs harness-interface)┴─> cli-wiring ─> update-docs ─> validate-all
```

- `config-loader`, `secret-refs`, `harness-interface`, and `pi-spike` have no dependencies and touch disjoint packages, so they run in parallel.
- `delegate-mcp-server` needs the harness interface. `workflow-runtime` needs config, the interface, and the delegate server.
- `pi-adapter` needs the interface and the spike findings.
- `cli-wiring` edits `cmd/argonyx/main.go` and runs after the runtime and the Pi adapter exist.
- All work lands in one PR.

## 8. Step-by-Step Task Breakdown

1. **config-loader**: Config types, YAML loading, profile selection precedence, tier and model resolution, load-time validation, optional policy allowlist. No built-in provider or model lists.
2. **secret-refs**: Parse and resolve `env:` references. Reject inline literal secrets in `api_key_ref` with a clear error. Never log values.
3. **harness-interface**: `Harness`, `Session`, `Event`, registry, typed errors for unknown and unimplemented kinds, and the scripted fake harness.
4. **delegate-mcp-server**: Loopback MCP server with bearer auth and the `delegate` tool, timeout and cancellation propagation.
5. **workflow-runtime**: Profile snapshot, orchestrator and subagent session management, tool restriction for the orchestrator, event streaming.
6. **pi-spike**: Install Pi, verify its headless mode, MCP transport support (stdio, streamable HTTP), tool-schema handling through the chosen backend, long-running tool call behavior, how to disable built-in tools, and how to pass provider, base URL, key, and model. Record findings and exact invocation in `docs/harnesses/pi.md`. If a required capability is missing, record it and stop with a BLOCKED note for a human decision.
7. **pi-adapter**: Implement the adapter from the spike findings.
8. **cli-wiring**: `argonyx run --workflow <name> [--profile <name>] [--config <path>] <input>`, `argonyx profiles list`, `argonyx profiles validate`.
9. **update-docs**: Configuration reference and README.
10. **validate-all**: Read-only verification of every requirement.

## 9. Machine-Readable Execution Plan

Agent names assume the `builder`, `validator`, and `documenter` agents used by Kairon. The plan block keeps the `kiro-plan` identifier so Kairon can parse and orchestrate it while Argonyx bootstraps itself.

```kiro-plan
version: "1.0"
tasks:
  - id: "config-loader"
    agent: "builder"
    description: "Implement internal/config: types for profiles (harness, backend, base_url, command, api_key_ref, tiers), policy, runtime, and workflows (orchestrator and agents with tier, optional model, prompt_file). Load .argonyx/config.yaml, apply profile selection precedence (--profile, ARGONYX_PROFILE, active_profile), resolve each agent's model (explicit model, else profile tier), and validate at load time. Provide .argonyx/config.yaml.example. The package contains no built-in provider or model lists and imposes no restriction unless policy.allowed_models is non-empty."
    dependencies: []
    acceptance_criteria:
      - "Selection precedence is flag, then env var, then active_profile, verified by test"
      - "An agent with tier 'build' resolves to the active profile's build model; changing only the active profile changes the resolved model with no change to the agent definition"
      - "An explicit agent model overrides its tier"
      - "Load fails with a message naming the profile and tier when any agent in any configured workflow uses a tier the active profile does not map"
      - "Load fails for an unknown active_profile, an unknown harness kind, a missing prompt file, duplicate agent names, and an agent named 'orchestrator'"
      - "With an empty policy.allowed_models any model string is accepted (TestNoImplicitRestrictions); with a non-empty list a resolved model not on it is rejected at load"
      - "The example config loads and validates"
      - "A profile with only a harness kind and a command (no base_url, backend or api_key_ref) loads and validates; per-kind required settings are checked by the adapter factory, not by config loading"
    validation_commands:
      - "go build ./internal/config/..."
      - "go vet ./internal/config/..."
      - "go test ./internal/config/... -count=1"
      - "test -z \"$(gofmt -l internal/config)\""

  - id: "secret-refs"
    agent: "builder"
    description: "Implement internal/secrets: parse reference strings and resolve 'env:NAME' to a value at session start. A value that is not a recognized reference is rejected so literal secrets cannot be placed in config. Resolved values are never included in errors, logs, or String output."
    dependencies: []
    acceptance_criteria:
      - "env:NAME resolves from the process environment; a missing variable returns an error naming the variable but not any value"
      - "A literal such as 'sk-abc123' in a reference field is rejected with an error that does not echo the literal"
      - "Unknown schemes return a clear 'unsupported reference scheme' error"
      - "A type holding a resolved secret redacts itself in fmt output"
    validation_commands:
      - "go build ./internal/secrets/..."
      - "go vet ./internal/secrets/..."
      - "go test ./internal/secrets/... -count=1"
      - "test -z \"$(gofmt -l internal/secrets)\""

  - id: "harness-interface"
    agent: "builder"
    description: "Implement internal/harness: Kind, SessionSpec, Harness, Session, Event, Result, Factory, Register and New, with typed errors for unknown and not-implemented kinds. Register placeholder entries for claude, codex, kiro, and devin that return a not-implemented error. Implement internal/harness/fake, a scripted deterministic harness that records the model, profile name, and tool endpoint it received, supports scripted delegate calls, and honors cancellation."
    dependencies: []
    acceptance_criteria:
      - "harness.New returns a typed error for an unknown kind and a distinct typed error for claude, codex, kiro, and devin stating the adapter is not implemented"
      - "The fake harness records the model and tool endpoint passed in SessionSpec and exposes them to tests"
      - "Cancelling a fake session ends Wait with a cancellation error and closes Events"
      - "No import cycle between internal/config and internal/harness"
      - "internal/harness/harnesstest provides a contract suite (start, send, stream events, cancel, final result, usage, error mapping) that any Harness implementation can run"
      - "The fake harness has a URL-and-key-backed variant and a process-only variant, and both pass the contract suite"
      - "Shared types treat base_url, api_key_ref, backend and command as optional; the process-only fake starts with none of base_url, api_key_ref or backend set, and a Factory validates only the settings its adapter requires"
    validation_commands:
      - "go build ./internal/harness/..."
      - "go vet ./internal/harness/..."
      - "go test ./internal/harness/... -count=1"
      - "test -z \"$(gofmt -l internal/harness)\""

  - id: "delegate-mcp-server"
    agent: "builder"
    description: "Implement internal/delegate: a loopback MCP server using the official Go MCP SDK (pin a current released version) with a per-run random bearer token and a single tool delegate(agent, task) that calls an injected function to run a subagent and returns its final output. Support a per-call timeout and context cancellation, and shut down cleanly."
    dependencies: ["harness-interface"]
    acceptance_criteria:
      - "The server listens only on a loopback address and rejects requests without the correct bearer token"
      - "An MCP client can list exactly one tool named delegate and call it; the injected function receives the agent and task"
      - "An unknown agent name, or the orchestrator's own name, returns a tool error and does not invoke the injected function"
      - "A call exceeding the configured timeout returns a timeout tool error and cancels the injected function's context"
      - "Closing the server cancels in-flight calls and releases the port"
    validation_commands:
      - "go build ./internal/delegate/..."
      - "go vet ./internal/delegate/..."
      - "go test ./internal/delegate/... -count=1"
      - "test -z \"$(gofmt -l internal/delegate)\""

  - id: "workflow-runtime"
    agent: "builder"
    description: "Implement internal/workflow Run: snapshot the resolved profile once, resolve every agent's model, create the harness through the registry, start the delegate server whose delegate function creates subagent sessions from the same snapshot, start the orchestrator session with only the delegate endpoint as its tool, send the input, stream events to the caller, and return the orchestrator's final result. Cancellation of the run cancels all subagent sessions and the server."
    dependencies: ["config-loader", "secret-refs", "harness-interface", "delegate-mcp-server"]
    acceptance_criteria:
      - "Using the fake harness, a scripted orchestrator calls delegate for two different agents and the runtime starts subagent sessions whose recorded models equal the resolved tier models of those agents"
      - "The orchestrator session's SessionSpec carries the delegate endpoint and no other tools"
      - "Running the same workflow under two different profiles changes the recorded models and nothing else, with the workflow and agent definitions unchanged"
      - "A subagent for an unknown agent name fails the delegate call without starting a session"
      - "The profile is read once: modifying the config file or environment during a run does not change models of sessions started later in that run"
      - "Cancelling the run cancels the orchestrator and any running subagent and returns promptly"
      - "The resolved secret is passed to the harness only through the session spec and never appears in emitted events or errors"
    validation_commands:
      - "go build ./internal/workflow/..."
      - "go vet ./internal/workflow/..."
      - "go test ./internal/workflow/... -count=1"
      - "test -z \"$(gofmt -l internal/workflow)\""

  - id: "pi-spike"
    agent: "builder"
    description: "Install Pi and verify, by running it, the capabilities the adapter depends on: headless operation mode and event format, MCP support including supported transports (stdio, streamable HTTP) and how an MCP server and bearer token are configured, JSON schema handling of tool definitions through OpenRouter for the models in a test profile, behavior of tool calls lasting several minutes and of cancellation, how built-in tools are disabled, and how provider, base URL, API key, and model are passed. Record exact findings, versions, and the working invocation in docs/harnesses/pi.md. Do not write adapter code in this task. If a required capability is missing or unreliable, record it and stop with a BLOCKED note naming what a person must decide."
    dependencies: []
    acceptance_criteria:
      - "docs/harnesses/pi.md records the Pi version tested, install method, and the exact command line or config used"
      - "The document states for each of headless mode, MCP transports, built-in tool disabling, provider and model selection, and cancellation whether it works, with the evidence observed"
      - "The document records the result of a delegate-shaped tool call that runs for at least two minutes"
      - "No API key or token value appears in the document"
    validation_commands:
      - "test -s docs/harnesses/pi.md"
      - "! grep -nE 'sk-[A-Za-z0-9]{10,}' docs/harnesses/pi.md"

  - id: "pi-adapter"
    agent: "builder"
    description: "Implement internal/harness/pi from docs/harnesses/pi.md: register the 'pi' kind, launch Pi headless as a subprocess using the profile's command (default 'pi'), pass backend, base_url, resolved API key (through the process environment only), and the agent's resolved model, pass the delegate MCP endpoint and token, disable built-in tools for sessions that request no tools, translate Pi output into harness.Event, and map cancellation to process termination with a bounded kill. Provide unit tests using a fake Pi executable, and an integration test gated on ARGONYX_PI_INTEGRATION=1 and the pi binary being present."
    dependencies: ["harness-interface", "pi-spike"]
    acceptance_criteria:
      - "harness.New for a profile with harness 'pi' returns the Pi adapter"
      - "With a fake pi executable, the adapter passes the resolved model and base URL as the spike documents, passes the API key only through the environment (it does not appear in argv), and translates scripted output into events"
      - "Cancelling a session terminates the subprocess within a bounded time and leaves no orphan process"
      - "A missing pi binary returns an error naming the configured command"
      - "The gated integration test is skipped with a message naming ARGONYX_PI_INTEGRATION when the variable or binary is absent, and a plain 'go test ./...' starts no real Pi process"
    validation_commands:
      - "go build ./internal/harness/..."
      - "go vet ./internal/harness/..."
      - "go test ./internal/harness/... -count=1"
      - "test -z \"$(gofmt -l internal/harness)\""

  - id: "cli-wiring"
    agent: "builder"
    description: "Wire cmd/argonyx/main.go: 'argonyx run --workflow <name> [--profile <name>] [--config <path>] <input>' runs the workflow runtime and prints events; 'argonyx profiles list' shows profiles, their harness, and which is active; 'argonyx profiles validate' loads the config and reports every validation error. Exit non-zero on failure."
    dependencies: ["workflow-runtime", "pi-adapter"]
    acceptance_criteria:
      - "'argonyx profiles list' marks the active profile, honoring --profile and ARGONYX_PROFILE"
      - "'argonyx profiles validate' exits non-zero and prints the cause for an invalid config, and exits zero for the example config"
      - "'argonyx run' with a config whose profile uses an unimplemented harness exits non-zero with the not-implemented error"
      - "Changing only --profile changes which profile is used for a run, with no other change to the command"
      - "No secret value appears in any command output"
    validation_commands:
      - "go build ./..."
      - "go vet ./..."
      - "go test ./... -count=1"
      - "go run ./cmd/argonyx profiles validate --config .argonyx/config.yaml.example"
      - "test -z \"$(gofmt -l cmd internal)\""

  - id: "update-docs"
    agent: "documenter"
    description: "Write docs/configuration.md covering config file location, profiles, tiers and model resolution, secret references, policy.allowed_models, profile selection precedence, and a worked example of switching between a paid and a free OpenRouter profile. Update README.md status and usage. State plainly that the application imposes no provider or model restrictions and that policy is the operator's responsibility."
    dependencies: ["cli-wiring"]
    acceptance_criteria:
      - "docs/configuration.md documents every config field defined by internal/config"
      - "The paid to free profile switch example is present and uses only secret references"
      - "docs/configuration.md states which harness configurations follow the strict Improving Maturity Model (Pi) and which do not (Claude, Codex, Kiro, Devin)"
      - "README.md no longer says there is no code and describes the run and profiles commands"
      - "The documented non-goals match section 4 of this spec"
    validation_commands:
      - "test -s docs/configuration.md"
      - "grep -n 'allowed_models' docs/configuration.md"
      - "grep -n 'profiles list' README.md"

  - id: "validate-all"
    agent: "validator"
    description: "Read-only verification of every requirement R1 to R9 against the code, tests, and docs, and that build, vet, tests, and formatting pass."
    dependencies: ["update-docs"]
    acceptance_criteria:
      - "R1 and R9: the orchestrator session receives only the delegate tool, and delegate cannot target the orchestrator"
      - "R2 and R5: switching profile requires changing only the active profile setting, flag, or env var, demonstrated by a test"
      - "R3: models resolve from the agent's tier or explicit model and never from harness code"
      - "R4: no provider or model lists exist in code, and an empty policy restricts nothing"
      - "R6 and R7: the Pi adapter is registered and works against a fake Pi, and the spike document exists with evidence; the real Pi integration test result, or the fact it could not run, is stated"
      - "R10: the contract suite exists and passes for both fake variants and for the Pi adapter; section 11 names a defined follow-on spec for the Claude adapter and for each remaining adapter; the interface is recorded as provisional until the Claude adapter passes the suite"
      - "R8: config rejects literal secrets and no secret value appears in logs, events, errors, argv, or docs"
      - "go build, go vet, go test, and gofmt checks pass"
    validation_commands:
      - "go build ./... && go vet ./..."
      - "go test ./... -count=1"
      - "test -z \"$(gofmt -l cmd internal)\""
```

## 10. Risks and Notes

- **Pi MCP is new.** The spike (`pi-spike`) gates the adapter. Transport support, schema handling, and long-running call behavior are unverified at spec time. If the spike finds a gap, the fallback is a thin Pi extension that calls the same delegate endpoint over HTTP, and the plan needs a revision.
- **Free OpenRouter models** often have weaker tool-calling and tighter rate limits. This matters most for the orchestrator because its whole job is tool calls. The configuration allows mapping the `reasoning` tier to whichever free model handles tools best, but nothing in this spec guarantees quality for any given model.
- **Orchestrator restriction depends on the harness** being able to disable built-in tools. The Pi adapter must confirm this in the spike. Other adapters (future specs) must state how they enforce it.
- **Policy neutrality** is intentional. Documentation should say operators are responsible for restricting providers and models to what their organization allows, and `policy.allowed_models` is the supported mechanism.
- **Pi requires Node** at runtime. This is a deployment note, not a code dependency of the Go binary.
- **Agent registry assumption.** The plan uses `builder`, `validator`, and `documenter`. If Argonyx's bootstrap uses different agent names, update the `agent` fields before orchestration.
- **Go version.** `go.mod` declares `go 1.26.5`. Builders should confirm the toolchain available in the execution environment supports it.

## 11. Follow-on specs (interface validation)

Per D10 and `AGENTS.md`, each concrete provider has its own spec so each stays small enough for a lower-tier model. They are planned here and written separately.

| Spec | Adapter | Why it matters for the interface |
|---|---|---|
| this spec | Pi | URL, key, and model-backend driven, with MCP support to verify |
| `vibe-02-claude-adapter` | Claude | Spawns a local application, no URL. Validates that shared types do not assume a URL or key. Must pass the `harnesstest` contract suite. Required before the interface is considered stable. |
| `vibe-03-codex-adapter` | Codex | Local application with its own session and tool model |
| `vibe-04-kiro-adapter` | Kiro | Local application with its own agent configuration |
| `vibe-05-devin-adapter` | Devin | Remote or service-style session, likely the most different from a local process |

Rules for these specs:

- Each must pass the `harnesstest` contract suite without special cases in shared code.
- If an adapter needs an interface change, amend this spec first, then update the existing adapters and re-run their suites.
- Each follows the same shape as this spec: design, Scope Coverage, task breakdown, and a `kiro-plan` block.
- Each states which maturity-model stage criteria it advances.
