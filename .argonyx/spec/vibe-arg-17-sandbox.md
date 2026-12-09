# vibe-arg-17: Sandboxed execution of agent tools and gates

Status: DRAFT, needs refinement. Do not implement. This spec captures intent and open questions only. Its decisions are proposals, its plan is provisional, and implementation starts only after a design discussion with the owner turns the open questions in section 6 into decisions and the status changes to "draft for owner review".
Issue: #55
Epic: mvp
Depends on: vibe-arg-09, vibe-arg-10, vibe-arg-13 (all merged before this starts)
Read first: `.argonyx/spec/README.md`

## 1. Goal

Run the shell and file tools an agent uses, and the project's gates, inside a sandbox whose filesystem, environment, and network access are limited to what the run needs. Today a git worktree isolates repository state only. Anything an agent shell or a gate executes (including code the agent just wrote) runs as the user, with the real `HOME`, the user's credentials, and open network access. Untrusted issue text is a known prompt-injection path (specs 02, 06, 10, 11). Containment bounds the damage when the other mitigations (untrusted-data wrapping, plans without commands, tool allowlists) fail.

This reverses nothing already decided: README choice 4 and spec 10 D6 accepted the unsandboxed risk and named "a real sandbox" as later work. This spec is that later work.

## 2. Decisions (proposed; none is final)

| # | Proposed decision |
|---|---|
| D1 | The agent session stays in the Argonyx process, with the model credentials and the engine outside the sandbox. Only tool execution (the shell tool and file tools) and gate execution move into the sandbox. This differs from tools such as Sandcastle that run the whole agent inside the sandbox, and it keeps model API keys out of the sandbox. |
| D2 | `SandboxProvider` is an Argonyx interface for execution environments. It is not a harness abstraction: Pi remains the only runtime abstraction. The interface covers exec, a mounted worktree, a private home, and teardown. |
| D3 | Per the interface rule in `AGENTS.md`, at least two substantially different implementations are planned and the interface is provisional until both pass shared contract tests: a native one (`sandbox-exec`/seatbelt on macOS, `bwrap` on Linux) and a container one (Docker or Podman). A remote microVM provider (for example E2B or Vercel) is a later stress test. |
| D4 | The existing behavior stays available as an explicit `none` provider, so current configurations keep working. Documentation states which configurations are strict and which are not, as the Pi certification rule requires. The default (`none` or a sandbox) is open question Q1. |
| D5 | Network defaults to none inside the sandbox. Model calls happen outside it (D1), so most steps need no network. A project can allow named hosts for dependency installs. |
| D6 | The sandbox gets a fresh private `HOME` per run, removed on close, and only the environment variables the project lists. It cannot see `~/.ssh`, `~/.config/gh`, the user library, the file provider's issue directory, or other worktrees. |
| D7 | Gates run through the same provider as agent tools. Gate commands still come from the default branch, may not change the worktree, and keep their timeout (spec 10 D6); the sandbox adds containment on top. |
| D8 | Git writes (commit, push, PR) stay in the engine, outside the sandbox. The sandbox sees worktree files, not the shared git directory a worktree's `.git` file points to. |
| D9 | Sandbox failures are typed values: a provider that is not installed or not usable returns a typed result and the run fails closed with a clear message. A configured sandbox never silently falls back to `none`. |

## 3. Scope Coverage (provisional)

| # | Requirement | Delivered by |
|---|---|---|
| R1 | `SandboxProvider` interface and shared contract tests | `interface-and-contract` |
| R2 | Native provider (seatbelt on macOS, bwrap on Linux) | `native-provider` |
| R3 | Container provider (Docker or Podman) | `container-provider` |
| R4 | Pi tool execution routed through the provider (depends on Q2) | `tool-routing` |
| R5 | Gate runner executes through the provider | `gate-integration` |
| R6 | Project and user settings for provider, network allowlist, and environment allowlist; `none` provider | `settings` |
| R7 | Documentation of strict and non-strict configurations and the limits of each provider | `docs` |

## 4. Deferred work

none. Non-goals: remote microVM providers (they are the stress test after the first two pass the contract), resource quotas beyond what the container provider offers, sandboxing of provider CLI extensions that run their own agent process (claude-cli and similar), defending against kernel escapes or hostile native code.

## 5. Design (sketch only)

**Interface sketch.** `SandboxProvider.create(spec): Promise<SandboxResult>` where `spec` carries the worktree path, the network policy, the environment allowlist, and a signal, and the result is a typed value (`ok` with a `Sandbox`, or `unavailable` with a reason). `Sandbox` has `exec(command, { cwd, env, timeoutSeconds, onLine }): Promise<ExecResult>`, `homeDir`, `worktreePath`, and `close()`. Paths are built with `node:path` and tests accept both separators (Windows CI).

**Sandcastle comparison (reference, not a dependency).** Its providers are factories returning a sandbox handle with `exec`, `copyFileOut`, `worktreePath`, and `close`, split into bind-mount and isolated (copy in and out) kinds. The split is a candidate shape for Q4.

