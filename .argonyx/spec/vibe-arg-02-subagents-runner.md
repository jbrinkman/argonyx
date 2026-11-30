# vibe-arg-02: Subagents runner

Status: draft for owner review
Issue: #3
Epic: mvp
Depends on: vibe-arg-01
Read first: `.argonyx/spec/README.md`

## 1. Goal

Build `packages/subagents`: the agent session runner the workflow engine calls. It starts one in-process Pi session for an agent definition that the engine has already resolved, locks that session to exactly the tools, extensions, skills, and context files the caller names, enforces a step timeout and cancellation, and returns a validated result envelope. It knows nothing about workflows, the database, projects, or Argonyx configuration. The engine (spec 09) owns guards, gates, retries, routing, and step records.

## 2. Decisions

| # | Decision |
|---|---|
| D1 | Built from scratch against the Pi SDK. No code is copied from `pi-subagents` (380 files, 5.7 MB) or from Pi's subagent example (it spawns a `pi` process per subagent). Only concepts are taken: per-tool and runtime deadlines, the acceptance idea behind engine guards, run and step status, stop and cancel handling. |
| D2 | One in-process `createAgentSession` per agent step. No `pi` binary dependency. Concurrent sessions in one process are supported (verified: two sessions with different `cwd` and tools ran in parallel without crosstalk, and aborting one left the other untouched). |
| D3 | Isolation from the machine's Pi setup is fixed inside the package and cannot be re-enabled by callers. Default discovery loads global and project extensions, skills, and AGENTS.md files from the user directory, parent directories, and the project; the package never uses it. |
| D4 | The agent body goes in through `appendSystemPrompt`, on top of Pi's base system prompt. Project AGENTS.md is inherited by default; an agent can opt out. User-global and parent-directory context is excluded. Every session starts with fresh context. |
| D5 | The result envelope is returned through a built-in `submit_result` tool whose parameters are the agent's result schema. A valid call ends the run. Invalid arguments return to the agent as a tool error, up to `maxResultRetries`, then the run returns `invalid_result`. |
| D6 | Pi's events are passed through hooks as Pi's own types. No parallel event model. |
| D7 | Agent sessions are in-memory and not resumable. There is no checkpointing. |
| D8 | The package depends only on the Pi SDK packages, receives its logger and every hook as parameters, holds no global state, reads no Argonyx configuration, and has its own tests. Node 24 floor. |

## 3. Scope Coverage

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `runAgent(spec, hooks, signal)` returns `completed`, `aborted`, `timeout`, `error`, or `invalid_result` | `types`, `runner` |
| R2 | Sessions are locked: no machine extension, skill, prompt template, theme, or context file reaches a session; exact tool allowlist | `isolation` |
| R3 | Agent prompt appended to Pi's base prompt; AGENTS.md of the worktree only, or none | `isolation` |
| R4 | `submit_result` validates the envelope against the agent's JSON Schema, retries, and ends the run on success | `submit-result` |
| R5 | One `AbortSignal` cancels; a step timeout aborts and returns `timeout`; concurrent sessions are independent | `runner` |
| R6 | Hooks: `onEvent`, `onUsage`, `beforeToolCall` (allow or deny with reason), structurally typed `logger` | `runner`, `hooks` |
| R7 | A fake provider harness exported for tests, so agent sessions are tested with no network or key | `fake-provider` |
| R8 | Tests prove isolation, tool lists, the import boundary, cancellation, concurrency, `submit_result`, and `beforeToolCall` | `tests` |
| R9 | Spikes: Pi `bash` runtime deadline; `submit_result` parameters from plain JSON Schema; a real provider extension through `extensionFactories` (environment-gated) | `spikes` |

## 4. Deferred work

none. Non-goals: guards, gates, retries of whole steps, routing, step recording, parallel handoff, nesting, persistent memory, external CLI runners.

## 5. Design

**Public API (`src/index.ts`).**

