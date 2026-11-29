# Argonyx

Argonyx is a standalone, multi-project application, written in TypeScript on Node, for building end-to-end AI workflows. It watches the issue sources of registered projects, plans each issue into tasks, runs specialized agents on those tasks through a deterministic workflow engine, and delivers a pull request. It embeds the Pi SDK for agent sessions.

Status: early development. Only the workspace scaffolding exists so far.

## Run from a clone

Requires Node 24 or later and pnpm.

```
pnpm install
pnpm build
pnpm argonyx version
```

Contributors: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Requirements

Argonyx is built toward the [maturity model](docs/maturity-model/README.md), a set of non-negotiable stage definitions covering prompt evaluation, guarded workflows, and multi-workflow orchestration. Agents working in this repository should start with [AGENTS.md](AGENTS.md).
