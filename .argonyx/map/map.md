# Map: Argonyx on Node/TypeScript and the Pi SDK

## Destination

An ordered set of buildable specs in `.argonyx/spec/`. The MVP specs come first. Stage 3 and Stage 4 specs are charted only after the MVP runs, so the MVP can be used to build them. Each spec is buildable by a mid-tier agent with no open decisions. Each spec is mirrored by a GitHub issue in the problem space (problem, context, scope, binding constraints, and acceptance criteria in the Kairon-derived structure; the design lives in the spec file), tagged with an `epic:` label and grouped on one GitHub Projects board per epic (MVP, Stage 3, Stage 4).

## Notes

Domain: a workflow harness with a rich TUI, built on the Pi SDK. Stages 3 and 4 in `docs/maturity-model/` are the north star and binding. Stage 5 is aspirational only.

Ordering principle: get something working (monitor GitHub, create issues, build issues into PRs), then get it right (all Stage 3, then all Stage 4). Decided with the owner: the Stage 3 and Stage 4 fog is held until the MVP is running, and the MVP then helps build the Stage 3 and 4 PRs. The MVP must not preclude them: the schema and definition format already carry the fields they need. The rich TUI comes after Stage 3. Stage work outranks UI polish.

Settled at charting:

- Application shape: standalone Node/TS app embedding Pi through its SDK, drawing its own TUI with Pi's TUI components.
- Pi is the only runtime abstraction. Pi providers are the extension point; there is no Argonyx Harness interface. CLI-backed providers (for example the claude-cli extension) remain non-certifying per the Stage 5 ruling in `docs/maturity-model/README.md`.
- Kairon (`github.com/jbrinkman/kairon`) is a read-only reference. Nothing is ported line by line and Kairon is not used to build Argonyx. It depends on Kiro, which is not a long-term tool for this project.
- Rich logging goes to SQLite from day one (may move to a more robust database later). Where a provider reports no token or cost data, Argonyx always records an estimate, flags it as an estimate, and documents the estimation methodology.
- The map is local (`.argonyx/map/`), committed. GitHub holds only the public problem-space record and Projects boards.
- The old specs are archived in `.argonyx/spec/archive/`. New specs restart at `vibe-01`.

Ticket files live in `tickets/`. Types: `research` (AFK), `grilling` (HITL), `prototype` (HITL), `task`. A ticket is on the frontier when its status is `open`, it has no claim, and every ticket in `Blocked by` is `closed`.

## Stage 3 eval effort (added 2026-12-16)

The MVP now runs, so the held Stage 3 fog (eval framework, evidence workflow) is charted here. Tickets for this effort are listed in its frontier below; their decisions are added to Decisions so far as they close.

### Destination

An ordered set of buildable `epic:stage-3` specs in `.argonyx/spec/`, built by Argonyx itself. Once built, every Stage 3 checkbox, plus the eval-adjacent Stage 4 items, has evidence that can be checked from the database for every built-in agent and skill. This effort plans and builds nothing.

### Notes

- Binding: `docs/maturity-model/stage-3.md`, and the Stage 4 criteria named under Scope. Stage 5 stays aspirational.
- Scope, settled with the owner: the framework works for any agent or skill. Shipped evals and prompt rework cover the built-in library's agents and skills. Stage 4 items are in scope when they touch eval code: 1.3 and 1.4 (quality on real work, no manual correction), 2.1 (adversarial review agents), 3.2 (tested punch-out bypass), 4 (end-to-end success rate and trend), 5.3 and 5.4 (per-step model and cost, including eval calls).
- Evals are database-first, like observability. Eval runs, per-check results and iterations are rows, and every report is a query. Iteration numbers are generated from the database; only hypothesis, change and reasoning are authored, in `evals/iterations/*.md` files that reference run ids.
- Evals run on Pi only, on a mid-tier tier, and record tier and model for every call. No model-restriction code; "mid-tier or lower" is checked afterwards from the records.
- Vocabulary (Eval, Rubric, Criterion, Case, Check, Eval run, Iteration) is in `GLOSSARY.md`. A Check is not a Gate or a Guard.
- Owner preference (2026-12-16): lean heavily on the Kairon eval framework, especially its rubric and test case formats and its check vocabulary, as the starting point. Argonyx stays open to evolving and refining them, and the tickets argue each change, but the default is to carry Kairon's design over onto Pi and the database, not to start fresh. Kairon source: `~/projects/kairon` (`docs/evaluation.md`, `internal/eval`, `internal/checks`), read-only.
- Kairon concepts (`kairon-concepts-to-carry.findings.md`) are inputs, not decisions. Research output is a local `.argonyx/research/<ticket>.findings.md`; nothing is pushed.
- Related, already open: issue 55 (sandbox the execution of agent tools and gates).