```ts
export function runAgent(
  spec: AgentRunSpec,
  hooks: RunHooks,
  signal: AbortSignal,
): Promise<AgentRunResult>;

export interface AgentRunSpec {
  name: string;                      // for logs and events only
  cwd: string;                       // the worktree
  model: string;                     // explicit Pi "provider/id"; the engine maps tiers
  thinking?: ThinkingLevel;          // Pi's type, optional
  promptAppend: string;              // the agent body
  tools: readonly string[];          // required allowlist of Pi tool names; [] allowed
  extensions?: readonly ExtensionRef[]; // explicit only: { factory } or { path }
  skills?: readonly string[];        // explicit skill directory paths
  contextFiles: "project" | "none";
  task: string;                      // input with artifacts already resolved by the engine
  resultSchema: object;              // JSON Schema for the envelope
  limits: { stepTimeoutMs: number; toolTimeoutMs?: number; maxResultRetries?: number }; // retries default 2
}

export interface RunHooks {
  onEvent?(event: AgentSessionEvent): void | Promise<void>;   // raw Pi session events
  onUsage?(usage: UsageRecord): void | Promise<void>;         // per assistant message
  beforeToolCall?(call: ToolCallInfo): ToolDecision | Promise<ToolDecision>; // allow | deny with reason
  logger?: StructuredLogger;                                   // structural type, no pino import
}

export type AgentRunResult =
  | { status: "completed"; envelope: unknown; usage: UsageTotals; finalText: string }
  | { status: "invalid_result"; errors: string[]; usage: UsageTotals; finalText: string }
  | { status: "aborted" | "timeout"; usage: UsageTotals; finalText: string }
  | { status: "error"; error: { name: string; message: string }; usage: UsageTotals };
```

