# Findings: Pi SDK capability check

Researched inline in the charting session (the subagent tool was not available). Pi version 1.5.2. Paths below are relative to the `@earendil-works/pi-coding-agent` package unless noted. "Unverified" means read in docs or source comments only, not run.

## Summary

The SDK covers the Argonyx plan. Sessions can be embedded in a Node process, restricted to chosen tools, given extensions and providers, observed through events, and persisted as JSONL. Pi's TUI library can build a standalone app. Pi already computes cost per assistant message and marks whether it came from the provider. The main gaps are a supervisor-style delegation primitive for the orchestrator and exact usage fidelity for ACP-based CLI providers (Kiro, Devin).

## Findings

| # | Question | Finding | Source | Status |
|---|---|---|---|---|
| 1 | Embed sessions programmatically | `createAgentSession()` returns an `AgentSession`; `prompt()` resolves when the run finishes, with `steer()`, `followUp()`, `abort()`, `waitForIdle()`, `dispose()`. | `docs/sdk.md` (Session lifecycle, Prompting) | Read |
| 2 | Load extensions and providers into SDK sessions | `DefaultResourceLoader` takes `additionalExtensionPaths` and inline `extensionFactories`; default discovery also reads `~/.pi/agent/extensions/` and `<cwd>/.pi/extensions/`. Provider extensions use `pi.registerProvider()`. Pi's CLI built-ins (codemode, tool search, MCP) are NOT loaded in SDK sessions and must be added explicitly. | `docs/sdk.md` (Configuring a session), `examples/sdk/06-extensions.ts`, `docs/custom-provider.md` | Read; loading the installed `@pi-plugins/claude-cli` package into an SDK session not run |
| 3 | Token and cost events | Every assistant message carries `usage` with `input`, `output`, `cacheRead`, `cacheWrite`, `totalTokens`, and `cost` (input, output, cacheRead, cacheWrite, total). `message_end` holds the authoritative completed message. Tool results can carry nested `usage`. Non-message usage is recorded as `usage` session entries. | `docs/message-types.md` (Usage), `docs/session-format.md` (UsageEntry) | Read |
| 4 | Estimate versus actual cost | Pi computes cost from model pricing and records `cost.totalFromProvider` (false when Pi computed it). Observed on this session's `claude-cli` messages: tokens reported, `totalFromProvider: false`. Field name appears in session data but is not defined in the docs I searched. | This session's JSONL (`PI_SESSION_FILE`) | Observed; field meaning inferred |
| 5 | CLI-backed providers: usage shape | `claude-cli`: Pi's Anthropic provider builds the request and reads the response; Claude Code only signs and sends, so real token counts arrive and cost is computed by Pi from model pricing (subscription means no actual per-request charge). `kiro-cli-acp`: cost zero, tokens estimated from Kiro's context-usage percentage. `devin-cli-acp`: Devin's reported token usage, cost zero. | `@pi-plugins/claude-cli` README (How it works); `~/.pi/agent/extensions/kiro-cli-acp/index.ts` header and lines 27, 890; `devin-cli-acp/index.ts` lines 26, 1290 | Read; Kiro and Devin accuracy not tested |
| 6 | Restrict a session's tools | `tools` (allowlist), `noTools`, `excludeTools`, `customTools` options on `createAgentSession`. Example: `tools: ["read","grep","find","ls"]`. | `docs/sdk.md`, `examples/sdk/05-tools.ts`, `docs/cli.md` (tools flags) | Read |
| 7 | Multiple isolated sessions in one process | Each `createAgentSession` call owns its own conversation, model, tools, and extension runtime; `SessionManager.inMemory()` avoids files; `cwd` is per session; `AgentSessionRuntime` handles replace flows. Concurrent sessions in one process are not explicitly documented. | `docs/sdk.md` | Unverified for concurrency |
| 8 | Full control of discovery and state | `ModelRuntime`, `SettingsManager.inMemory()`, a custom `ResourceLoader`, explicit auth and models paths. Lets Argonyx keep config out of `~/.pi`. | `examples/sdk/12-full-control.ts` | Read |
| 9 | Subagent example approach | Spawns a separate `pi` process per subagent for isolated context, with streaming, usage display, and abort. It is an extension, not an SDK primitive. | `examples/extensions/subagent/README.md` | Read |
| 10 | Reuse Pi TUI for a standalone app | `@earendil-works/pi-tui` is a separate package (v1.5.2) with `TUI`, `ProcessTerminal`, `TuiMainScreen`, alternate-screen renderer, `ScrollView`, `Editor`, `SelectList`, `Markdown`, `Container`/`VStack`/`HStack`, mouse regions, and differential rendering. Its README shows a standalone Quick Start. `docs/tui.md` itself targets extensions via `ctx.ui`. | `pi-tui/README.md`, `docs/tui.md` | Read; standalone alternate-screen app not built |
| 11 | Session persistence | JSONL entries with a tree (active leaf), message, usage, compaction entries; SDK supports in-memory or file-backed managers, fork and resume. | `docs/session-format.md`, `docs/sdk.md` | Read |
| 12 | Runtime constraints | `engines.node >= 22.19.0`; ESM package (`"type": "module"`). Also runs on Bun per the SDK doc. | `package.json`, `docs/sdk.md` | Read |
| 13 | Non-SDK alternatives | RPC mode (JSONL, long-lived) and JSON mode exist if a process boundary is wanted. | `docs/cli-integration.md` | Read |

## Implications for the map

1. **Observability ticket.** Use Pi's `usage` objects as the source of truth and store `totalFromProvider` as the estimate flag. Argonyx adds its own estimation (and documents it) only where Pi's usage is zero or derived, which currently means `kiro-cli-acp`. This corrects my earlier concern that CLI-backed providers might report no tokens: `claude-cli` reports real tokens.
2. **Orchestrator.** The SDK gives tool restriction and custom tools, so a delegate-only orchestrator is a custom tool plus `tools` allowlist. No MCP server is needed. The archived vibe-01 delegate MCP design is a drop candidate.
3. **Concurrency.** Argonyx should plan a spike for parallel in-process sessions before the spec assumes it. Fallback is one `pi` process per agent via RPC.
4. **TUI.** Standalone `pi-tui` is viable for "A". Which components Argonyx wants versus a plain status view is a later decision.
5. **Config isolation.** `ModelRuntime`, in-memory settings, and a custom `ResourceLoader` let Argonyx own its config, relevant to the survives-from-vibe-01 ticket.

## Open items to verify (candidates for the first build spike)

- Load `@pi-plugins/claude-cli` and a provider extension into an SDK session through `DefaultResourceLoader` and confirm usage events.
- Run two concurrent sessions in one process with different `cwd` and tool sets.
- Confirm the exact meaning of `cost.totalFromProvider`.
- Measure the accuracy of Kiro's estimated tokens, if Kiro stays in use.