### Frontier

Open tickets are the files in `tickets/` with `Status: open` for this effort: punch-out-bypass-evals, adversarial-review-agents. Also open, and not part of the eval effort: database-backup-and-restore (snapshots, retention and restore for the global SQLite store; raised 2026-12-20, because eval evidence and iterations live only in the database), and core-api-and-client-boundary (how the core stays separate from the CLI, TUI and GUI, and which deployment shapes, including a container or the cloud, stay open). It blocks nothing; eval-runner closed with the rule that the runner is a core module with a progress-event sink.

### Not yet specified (Stage 3)

- Per-agent eval and prompt-rework specs for each built-in agent and skill (rubric, cases, load-bearing mapping, at least two documented iterations each).
- When evals run (on definition change, nightly, on demand) and what a stale or failing eval status does. The MVP blocks nothing.
- The cost and time budget for eval runs.
- An env option on `runAgent` so an agent's `bash` can be scrubbed of credentials, and how it relates to the sandbox in issue 55 (from eval-runner).
- The `eval-judge` agent and its deterministic eval (known-answer cases), the load-error rule forbidding `judge` checks in its rubric, the `status_hash` inclusion, the 32 KiB and 128 KiB caps and the nonce fencing (from eval-judge-design).
- The eval host agent: its minimal prompt, its small eval, its `{ answer: string }` result schema (from eval-runner), and the skill definition's declared-tools field (from eval-data-model).
- Migrating the eval file layout: `rubric.md` to `rubric.yaml` in the hash code, `docs/definitions.md` and tests, and rewriting the built-in architect eval (from rubric-case-and-check-format).
- The prompt audit and ablation implementation: `eval_audits`, `eval_ablation_sessions`, `load-bearing.yaml`, the variant skill-list override on the runner, the ablation noise constants (provisional until real runs), and a mapping for the built-in architect (from prompt-structure-audit).
- The reports and CLI implementation: the `eval_reviews` table, the verdict and status views, the `report`, `trend` and iteration `--json` schemas, the exit-code rule, `report --check`, and the `eval_status` snapshot at admission (from eval-reports-and-verdicts).
- The production quality section and verdict command (from production-quality-signal): the per-agent report section and `--json` shape, the derivation of first-pass acceptance and attribution from `steps`, `step_events`, `guard_results` and plan rounds, the resolution rate for intake and the architect, the per-job breakdown, the `eval does not predict production` flag, the 30-step window and 10-step minimum constants, the CLI command that writes the human `verdict` run event, and (later) measuring human edits after delivery through a `CodeHost` read.
- The end-to-end success rate query and report section: the cause-class table, the sliding series, the `quality.window` and `quality.min_runs` settings, the command and `--json` shape, and whether they share a setting with the production quality window (from end-to-end-success-rate).
- The final spec breakdown and ordering for `epic:stage-3`.

## Decisions so far

<!-- one line per closed ticket: [title](tickets/file.md): gist -->