`UsageRecord` carries `provider`, `model`, `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, `cost` (total and parts), and `costFromProvider` (Pi's `cost.totalFromProvider`), taken from each assistant `message_end`. `UsageTotals` is the sum. `ToolDecision` is `{ allow: true } | { allow: false; reason: string }`. Hook exceptions are caught, logged through the logger, and never fail the run, except `beforeToolCall`, whose failure denies the call.

**Isolation lock (`src/isolation.ts`).** Build one `DefaultResourceLoader` per run with `cwd` set to `spec.cwd`, `agentDir` set to a fresh temporary directory (so no `~/.pi` file is read or written), in-memory `SettingsManager`, and:

- `noExtensions: true`, `noSkills: true`, `noPromptTemplates: true`, `noThemes: true`;
- `noContextFiles: false` with an `agentsFilesOverride` that keeps only context files whose path is inside `spec.cwd` when `contextFiles === "project"` (and returns none when `"none"`);
- `extensionFactories` for the `submit_result` tool host, the `beforeToolCall` bridge, and any caller extension factories; `additionalExtensionPaths` and `additionalSkillPaths` only from `spec.extensions` and `spec.skills`;
- `appendSystemPrompt: [spec.promptAppend]`.

Then create the session with `createAgentSession({ cwd, agentDir, resourceLoader, modelRuntime, settingsManager, tools: spec.tools, customTools: [submitResultTool], sessionManager: SessionManager.inMemory(cwd), model, thinkingLevel })`. The `modelRuntime` is created per run with temporary `authPath` and `modelsPath`; provider authentication stays with Pi's normal configuration for real providers (the caller supplies a `ModelRuntime` option for that, see below) and with the fake provider for tests. Callers cannot pass a loader or discovery flags.

Auth for real runs: `runAgent` takes an optional fourth argument `options?: { modelRuntime?: ModelRuntime }`. The engine passes the Argonyx-owned `ModelRuntime`. When absent (tests), the package builds an isolated one.

**`submit_result` (`src/submit-result.ts`).** A custom tool named `submit_result` with `parameters` equal to `spec.resultSchema`. On execution it records the envelope and returns `{ content: [{ type: "text", text: "Result recorded." }], terminate: true }` so the run ends without another model call (see `examples/extensions/structured-output.ts` in the Pi package). Pi validates arguments before `execute`; an invalid call comes back to the agent as an error, and the runner counts these through `tool_execution_end` events for `submit_result` that carry an error. If the agent ends its turn with no valid submission, the runner sends one follow-up message ("Call submit_result with your result.") per allowed retry, then returns `invalid_result` with the collected validation errors, or `["no result submitted"]`. The tool's description tells the agent it is the only way to finish.

**`beforeToolCall` bridge.** An inline extension subscribes to Pi's `tool_call` event and calls `hooks.beforeToolCall`. A deny returns `{ block: true, reason }` to Pi.

**Timeouts and cancellation.** An internal `AbortController` is aborted by the caller's `signal` (status `aborted`) or by a timer at `stepTimeoutMs` (status `timeout`); both call `session.abort()`, then `session.dispose()` in `finally`. `toolTimeoutMs` applies to tools the package wraps (`submit_result`) and, per the spike, to `bash`.

**Fake provider (`src/testing/fake-provider.ts`, exported as `@argonyx/subagents/testing`).** A Pi provider registered through an inline extension factory with `registerProvider("fake", { api: "fake", streamSimple, models: [...] })`, whose `streamSimple` uses `createAssistantMessageEventStream` and plays a script. A script is an array of assistant turns, each text, tool calls, or an error, with optional `delayMs`, usage numbers, and honoring `options.signal`. The harness helper `createFakeRun(script)` returns a `modelRuntime`, a `model` string, and the extension factory, selecting the model with `modelRuntime.setRuntimeApiKey("fake", "x")` and `session.setModel(...)`. It exists only for tests; it is not a concrete provider for any interface in this project.

**Spikes (first task, results recorded in the PR).**

1. Does Pi's built-in `bash` tool accept a runtime deadline? If yes, apply `toolTimeoutMs` to it. If no, add a package-owned `bash` tool wrapper that enforces `toolTimeoutMs` (kill after the deadline) and register it in place of the built-in, and say so in the PR.
2. Does Pi accept a plain JSON Schema object as a tool's `parameters`, and does it reject invalid arguments before `execute`? If it needs a typebox schema, wrap the JSON Schema with typebox's `Type.Unsafe`; if that needs `typebox` as a dependency, add only that one dependency and update the dependency-boundary test and `README.md` accordingly.
3. REMOVED in vibe-arg-05 (PR #24): this manual, credential-dependent test was never run and cannot run in CI; see `packages/subagents/README.md`. Original text: environment-gated test (`ARGONYX_TEST_PI_PROVIDER=1` plus a provider extension path in `ARGONYX_TEST_PI_EXTENSION`): load a real provider extension (for example claude-cli) through `extensionFactories` or `additionalExtensionPaths` and run one trivial prompt. A failure is reported in the PR, not worked around, because it only affects the non-certifying CLI path.

## 6. Relevant Files

`packages/subagents/package.json` (Pi packages pinned exactly), `src/index.ts`, `src/types.ts`, `src/runner.ts`, `src/isolation.ts`, `src/submit-result.ts`, `src/hooks.ts`, `src/testing/fake-provider.ts`, `src/testing/index.ts`, `test/*.test.ts`, `README.md` (package API and the isolation rules).

## 7. Step-by-step breakdown

1. Run the three spikes; record results; adjust the design only where a spike forces it.
2. Define the public types.
3. Implement the isolation lock and the fake provider, with the isolation tests (fake machine setup).
4. Implement `submit_result` and the runner loop (events, usage, retries, terminate).
5. Implement timeouts, cancellation, and the `beforeToolCall` bridge.
6. Add the import-boundary test and the concurrency test.
7. Write the package README.

## 8. Machine-readable plan

```argonyx-plan
version: "1.0"
tasks:
  - id: spikes
    agent: builder
    description: Run the three spikes in the design and record results. Stop and report if a spike contradicts a decision rather than choosing a replacement not named here.
    dependencies: []
    acceptance_criteria:
      - The PR states whether bash accepts a runtime deadline and which fallback was used
      - The PR states whether plain JSON Schema works as tool parameters
      - (Removed with the real-provider test; see spike 3 note.)
    scope:
      - packages/subagents
  - id: types
    agent: builder
    description: Define AgentRunSpec, RunHooks, AgentRunResult, UsageRecord, UsageTotals, ToolDecision, and the structural logger type, exported from src/index.ts.
    dependencies: [spikes]
    acceptance_criteria:
      - The package compiles under the strict TypeScript options with no any in the public API
      - The package imports no pino and no @argonyx/argonyx
    scope:
      - packages/subagents/src
  - id: fake-provider
    agent: builder
    description: Implement the scripted fake provider and createFakeRun helper, exported from the testing entry point.
    dependencies: [types]
    acceptance_criteria:
      - A script of text turns, tool-call turns, an error turn, and a delayed turn plays back as scripted with no network
      - The fake honors the abort signal and reports scripted usage
    scope:
      - packages/subagents/src/testing
  - id: isolation
    agent: builder
    description: Implement the isolation lock and session construction as described in the design.
    dependencies: [fake-provider]
    acceptance_criteria:
      - With a fake machine setup (global and project extensions, global and project skills, AGENTS.md in the user, parent, and project directories), the session loads none of the extensions or skills and only the worktree's AGENTS.md, or none when contextFiles is none
      - The session's active tools equal spec.tools exactly
      - The agent body appears in the system prompt after Pi's base prompt
      - No file is read from or written to the real home Pi directory (the agent directory is a temporary directory)
    scope:
      - packages/subagents/src/isolation.ts
      - packages/subagents/test
  - id: submit-result
    agent: builder
    description: Implement the submit_result tool, validation retries, follow-up message, and invalid_result outcome.
    dependencies: [isolation]
    acceptance_criteria:
      - A valid call ends the run with status completed and the envelope, with no further model call
      - An invalid call returns an error to the agent; after maxResultRetries invalid calls the result is invalid_result with the validation errors
      - A turn that ends with no submit_result gets one follow-up per allowed retry, then invalid_result with no result submitted
    scope:
      - packages/subagents/src/submit-result.ts
      - packages/subagents/test
  - id: runner
    agent: builder
    description: Implement runAgent with usage capture, event passthrough, the beforeToolCall bridge, step timeout, and cancellation.
    dependencies: [submit-result]
    acceptance_criteria:
      - onUsage fires once per assistant message with tokens, cost, and the provider-reported flag
      - A denied tool call is blocked and the agent receives the reason
      - Aborting the signal ends the session with status aborted and the step timeout ends it with status timeout
      - Two concurrent runs with different cwd and tools do not cross, and aborting one leaves the other finishing normally
      - A hook that throws is logged and does not fail the run
    scope:
      - packages/subagents/src
      - packages/subagents/test
  - id: boundary-and-docs
    agent: documenter
    description: Add the dependency-boundary test and the package README.
    dependencies: [runner]
    acceptance_criteria:
      - A test fails if package.json dependencies include anything outside the Pi SDK packages (plus typebox only if the spike required it)
      - Biome fails an import of @argonyx/argonyx or pino in this package
      - The README documents the API, the isolation rules, and how to use the fake provider
    scope:
      - packages/subagents
  - id: validate
    agent: validator
    description: Run every validation command and verify every acceptance criterion.
    dependencies: [boundary-and-docs]
    acceptance_criteria:
      - Every validation command passes on Node 24 and 26
    scope: []
```

## 9. Validation

```
pnpm install --frozen-lockfile
pnpm --filter @argonyx/subagents build
pnpm --filter @argonyx/subagents test
pnpm check
```

No manual or credential-dependent tests (the gated real-provider test was removed).

## 10. Stage criteria

Advances S4.5 (per-step model, token, and cost data are emitted for every assistant message through `onUsage`). Enabling for S4.2 (`beforeToolCall`, validated result envelopes). It does not meet any criterion by itself.

## 11. Risks and notes

- Tests use the fake provider on Node 24 and 26 only; behavior against real providers and real network failures is covered by later specs.
- Scoped file tools are not a sandbox. An agent given a general shell tool can read paths outside its worktree. The mitigation in the MVP is explicit per-agent tool allowlists (spec 04). The environment and home directory are not restricted for agent shells or gates (owner decision: that would be security theater with a performance cost); the risk is accepted and a real sandbox is later work.
- Pi is pinned exactly; an upgrade is a deliberate PR that re-runs this package's isolation tests.
