# Core API and client boundary: keeping the engine separate from the CLI, TUI and GUI

Type: grilling
Status: open
Claimed by: none
Blocked by: none

## Question

Argonyx will have several clients (the CLI today, a TUI and a GUI later). How do we keep the core separate from them so that no client logic is built into the core, and so that we do not code ourselves into a corner that is hard to leave later?

Raised by the owner (2026-12-18) while grilling eval-runner. Starting position, to be argued and not assumed:

- Today nothing outside `packages/argonyx/src/cli/` imports the CLI, so the core is clean in that direction. The coupling is that `cli/watch.ts` is the composition root (store, library, providers, `RunManager`, `RunScheduler`, `Watcher`), which every client would otherwise copy.
- Leaning: a typed, transport-neutral core API first (plain JSON-safe, typebox-validated inputs and results; long-running work reports through an injected typed progress-event sink; clients only parse arguments and render). A wire protocol is added when a client that runs in a separate process needs one, as a thin adapter over that API. The observability store is already the read contract. Human approve and reject are written to the issue tracker, not to an Argonyx API.
- Enforcement: a restricted-imports rule (like the `packages/subagents` one), or a package split (`core`, `cli`, later `tui` and `gui`) if that is the stricter and cheaper route.

Open, among others:

- The operations the API must cover (reads, admin actions such as project add, caps and prune, eval runs, progress and event streaming) and which of them need a running process.
- Whether a protocol is chosen now or deferred, and if chosen, which (for example JSON-RPC over a local socket or stdio, or HTTP with server-sent events), and what the single-instance watch lock and local access control look like once clients can be separate processes.
- Deployment shapes the design must not preclude: a host process, the core in a container, and the core in the cloud (raised by the owner, with sandboxing). That shape would make a protocol and authentication necessary, not optional. Decide the rules that keep every shape open: every filesystem root injected, no ambient environment or credential reads in core code, nothing persisted that depends on a host path, state kept in the data directory on a local volume (SQLite on a network file system is not safe).
- How this relates to issue 55 (sandbox). Because agent sessions run in-process, a container around the core contains every agent shell, but it contains them only from the host and not from the core: an agent in the same container can still reach the core's database, config folder and any forwarded credentials. Whether the sandbox is per run, per eval, or around the whole core, and whether it applies to workflow runs or only to evals (the owner's Kairon sandbox covered eval runs only), is open; the owner has not yet determined its limits.
- Which existing code moves (the composition root) and which stays.

Binding: `AGENTS.md` (multi-project from day one, one global SQLite store, Pi the only runtime, `packages/subagents` boundary, no credentials stored by default); the maturity-model stage documents. The rich TUI itself and the GUI are not designed here; only the boundary they will use.