- [Pi SDK capability check](tickets/pi-sdk-capability-check.md): the SDK supports embedding, tool restriction, extensions and providers, and standalone pi-tui; Pi records per-message tokens and cost with a provider-reported flag; parallel in-process sessions are unverified.
- [Observability and audit schema (SQLite)](tickets/observability-and-audit-schema.md): run, step, LLM call hierarchy in `node:sqlite`; transcript and payloads in the DB; every cost flagged billed, notional, or estimated with a documented method; insert-only tables; per-run `project_id`; DB never committed. Amended for provider-based runs: `paused` and terminal `interrupted` states, one active run per issue, intent rows for external writes, resume and reject events with actor, and definition provenance and eval status on each run.
- [Project model](tickets/project-model.md): standalone multi-project app from day one; project is a repo with a generated `project_id`; private config repo holds the shared library and settings, with local paths kept outside it; one global SQLite DB; work in worktrees under `<repo>/.argonyx/worktrees`; definitions read from the run's worktree; no credentials stored by default (the `gh` provider delegates auth to `gh`; unauthenticated providers preferred), with issue-source and code-host blocks per project; evals live with each definition and pass status follows a content hash; nothing blocks runs in the MVP.
- [Kairon concepts to carry](tickets/kairon-concepts-to-carry.md): findings are inputs for discussion, not decisions. Worth considering: static prompt audit, deterministic-first evals with a fail-closed judge, pure between-step guards, a two-tier failure contract, fresh `gh` reads before spawn. Gaps to design fresh: workflow success rate, tested punch-out bypass, adversarial review, production per-step cost. Nine open questions handed to other tickets.
- [What survives from archived vibe-01](tickets/what-survives-from-archived-vibe-01.md): Harness interface, adapter matrix, Go MCP server, and credential references dropped. Surviving: profile as a tier-to-model map over Pi models, tiers with explicit override, no model restrictions, explicit per-agent tool allowlists, small validated result envelopes, sequential steps per run. The delegate-only orchestrator also survived here but was later dropped: the engine runs the workflow deterministically with engine-run guards, enforced transitions, and engine-decided completion (see Workflow and agent definition format). Pi concurrency is verified for in-process sessions (see Argonyx subagent capability).
- [Workflow and agent definition format](tickets/workflow-and-agent-definition-format.md): definitions are Markdown or YAML data in directories with evals beside them, hashed two ways (`content_hash` for audit identity, `status_hash` for change detection). No LLM orchestrator: the engine runs an ordered workflow (`if`, bounded `loop`, `punch_out`, `plan`, `execute_plan`) deterministically, driven by an architect-authored plan over an expandable agent catalog. Plans carry no commands; each project defines its own gates in settings read from the default branch. Guards are built-in, command, or agent; custom modules from outside Argonyx are a future addition. Amended for provider-based tracker writes: plans may carry validated `follow_ups` created unadmitted, punch-outs resume by removing the `needs-human` marker, routing is ordered first-match, and a lost run is re-admitted as a new run.
- [Node/TS stack and repo layout](tickets/node-ts-stack-and-repo-layout.md): Node 26 base (subagents package keeps Pi's 22.19 floor), pnpm workspace with `packages/argonyx` and `packages/subagents`, strict ESM TypeScript, Vitest, Biome, pino, Husky plus CI-enforced Conventional Commits, GitHub Actions matrix, run from a clone. Definitions resolve from project, user library, and a built-in library shipped with the version; `argonyx update` stops on a running instance and does pull, install, build; settings stay additive. AGENTS.md replacement drafted for review.
- [GitHub integration shape](tickets/github-integration-shape.md): GitHub is the first implementation of two provider interfaces, `IssueSource` and `CodeHost`, speaking abstract markers; the file-based local provider is the second planned implementation, Jira a later stress test; no credentials by default. One trigger label plus running, needs-human, failed, and done modifiers, projected from SQLite state. Polling only. The planner writes only through audited engine actions (comments, unadmitted follow-ups). Human approve is removing `needs-human`, reject is removing the trigger. One active run per issue, recovery and resume and new run defined separately, idempotent writes through intent rows, ordered first-match routing.
- [Argonyx subagent capability](tickets/argonyx-subagent-capability.md): `packages/subagents` is built from scratch on the Pi SDK, in-process, with no code copied from pi-subagents or Pi's example. Isolation from the machine's Pi setup is verified by running (a fixed locked loader, exact tool allowlists, only the worktree's AGENTS.md). Concurrent sessions and per-session abort work. API is one `runAgent(spec, hooks, signal)` with injected hooks and a `submit_result` tool for the validated envelope. No mid-run crash recovery: a lost run is closed `interrupted`, its worktree discarded, and re-admitted as a new run, capped at 3 consecutive interruptions.
- [Issue mirroring convention and Projects board layout](tickets/issue-mirroring-and-projects-layout.md): mirroring is `gh`-specific repo process. `issue-<alias>-<n>-<slug>` specs come from an issue; `vibe-<alias>-<nn>-<slug>` specs come from any other process, with the issue created afterward. A spec points to its issue, never the reverse (vibe issues are the one exception). Issues follow the Kairon-derived problem-space structure, with binding client constraints allowed, and a strict `Dependencies:` line that admission honors with per-issue backoff. Epics are `epic:<name>` labels, one board per epic with label auto-add; no sub-issues.
- [MVP scope and spec breakdown](tickets/mvp-scope-and-spec-breakdown.md): the MVP is sixteen `vibe-arg-<nn>` specs in dependency order (scaffolding, subagents runner, observability store, definitions, provider interfaces, file provider, `gh` provider, settings and registry, engine core, guards and gates, plan step, execute plan, run lifecycle, watcher and admission, delivery actions, built-in library). Self-hosting starts after the last one; the first fifteen are built by hand. Node floor 24 (pin 26). Spikes sit in the first task of the spec that needs them, each with a written fallback. The built-in library is four agents and one workflow with no evals. Each spec names the stage criteria it advances; the MVP leaves evals, adversarial review, tested bypass, and the trended end-to-end number to the held Stage 3 and 4 work.
- [Adopt or build: existing eval frameworks versus our own](tickets/eval-framework-adopt-or-build.md): research recommends building a thin eval runner on `runAgent` that writes to our SQLite store and borrowing ideas from Promptfoo and vitest-evals; no candidate stores results in our DB or supplies the audit, ablation or iteration verification. Inputs, not a decision.

- [Eval data model in the database](tickets/eval-data-model.md): separate `eval_calls` and `eval_tool_calls` (same cost columns, plus role and tier) with a UNION view for per-step cost; one eval run per definition keyed by `(kind, name, status_hash)`, `project_id` only for project-layer definitions; one case result per case and repeat, `errored` never scored 0, only complete `full` runs give a status or iteration evidence; status is a view that falls back to `never_evaluated` on any hash change; variants and iteration registration rows; skills are evaluated on a built-in tool-less eval host that receives only the skill's declared tools.
- [Rubric and case format, the check vocabulary, and scoring semantics](tickets/rubric-case-and-check-format.md): pure YAML (`rubric.yaml`, `cases/<name>.yaml`, fixtures under `cases/`); checks-only, pooled score against 95 with an always-on per-criterion floor of 80 and rubric-set repeats (default 3); criteria carry a closed `dimension` and at least 3 must be distinct; agent-caused endings score 0, provider errors are `errored`; Kairon's checks plus `result_field`, `tool_called` and `tool_not_called`; skills declare tools in `allowed-tools`. Renames `rubric.md` to `rubric.yaml` in `docs/definitions.md` and the hash code.
- [Eval runner: running a definition headless on Pi](tickets/eval-runner.md): a core module with injected dependencies, a typed entry point and a progress-event sink, never printing; a fresh temp workspace per case and repeat with a Git-interface baseline commit; exactly the declared tools plus a file-tool path check, `bash` an accepted documented risk until issue 55; tier is the lower of declared and `mid`, recorded; variants are replacement prompt text; repeats default 3, concurrency 2, Kairon's filter grammar without numeric operators; 10-minute case limit; `output_*` reads `finalText`; one retry of provider errors, no resume; a `Judge` interface left to judge-design.

- [Judge design: pinned model, fail-closed, and trusting the judge](tickets/eval-judge-design.md): the judge is a built-in tool-less `eval-judge` agent on a fixed `mid` tier, with a visible prompt and an eval of deterministic known-answer Checks only (enforced at load); fail closed through a `submit_result` envelope and nonce-fenced untrusted input; pinning is a recorded model checked per call; `status_hash` includes the judge's; no mandated deterministic Check per criterion, and substantiveness is shown by Red/Green iteration evidence.

- [Prompt structure audit: RTCC, load-bearing mapping and ablation](tickets/prompt-structure-audit.md): a static audit (no model call) checks the four RTCC headings case-insensitively, counts Markdown blocks as instructions, verifies a hand-written `load-bearing.yaml` at 90% (agents audited as a closure, each skill one block), rejects duplicates and identical Check sets, and records `eval_audits` rows. Ablation is on-demand supporting evidence: leave-one-out per block or skill, 5 repeats, per tier and model, verdicts such as `no measured effect` computed from rows and never called dead weight.
- [Iteration evidence and EDD (red, green, refactor)](tickets/iteration-evidence-and-edd.md): iterations are database rows only (no iteration files), opened before the result run and closed after it; change type is derived from hashes; phases red, green and refactor with verified targets and a required cycle; strict chain, timestamps and a currency flag; prose guarded by run-id and percentage checks and labeled unverified; forks follow lineage by lookup.

- [Reports and verdicts: the per-checkbox Stage 3 report and the CLI](tickets/eval-reports-and-verdicts.md): 13 verdicts per definition (`met`, `not met`, `stale`, `no evidence`, `needs review`) computed at report time from rows; person-only sign-offs in `eval_reviews` for the judgment checkboxes; the stored `eval_status` stays passing, failing or never evaluated; one `argonyx eval` group with `--json`, exit codes 0, 1 and 2, `report --check` as the opt-in gate, a trend view that never merges tiers; `validate` stays offline.
- [Production quality signal](tickets/production-quality-signal.md): per agent step keyed by `(agent, content_hash)`, computed at report time. First-pass acceptance at or above 95% (guards pass on the first attempt, result `status` never decides) and correction rate at or below 5% (rejected punch-outs and `needed_rework` verdicts), never blended with the eval score, over the last 30 steps with a minimum of 10 pooled across runs; resolution rate for intake and the architect, per-job rates for the validator, and an `eval does not predict production` flag.

- [End-to-end success rate and its trend](tickets/end-to-end-success-rate.md): per finished run, `success / (success + failed)`; cancelled and interrupted excluded, pre-workflow failures counted; success split into automated and with-punch-out; failure breakdown by cause class; last 30 runs, minimum 10, both configurable (`quality.window`, `quality.min_runs`, project override); per project and workflow, never merged; trend is a sliding point per run, no label; a query over run tables, shown by the report CLI.

## Not yet specified

Held until the MVP runs (decided with the owner; the MVP is used to build these):

- Stage 4 guardrails: adversarial review agents, hooks, sentinel files, positioned between steps.
- Stage 4 punch-outs and actively tested bypass attempts, including separating "fail workflow" from "punch to human".
- The rich TUI: views, navigation, how it reads the observability store.

Next work for the MVP (no decision left open):

- The sixteen specs are written as drafts in `.argonyx/spec/` (index and review notes in `.argonyx/spec/README.md`). Next: owner review, then mirror each as an issue (spec first, issue afterward, `epic:mvp`, no `argonyx` label), fill each spec's `Issue:` header, and commit.
- Manual setup once specs exist: the `epic:` and `argonyx` labels, one Projects board per epic with label auto-add, and the `gh` `project` token scopes.

## Out of scope

- Building anything. This map produces specs only.
- Using Kairon at runtime or as a build engine.
- An Argonyx-owned Harness interface or per-harness adapter specs. (The `IssueSource` and `CodeHost` provider interfaces are in scope; Jira and Octokit implementations are not.)
- Stage 5 items (dispatch-only coordinator, multi-workflow scoping). Aspirational; may be noted in specs but never block them.
- Stage 3 effort: hooks and sentinel files, guardrail placement between steps, how workflow definitions declare human decision points, and workflow documentation (Stage 4 guard and workflow code, charted separately); the rich TUI; certification packaging.
