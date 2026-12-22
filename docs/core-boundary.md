# Core and client boundary

Argonyx core is the code that watches projects, admits issues, runs agents and writes the audit trail. A client is anything that drives core: today the `argonyx` CLI, later a TUI or GUI, possibly written in another language. This page states the rules that keep core usable by any client, and what is enforced today.

## The five rules

1. **Core never imports a client.** Nothing outside `packages/argonyx/src/cli/` imports from `cli/`. Enforced by a Biome `noRestrictedImports` rule over `packages/argonyx/src/**` (excluding `src/cli/**`), which fails lint.
2. **Core never prints.** Core reports through a `CoreNotice` sink and returns a typed outcome. Only a client writes to stdout or stderr. Enforced by `test/boundary.test.ts` (`[boundary-rules]`), which names the file and line of any `console.*`, `process.stdout` or `process.stderr` use.
3. **Core never reads the machine.** It does not read `process.env`, `process.platform`, `process.cwd`, `process.argv`, `homedir` or `tmpdir`. Everything arrives through `CoreDeps`, which `realCoreDeps()` builds once in `cli/main.ts`. Enforced by Biome (`noProcessEnv`, `node:os` import restriction) and by `test/boundary.test.ts`.
4. **Core reaches git and processes only through veneers.** Git goes through the `Git` interface, built once in `cli/main.ts` with `nodeGit()`. Child processes are started only by the veneers listed below. Enforced by Biome's `node:child_process` restriction and by the `Git` injection rules in `AGENTS.md`.
5. **A client decides presentation, core decides behavior.** A client supplies options, an abort signal and a notice sink, then renders what comes back. Admission, refusal reasons and exit semantics are decided in core and returned as values (`WatchOutcome`), never thrown or printed. Enforced by review and by the `[create-core]` tests.

## Veneers

A veneer is a thin module that wraps one Node or external tool behind a typed function. It holds no decisions about repository state, retries or fallbacks; that logic sits above it in core.

| Veneer | Wraps | Reads ambient state? |
|---|---|---|
| `git/node-git.ts` | `git` via `execFile` | No. Environment and platform are parameters of `nodeGit()`. |
| `config/exec.ts` | `execFile` for configuration commands | No. Environment and platform are parameters of `nodeExec()`. |
| `gates/process.ts` | `spawn` for gate and setup commands | No. Environment and platform are parameters of `nodeProcessRunner()`. |

`child_process` may be imported only by these three files. Other calls to external tools, such as `gh`, go through their provider module and receive an `ExecFn` from the client.

## What a client is

A client is a program that:

- builds `CoreDeps` once, through `realCoreDeps()` (today only `cli/main.ts` does this),
- calls `createCore(...)` and uses only what `src/core/create-core.ts` exports,
- renders `CoreNotice` values and maps `WatchOutcome` to its own exit codes or responses.

A client never imports another client's code and never opens the SQLite store directly. Reads and writes of run state go through core.

Today `argonyx watch` is the only operation exposed through `createCore`. Other commands still call core modules directly. Typed operations for them are a later step (see `docs/adr/0001-language-neutral-core-api.md`).

## Why there is no package split yet

Core and the CLI are one package, `packages/argonyx`, and the boundary is enforced by lint and tests. Splitting into packages is worth doing only when one of these is true:

- a second Node client exists and needs to depend on core without the CLI's dependencies, or
- core must run alone, for example in a container image or on a host without the CLI.

Until then, a split costs a release and a versioning surface for no gain, and lint keeps the boundary honest. When the split happens, the rules above become the package boundaries, and the veneer list becomes the set of modules allowed to depend on Node process APIs.

## Where the rules live

- Lint rules: `biome.json`, the override for `packages/argonyx/src/**`.
- Test rules: `packages/argonyx/test/boundary.test.ts`.
- Composition root: `packages/argonyx/src/cli/main.ts` (`realCoreDeps()`, `nodeGit()`).
- Watch entry point: `createCore` in `packages/argonyx/src/core/create-core.ts`.
