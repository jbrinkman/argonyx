# MVP scope and spec breakdown

Type: grilling (HITL)
Status: closed
Claimed by: grilling session (live with owner)
Blocked by: none

## Question

What exactly is in the MVP, and how is it sliced into an ordered set of `vibe-arg-<nn>` specs, each buildable by a mid-tier agent with no open decisions?

Settled inputs: every closed ticket on this map. The MVP goal is the loop "monitor GitHub, plan an issue, build it in a worktree, open a PR", running across multiple projects, so it can then build the Stage 3 and Stage 4 work itself.

Decide:

1. **MVP boundary.** What is in and what waits, using each ticket's own MVP and Later lists. Name what the first self-hosted run (Argonyx building an Argonyx issue) needs at minimum, and what can be done by hand until later.
2. **Spec slices and order.** Dependency order, sized for one agent session each. Candidates: project scaffolding (workspace, tooling, replacing the Go skeleton and applying the AGENTS.md draft), observability schema and repository layer, the subagents runner, the definition loader and validator, the workflow engine core, the `IssueSource` and `CodeHost` interface spec with shared contract tests, the `gh` implementation, the local file implementation, the project registry and CLI, the watcher and admission, and delivery. Confirm, merge, or split.
3. **Interface specs.** Per `AGENTS.md`, the interface spec names its planned implementations and contract tests, and each implementation gets its own spec.
4. **Spikes.** Where the open spikes land (Node 22.19, `node:sqlite` on 22.19, Pi `bash` deadline, a real provider extension through `extensionFactories`).
5. **Self-hosting cut line.** The earliest spec after which Argonyx can run on its own repo, and what a human still does manually until then (labels, boards, token scopes).
6. **Built-in library.** Which built-in agents and workflows the MVP ships (for example architect, builder, validator, and the default `issue-to-pr` workflow), and whether each is its own spec.
7. **Stage criteria.** Which Stage 3 and 4 criteria each MVP spec advances, and which none do (enabling work).

## Working notes (decisions so far; the Resolution, when written, supersedes anything that differs)

1. **Cut line.** Self-hosting starts after the last spec in the list below, the built-in library and `issue-to-pr` workflow. The file provider (06) is built before the `gh` provider (07), and both before the cut. Deferred past the cut and done manually until then: `fork`, `project move`, `project remove`, and `argonyx update` (a plain `git pull`, `pnpm install`, `pnpm build` does the same).
2. **Sixteen specs, in dependency order.** 01 Scaffolding. 02 Subagents runner. 03 Observability store. 04 Definitions. 05 Provider interfaces with shared contract tests. 06 Local file provider. 07 `gh` provider. 08 Settings and registry. 09 Engine core. 10 Guards and gates. 11 Plan step. 12 Execute plan. 13 Run lifecycle. 14 Watcher and admission. 15 Delivery actions. 16 Built-in library. Names are `vibe-arg-<nn>-<slug>.md`. Sizing is a judgment call; a builder who finds a spec too large reports it and the spec is split then.
3. **Node floor.** 24 for both packages, development pin 26, CI matrix 24 and 26. Recorded in the stack ticket amendment.
4. **Spikes (pending owner confirmation except the Node row).** `node:sqlite` on Node 24 in spec 03's first task (fallback: `better-sqlite3` behind the repository layer). Pi `bash` runtime deadline in spec 02's first task (fallback: a package-owned `bash` wrapper enforcing `toolTimeoutMs`). A real provider extension loading through `extensionFactories` as an environment-gated test in spec 02, reported and not worked around if it fails. The Node CI matrix is part of spec 01.

## Resolution

Closed. Decided live with the owner. This supersedes the Working notes above where they differ. The MVP is sixteen specs, `vibe-arg-<nn>-<slug>.md`, built in this order. Each spec is one agent session; sizing is a judgment call, and a builder who finds a spec too large reports it and the spec is split then.