**Where it plugs in.** The agent step (spec 09) passes the sandbox to the session runner (spec 02) through a parameter, since `packages/subagents` holds no global state and must not import from `packages/argonyx`. The gate runner (spec 10) takes the sandbox where it now takes `exec`.

## 6. Open questions (must be resolved before status changes)

| # | Question |
|---|---|
| Q1 | Default posture: is `none` or a sandbox the default for new projects? Does a sandbox become required for any stage criterion? |
| Q2 | Does Pi's SDK allow pluggable execution for its bash tool and file tools? If not, is the answer a custom tool in `packages/subagents`, an upstream Pi change, or running Pi tool calls through a wrapper? This is a spike and gates the whole design. |
| Q3 | How do dependency caches work? Gates are fast today because caches live under the real `HOME`. Options: read-only cache mounts, a shared writable cache volume (a cross-run contamination risk), or install inside the sandbox each run. |
| Q4 | Bind-mount only for the MVP of this spec, or also copy-in/copy-out for remote providers? |
| Q5 | Which native providers do we support, and is the weaker macOS seatbelt guarantee acceptable? It uses a deprecated API, has no PID namespace, and does not promise to protect the Keychain. Windows has no native option, so does it get container-only? |
| Q6 | How are CI tests made automatic and unskipped (`AGENTS.md`: no env-gated or skipped tests)? CI images that include Docker and bwrap, a fake provider for engine tests, and contract tests that run against each real provider where it is available. Seatbelt tests run only on macOS runners. State what cannot be tested automatically. |
| Q7 | Network allowlisting: host-level filtering is hard with native sandboxes. Is `none` versus `open` enough, with allowlisting left to the container provider? |
| Q8 | What do provider CLI extensions (claude-cli, kiro-cli-acp, devin-cli-acp) do? They run their own agent process outside Pi's tools. Likely documented as non-sandboxed, which fits their non-certifying status, but this must be confirmed. |
| Q9 | Does the file provider's isolation caveat (spec 06 D2) become closed by this spec, and how is that verified? |
| Q10 | Interaction with git hooks (spec 10 commit helper): hooks run in the engine, outside the sandbox, over files the agent wrote. Is that acceptable? |
| Q11 | Which stage criteria does this advance? Candidate: S4.2 (guardrails), as containment when other checks fail. Confirm against `docs/maturity-model/stage-4.md`; do not claim it until confirmed. |

## 7. Relevant Files

Provisional: `packages/argonyx/src/sandbox/` (new), `packages/argonyx/src/gates/runner.ts`, `packages/argonyx/src/engine/agent-step.ts`, `packages/subagents/src/runner.ts` and `isolation.ts`, `docs/` (new sandbox page). Spec 02 D3 and spec 10 D6 will need amending when this is finalized, and that amendment is part of finalizing, not of implementing.

## 8. Step-by-step breakdown and plan (provisional)

Only the first task is actionable before refinement. The rest are placeholders so the shape is visible.

1. Spike Q2 (Pi tool execution) and write the findings into this spec.
2. Resolve the section 6 questions with the owner and rewrite sections 2, 3, and 8.
3. Interface and contract tests, then the native and container providers, each test-first from the acceptance criteria.
4. Tool routing, gate integration, settings, docs.

```argonyx-plan
# PROVISIONAL. Do not run. Refine after section 6 is resolved.
tasks:
  - id: pi-execution-spike
    agent: architect
    description: Determine whether Pi's SDK supports pluggable execution for shell and file tools and record the findings and a recommendation in this spec.
    dependencies: []
    acceptance_criteria:
      - The findings state which Pi extension points exist for tool execution and cite the pinned Pi version
      - The spec records a recommendation for Q2 and any change it implies for spec 02 D3
    scope:
      - .argonyx/spec/vibe-arg-17-sandbox.md
  - id: interface-and-contract
    agent: builder
    description: PLACEHOLDER. Define SandboxProvider and the shared contract tests once the spike and Q4 are resolved.
    dependencies: [pi-execution-spike]
    acceptance_criteria:
      - TBD after refinement
    scope:
      - packages/argonyx/src/sandbox
```

## 9. Validation

To be written during refinement. It will include the standard gate (`pnpm check`, `pnpm audit --audit-level=high`) and the contract suite run against each provider, on all supported operating systems.

## 10. Stage criteria

To be confirmed (Q11). Candidate: S4.2.

## 11. Risks and notes

- A sandbox that is weaker than it looks is worse than none. Each provider's documentation must state what it does not protect against, and strict-versus-non-strict labeling must be accurate.
- Native sandboxes defend against accidents and prompt injection, not hostile native code or kernel escapes.
- Performance: cold dependency installs inside a sandbox can erase the speed gates have today (Q3).
- Complexity: this adds a provider interface, two implementations, and OS-specific CI. Refinement should check whether the value justifies the cost for each provider before it is planned.
- Reference: https://github.com/mattpocock/sandcastle/blob/main/docs/guide/sandbox-providers.md
