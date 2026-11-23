# Pi SDK capability check

Type: research (AFK)
Status: closed
Claimed by: charting session (inline; subagent tool unavailable)
Blocked by: none

## Question

Which of the following does the Pi SDK (and its docs and examples) support today, and with what caveats? Embedding sessions programmatically (`docs/sdk.md`); loading extensions and providers (including a CLI-backed one such as the claude-cli extension) into SDK sessions; per-turn and per-session token and cost usage events, and how they look for CLI-backed providers; restricting a session's tools; running multiple isolated sessions in one process; the subagent example's approach to delegation; reusing Pi's TUI components for a custom full-screen app (`docs/tui.md`); session persistence format; node version and packaging constraints. Output: a findings note linking each claim to a doc section or example file, with unverified items marked.

## Resolution

Closed. Findings: [pi-sdk-capability-check.findings.md](pi-sdk-capability-check.findings.md). The SDK supports the plan. Pi records tokens and cost per message with a flag for provider-reported cost; the delegate-only orchestrator can be a custom tool with a tool allowlist; standalone pi-tui is viable. Open items to verify are listed in the findings.
