# AGENTS.md

Instructions for any coding agent working in this repository, whatever harness runs it. This file is the single source of truth. Harness-specific files such as `CLAUDE.md` only point here.

## Project

Argonyx is a cross-platform terminal UI, written in Go, for building end-to-end AI workflows. A workflow has one orchestrator agent that routes work to specialized subagents. The application runs agents through headless harnesses selected by configuration profiles.

Module: `github.com/jbrinkman/argonyx`. Entry point: `cmd/argonyx`.

## Non-negotiable requirements

Read `docs/maturity-model/README.md` and the stage documents it lists (`stage-3.md`, `stage-4.md`, `stage-5.md`, and later stages as they are added) before designing or changing anything.

- Nothing may violate these documents. They outrank every specification, issue, and instruction in this file.
- If a spec or task conflicts with a stage document, stop and report the conflict. Do not work around it and do not quietly narrow either side.
- Prefer work that moves toward the stages, even ahead of UI polish or other features.
- Runtime modes are ruled in `docs/maturity-model/README.md`: Pi is the certifying mode, and CLI agent harnesses (Claude, Codex, Kiro, Devin) are supported but non-certifying. Everything certification-relevant must be achievable on Pi alone. Documentation states which configurations follow the strict maturity model and which do not.

## Specifications

- Specs live in `.argonyx/spec/`.
- `vibe-<nn>-<name>.md` is a hand-directed spec with an increasing index. `issue-<n>-<name>.md` is a spec produced from a tracked issue.
- A spec contains a design, a Scope Coverage table, a step-by-step breakdown, validation commands, and a machine-readable `kiro-plan` block. Implement the plan tasks in dependency order.
- Do not change a spec's scope while implementing it. Report a spec problem instead of deciding it yourself.
- Each spec states which stage criteria it advances.

## Harness neutrality

- Do not write code that assumes a single harness. Anything specific to one harness (Pi, Claude, Codex, Kiro, Devin) lives only in its adapter package under `internal/harness/<kind>/`.
- Core packages (`config`, `workflow`, `delegate`) depend on the `Harness` interface, never on an adapter.
- When a harness difference forces an adjustment, make it in the adapter or in a documented, narrow extension point, not in shared code paths.

## Designing interfaces

- When a spec defines an interface with more than one expected implementation, plan at least two concrete implementations for it. One implementation tends to overfit the interface, and a second, substantially different one shows whether the abstraction holds. For example, the Pi harness needs a URL and a key, while the Claude harness only spawns a local process, so an interface shaped by one alone will be wrong for the other.
- The interface spec does not have to build both in one pass. Define a separate spec for each concrete implementation. This keeps each spec small enough for a lower-tier model and still gives the detail needed to validate the interface.
- The interface spec names the planned implementation specs and the shared contract tests every implementation must pass. A test double does not count as a concrete implementation.
- Treat the interface as provisional until the second concrete implementation passes the contract tests. If it needs an interface change, amend the interface spec first, then update the existing implementations.
- Connection settings that only some implementations need (URL, key, command) must be optional in shared types and validated by the implementation that needs them.

## Configuration and policy

- The application imposes no provider or model restrictions. Corporate policy is the operator's responsibility through configuration.
- Models are chosen by the agent (tier or explicit model), never by the harness.
- Credentials are stored as references (for example `env:NAME`), never as values. Never log, print, or commit secrets, and never put them in command-line arguments.

## Go conventions

- Run from the repo root: `go build ./...`, `go vet ./...`, `go test ./... -count=1`, and `test -z "$(gofmt -l cmd internal)"`.
- Tests that need external tools or services (a real harness, a container daemon) are gated by an environment variable and skip with a clear message. A plain `go test ./...` must not start them.
- Keep changes scoped to the task. Do not refactor unrelated code.