| # | Spec | Contents | Advances |
|---|---|---|---|
| 01 | Scaffolding | pnpm workspace, tooling, CI matrix (Node 24 and 26, three OSes), commit rules, `CONTRIBUTING.md`, remove the Go skeleton, apply the `AGENTS.md` draft | none (enabling) |
| 02 | Subagents runner | `packages/subagents`, the fixed isolation lock, `submit_result`, hooks, fake-provider test harness | S4.5 |
| 03 | Observability store | `node:sqlite`, migrations, repository layer, redaction, payloads, insert-only triggers, all amendments | S4.5, S4.4 |
| 04 | Definitions | typed schemas, layered loader (project, user library, built-in), content and status hashes, `forked_from` field | S4.1; enabling for S3.3 |
| 05 | Provider interfaces | `IssueSource`, `CodeHost`, shared contract tests; names the planned implementations (06, 07; a remote tracker such as Jira later) | none (enabling) |
| 06 | Local file provider | file `IssueSource` and local `CodeHost`, passing the contract tests | none (enabling) |
| 07 | `gh` provider | `gh` `IssueSource` and `CodeHost`, passing the same tests | none (enabling) |
| 08 | Settings and registry | additive settings, default-branch reads, config repo, `paths.json`, alias, `init`, `project add` and `list`, provider preflight | none (enabling) |
| 09 | Engine core | ordered steps, agent step, `if`, `loop`, `punch_out`, limits, step recording | S4.1, S4.3, S4.5 |
| 10 | Guards and gates | built-in and command guards, gate runner, restricted environment, worktree-unchanged check | S4.2, S4.3 |
| 11 | Plan step | plan schema, plan rules, scope coverage, `follow_ups`, `issue_body` guard | S4.1, S4.2 |
| 12 | Execute plan | task ordering, per-agent policies, review loop, replan | S4.1, S4.2 |
| 13 | Run lifecycle | worktrees, one active run per issue, intent rows, `interrupted` sweep, concurrency caps, cancellation | S4.5, S4.3 |
| 14 | Watcher and admission | polling, backoff, dependencies, routing, markers, resume and reject | S4.3, S4.4 |
| 15 | Delivery actions | commit, push, open PR through `CodeHost`, `create_issues`, comments | none (enabling) |
| 16 | Built-in library | `architect`, `builder`, `validator`, `documenter`, and the `issue-to-pr` workflow, no evals | S3.1, S4.1 |

1. **Cut line.** Self-hosting starts after spec 16. The file provider (06) is built before the `gh` provider (07), and both before the cut, because the file provider is small, offline, and checks the interface cheaply before `gh` fixes its shape. Specs 01 to 16 are built by hand by a coding agent under `AGENTS.md`, one PR per spec with `Closes #<n>`. After the cut, Argonyx builds its own issues.
2. **Deferred past the cut and done manually until then:** `fork`, `project move`, `project remove`, and `argonyx update` (a plain `git pull`, `pnpm install`, `pnpm build`).
3. **Node floor.** 24 for both packages, development pin 26, CI on 24 and 26 (stack ticket amendment). The Node 22.19 spike is gone.
4. **Spikes.** The Node CI matrix is part of spec 01. `node:sqlite` on Node 24 is spec 03's first task (fallback: `better-sqlite3` behind the repository layer). The Pi `bash` runtime deadline is spec 02's first task (fallback: a package-owned `bash` wrapper enforcing `toolTimeoutMs`). A real provider extension loading through `extensionFactories` is an environment-gated test in spec 02, reported and not worked around if it fails. Each fallback is written into its spec so a builder never decides the replacement.
5. **Built-in library (spec 16).** Four agents and one workflow, shipped and versioned together as one spec. `architect` is the planner and is not plannable. `builder` implements a task, and the QA loop reuses it with the validation feedback, so there is no separate fixer. `validator` checks acceptance criteria and scope and is the plan reviewer. `documenter` updates docs and is left out of plans that need none. The workflow is `issue-to-pr`. No evals ship, so every early run records "never evaluated" and is flagged, which blocks nothing (Project model decision 11). A spec-only skeleton waits until it is needed.
6. **Interfaces.** Spec 05 names the `gh` and file providers as its planned implementations (06 and 07), with a remote tracker such as Jira as a later stress test, and defines the shared contract tests. The interface stays provisional until the second implementation (06) passes them. If it needs a change, amend spec 05 first, then update the implementations.
7. **Stage criteria.** Mapped per spec in the table. No spec claims a criterion it does not meet. The MVP does not touch S3.2 (evaluation) and S3.3 (iteration), S4.2's adversarial review agents, hooks and sentinel files, S4.3's tested bypass, S4.4's trended end-to-end number, or the S3.1 load-bearing mapping. These are the held fog.

## What remains for the MVP

No decision is open. The next work is writing the sixteen specs, drawing each one's decisions from the closed tickets so a builder never needs the map, then mirroring each as an issue (spec first, issue afterward, `epic:mvp`, no `argonyx` label) and doing the manual setup: the `epic:` and `argonyx` labels, one board per epic with label auto-add, and the `gh` `project` token scopes. The `.argonyx/` directory is still uncommitted.

**Correction (from spec review).** The spec 10 row above says "restricted environment"; gates now run in the user's normal environment (see the amendment in the workflow and agent definition format ticket).

**Correction (from spec review).** The built-in library (spec 16) has five agents, not four: an `intake` agent standardizes human-written issues before planning.
