# Adopt or build: existing eval frameworks versus our own

Ticket: `.argonyx/map/tickets/eval-framework-adopt-or-build.md`
Researched: 2026-12-16. Sources are each project's own repository (read through the GitHub API at the default branch), its official docs site, and Argonyx's own files. Nothing was installed or run. Items I could not verify are marked **UNVERIFIED**.

`spike-01-eval-framework-comparison.md` in this folder compares Go libraries and a Kairon extraction. It does not cover TypeScript or Node candidates, so this file does not repeat it. Its evidence table (E1 to E13, A1 to A5) is used below as the yardstick.

## Recommendation in one paragraph

**Build the eval runner ourselves, thin, on `runAgent`, and write every result to our SQLite store. Borrow ideas, not code, from Promptfoo and vitest-evals.** No candidate stores results in our database keyed by definition identity and `status_hash`, and none provides the Stage 3 evidence machinery (instruction-to-criterion mapping, ablation, iteration-log verification). That machinery is the bulk of the work whichever framework carries the execution. Adopting Promptfoo would add a second store, a second config schema, a second judge path, and a large dependency tree (73 dependencies plus 21 optional) to do the one thing we need little help with: calling `runAgent` N times and applying checks. The one candidate whose design is close to ours is vitest-evals, and Pi's own repo uses it to eval a real Pi coding-agent session. Treat it as the reference design for the harness and judge shapes.

## What we need (from our own documents)

- Stage 3 (`docs/maturity-model/stage-3.md`): at least 3 distinct criteria, substantive checks, 95%+ achievable, mid-tier models or lower, clear thresholds, at least 2 documented iterations with baseline, hypothesis, change, result and reasoning, EDD red/green/refactor, and at least 90% load-bearing instructions with no dead weight.
- `AGENTS.md`: one global SQLite store, event and step tables insert-only, `project_id` on every run, Pi as the only runtime abstraction, evals beside the definition with results in the DB keyed by definition identity and hash, hermetic unit tests with fakes, `packages/subagents` free of `packages/argonyx` imports.
- `GLOSSARY.md` vocabulary: Eval, Rubric, Criterion, Case, Check, Eval run, Iteration.
- `docs/definitions.md`: `evals/` holds `rubric.md`, `cases/`, `iterations/`. `status_hash` covers `evals/rubric.md` and `evals/cases/**`, so pass status is invalidated when rubric or cases change.
- Prior design to compare against: Kairon (`kairon-concepts-to-carry.findings.md`, section 1): rubric and case YAML, 14 check types, deterministic-first with a fail-closed yes/no judge, a score that counts failed measurements as 0, `--repeat` with a verdict on the mean, per-run provenance, a static audit, and a `verify-log` that ties iteration logs to recorded runs.
- User decisions this session: Stage 4 evals stay in scope; eval data is recorded in the database like observability data, and reports are generated from it; "check" stays as the eval term; ablation is used to aid dead-weight detection.

## Pi and Argonyx facts that matter

| Fact | Source | Status |
|---|---|---|
| `runAgent(spec, hooks, options)` runs one in-memory Pi session. `AgentRunSpec` carries `promptAppend`, `tools`, `skills`, `model`, `thinking`, `task`, `resultSchema`, `limits`. It returns `completed`, `invalid_result`, `aborted`/`timeout` or `error`, each with `UsageTotals` and `finalText`. | `packages/subagents/src/types.ts`, `runner.ts` | Verified |
| `RunHooks.onEvent` gets raw Pi session events, `onUsage` fires once per assistant message with provider, model, input, output, cache read and write tokens, `cost`, and `costFromProvider`. `beforeToolCall` can deny a call. | `packages/subagents/src/types.ts` | Verified |
| Per-message token and cost reporting exists in Pi. `usage.cost.totalFromProvider` is true when `cost.total` is a billed figure from the provider and false when it is estimated from catalog rates. | `earendil-works/pi` `packages/ai/README.md` | Verified |
| Argonyx already normalizes usage into `token_source` (`provider_reported`, `estimated`, `unknown`) and `cost_basis` (`billed`, `notional`, `estimated`), with an insert-only versioned `pricing` table. Providers that cost nothing never record `billed`. | `docs/observability/estimation.md` | Verified |
| The `prompt` of a run is `promptAppend`, appended to Pi's base system prompt. So an ablation variant of an agent's instructions is just a different `promptAppend` string. | `types.ts` | Verified |
| Pi's catalog has built-in providers including Anthropic, OpenAI, Google, Bedrock, Azure, Mistral, DeepSeek and others, so mid-tier models are reachable. Argonyx imposes no model restriction; tiers map to `provider/model` through a profile. | `packages/ai/README.md`, `packages/ai/catalog/providers/`; `docs/configuration.md` | Verified that providers exist. **UNVERIFIED** which exact mid-tier model ids are in the catalog today. I did not open the generated model data. |
| Rough time and cost per case | none | **UNVERIFIED.** No source gives this. It depends on the agent's tool use and model. It must be measured from our own first eval runs. Pi's evals README says only that one repetition cannot establish stability. |
| Pi's own repo evals its coding agent with vitest-evals: `packages/evals` has a `harness.ts` that builds an `AgentSession` through `createAgentSessionFromServices`, maps `session.messages` to transcript events and a `UsageSummary`, and a runner that plans `(case, variant, repetition)` tasks, runs each in a fresh container, and writes `observations.jsonl` and Vitest JSON. | `earendil-works/pi` `packages/evals/README.md`, `src/harness.ts`, `src/plan.ts` | Verified. That package is `private: true` in its manifest, so it is reference code, not a dependency. |

## Candidates

License column is read from each repository's `LICENSE` or package manifest. Only MIT, Apache-2.0, BSD and ISC are acceptable.

| Candidate | License | Verdict | One-line reason |
|---|---|---|---|
| Promptfoo | MIT (verified: repo and `package.json`) | Borrow ideas | Capable, but its own store, its own judge path, and heavy; does not give us Stage 3 evidence tooling |
| vitest-evals (`getsentry`) | Apache-2.0 (verified: both package manifests) | Borrow ideas; closest design | Harness-first, JSON-serializable normalized runs, Pi harness exists; runs under Vitest, not our store |
| Autoevals (Braintrust) | MIT (verified) | Borrow ideas (judge prompt templates only) | A library of scorers, not a runner; defaults to OpenAI and the Braintrust gateway |
| OpenEvals (LangChain) | MIT (verified) | Drop | Scorer helpers tied to LangChain packages; nothing a runner needs |
| `@mastra/evals` | Apache-2.0 for the package (verified in its manifest); repo root is "NOASSERTION" because of `ee/` carve-outs | Drop | Scorers that require `@mastra/core` as a peer; ties us to another agent framework |
| Evalite (`mattpocock`) | MIT (verified) | Drop | Archived 2026-11-09 and marked "no longer maintained" in its README |
| Langfuse | MIT outside `ee/` directories (verified in `LICENSE`) | Drop | A server platform with its own store; also the replacement Evalite points to |
| Inspect AI, DeepEval | MIT, Apache-2.0 | Out of scope | Python, not TypeScript or Node. Listed only so the search is on record. |

### 1. Promptfoo

- **License and health.** MIT. Version 0.128.0, released 2026-12-13, last push 2026-12-16, about 28.5k stars. Requires Node `^22.22.2 || ^24.15.0 || >=26`. The README states "Promptfoo is now part of OpenAI. Promptfoo remains open source and MIT licensed." The company update post linked from the README was not read. **UNVERIFIED:** any change in governance or roadmap that follows from that.
- **Footprint.** `package.json` lists 73 dependencies and 21 optional dependencies, including `@libsql/client` and `drizzle-orm` for its own store.
- **Driving a Pi session.** Yes, with custom code. A custom provider is a JS or TS class with `id()` and `callApi(prompt, context, options)` that returns `output`, `tokenUsage`, `cost`, `metadata` and `error`. `callApi` could call `runAgent` and return `finalText` or the envelope. The docs page does not describe agent loops; it says custom providers can "integrate with any API or service". The node package also takes a plain function as a provider.
- **Writing to our SQLite store.** Not natively. Results go to Promptfoo's own database (`promptfoo.db` under its config directory, relocated by `PROMPTFOO_CONFIG_DIR`; `--write` can be turned off per the configuration reference). The node `evaluate()` returns a summary (`results`, `stats`, `tokenUsage`) that we could insert ourselves, and extension hooks `afterEach` and `afterAll` receive results for side effects. So we would write to our DB from a hook or from the return value. The result would be two stores unless we disable Promptfoo's. The `afterEach` hook cannot override `success`, `score` or `response.output`.
- **Rubrics, criteria, checks.** Deterministic assertions are many (`contains`, `regex`, `javascript`, `is-json`, `not-` prefixes, tool-call and trace checks). Each assertion has a `weight`; the test score is the weighted average. `metric` tags group assertions into a named score, which can stand in for a criterion. `assert-set` with a `threshold` groups checks. Per-test `threshold` exists. There is no rubric schema: a criterion is a convention over `metric` tags. Our rule "a check belongs to exactly one criterion" and "two variations of one test count as one" would be ours to enforce.
- **Judge.** `llm-rubric` asks a grader for JSON with `reason`, `score` and `pass`. The grader provider can be overridden per assertion (`assertion.provider`), so a custom provider backed by Pi could be the judge. `rubricPrompt` can be overridden. There is no built-in yes/no mode. Scoring detail that conflicts with fail-closed: "If `pass` is omitted, a score above zero passes unless a threshold is set." Kairon's rule is that a failed or unparseable judge counts as 0, so we would have to wrap it.
- **Repeat runs.** `evaluateOptions.repeat` ("Number of times to run each test case. Defaults to 1"). Mean-based verdicts and min/max per repeat would be ours.
- **Prompt variants.** Good. `prompts` takes multiple entries, each with `id`, `label`, `raw` or `function`; a function can return `{prompt, config}`; providers can select prompts by label. Variants are run against the same test cases. The configuration page does not describe the comparison layout, so the side-by-side matrix is **UNVERIFIED** from the pages I read. For ablation we would generate one prompt per removed instruction. For a Pi run the "prompt" is not the whole input: the variant maps to `promptAppend`, so a provider would have to read the variant text from `context.prompt` and place it in `promptAppend`.
- **Telemetry and updates.** It sends command and assertion-type events unless `PROMPTFOO_DISABLE_TELEMETRY=1`; it checks npm for updates unless `PROMPTFOO_DISABLE_UPDATE=1`. The docs say prompts, outputs, test cases, keys and full configs are not collected. Not a blocker, but an extra thing to switch off in an operator-facing tool.
- **Cost to keep in step.** High. Fast release cadence, large tree, its own config schema and DB migrations, and a second definition of "case", "check", "metric" that overlaps ours. Our `status_hash` depends on our own `rubric.md` and `cases/**`; a Promptfoo config would be a generated artifact we must keep in sync.
- **Fit with the Stage 3 text.** Stage 3 names Promptfoo configs as acceptable evaluation evidence. That is a permission, not a requirement.
- **Recommendation: borrow ideas.** Take: weights, named metrics, assert-sets with thresholds, `repeat`, labeled prompt variants run against shared cases, the `afterEach` hook shape. Do not adopt as the engine.

### 2. vitest-evals (`getsentry/vitest-evals`)

- **License and health.** Apache-2.0. v0.19.0 released 2026-12-01. Pre-1.0. Peer dependencies: `vitest >=5 <6` (we use `^5.1.2`, so compatible), optional `ai`, `zod`, `tinyrainbow`.
- **Design.** One explicit harness per suite (`describeEval`), a `run(input)` fixture that returns a normalized `HarnessRun` with a JSON-serializable `session.events` transcript (messages, `tool_call`, `tool_result`), `traces`, and a `UsageSummary` (tokens, USD cost, tool counts, retries, provider, model). Cost is omitted when unknown and zero only for known-free runs, which agrees with our `cost_basis` discipline. Judges are named objects with `assess(ctx)` and own their prompt and parsing; helper assertions include `toolCalls(result)`. `createHarness(...)` wraps any app entrypoint, so a harness over `runAgent` is a small adapter.
- **Pi.** `@vitest-evals/harness-pi-ai` exists (Apache-2.0, 0.19.0). It targets `@mariozechner/pi-agent-core` and `@mariozechner/pi-ai` (peer `>=0.67 <1`), which are the old package scope; Argonyx pins `@earendil-works/pi-*` 1.9.0 and Pi's own repo is now at 1.10.0. Whether the scopes are the same lineage is **UNVERIFIED**; the peer ranges would not resolve against our packages. It is built for `pi-agent-core` agents, not the coding-agent session `runAgent` drives. Pi's own `packages/evals/src/harness.ts` shows the shape needed for a coding-agent session, using `createHarness` and `normalizeHarnessRun`. That file is the better template, and it is a private package.
- **Writing to our SQLite store.** Not natively. Results leave through Vitest reporters and JSON (`task.meta` holds scores, harness runs, usage, tool calls). A custom Vitest reporter or Pi-style `observations.jsonl` importer could load them into SQLite. That puts Vitest between `runAgent` and our store.
- **Rubrics, cases, checks.** Cases are `it(...)` or `it.for(...)` tables; checks are Vitest assertions and judges; criteria are not modeled. Scoring thresholds are `judgeThreshold` and the GitHub action's `min-pass-rate`. A rubric with criteria and a per-criterion floor would be ours.
- **Judge.** `FactualityJudge`, `ToolCallJudge`, `StructuredOutputJudge`, custom `createJudge`. `piAiJudgeHarness` runs a judge through a Pi model. Yes/no fail-closed behavior is **UNVERIFIED**; Pi's own README says "Use `judgeThreshold: null` for comparative scoring. A low score is data, not an infrastructure failure."
- **Repeat runs and variants.** Not built into the library as I read it. Pi's repo does both outside the library, in its own runner (`plan.ts` expands `(case, variant, repetition)`; repetition order alternates to reduce order bias; blocked pairs withhold headline numbers rather than counting as zero). That runner is the most relevant prior art for ablation here. **UNVERIFIED:** whether vitest-evals itself has a repeat option beyond Vitest's own.
- **Fit with our rules.** Evals call real models, cost money, and are not hermetic. They must stay out of `pnpm check` and the unit test suite (`AGENTS.md`: unit tests are hermetic and fast, with no skipped or env-gated tests). Using Vitest as the eval runner blurs that line unless the eval config is a separate Vitest project run by its own command, as Pi's repo does. Our reporting would still read the DB, not Vitest JSON.
- **Recommendation: borrow ideas; closest design.** Take: harness-first model, a normalized JSON-serializable session as the stored record, judge as a named object owning its prompt, tool-call helper projections, usage and cost left unknown rather than zero, and Pi's runner rules (planned cohort, fresh isolation per arm, a missing arm blocks a pair rather than scoring 0.0 as a success). Do not adopt as a dependency now; revisit only if we want its terminal reporter or report UI.

### 3. Autoevals (`braintrustdata/autoevals`)

- MIT, v0.6.2, depends on `openai ^6.7.0`. A bundle of scorers (LLM-as-judge such as Factuality, heuristic such as Levenshtein, statistical such as BLEU), with templates in YAML. Defaults to `OPENAI_API_KEY`, then `OPENAI_BASE_URL`, then the Braintrust gateway. It is a function library: no runner, no cases, no storage, no repeats, no variants. It could not drive a Pi session; a judge call would go through the `openai` client rather than Pi, which conflicts with "Pi is the only runtime abstraction".
- **Recommendation: borrow ideas.** Read its judge prompt templates when writing ours. Nothing to depend on.

### 4. OpenEvals (`langchain-ai/openevals`)

- MIT, v0.2.3. `createLLMAsJudge` with customizable prompts, model and output schema; it returns `{key, score, comment}` and supports boolean scores. Depends on `@langchain/core` and `langchain`. Agent trajectory evaluators live in a separate repo (`agentevals`), which I did not read. No runner, store, repeats or variants in the TS package as read.
- **Recommendation: drop.** The LangChain dependency does not pay for a few judge-prompt helpers.

### 5. `@mastra/evals`

- Package manifest says Apache-2.0; version 1.10.x. The repository root license is reported as NOASSERTION by GitHub because directories named `ee/` carry a separate license (`LICENSE.md`). The eval package is not under `ee/` as far as the paths I read show. Scorers are LLM and code/NLP (`createToolCallAccuracyScorerCode` and similar). It has a required peer on `@mastra/core >=1.0.0-0 <2.0.0-0`, which means adopting another agent framework. No runner of its own and no storage we control.
- **Recommendation: drop.** Its tool-call accuracy scorer is a useful idea for the agents whose only tool is `submit_result`, and we can write that check in a few lines.

### 6. Evalite (`mattpocock/evalite`)

- MIT. The repository was archived by its owner on 2026-11-09; its README says "Evalite is no longer maintained" and recommends Langfuse. **Recommendation: drop.**

### 7. Langfuse

- MIT outside `ee/` directories (stated in its `LICENSE`). It is a self-hosted or cloud platform for tracing, datasets, experiments and prompt management, so results land in its own store. That duplicates the observability data we already record in SQLite and breaks the "one global SQLite store" rule. Deployment shape (Postgres and ClickHouse) was not read and is **UNVERIFIED**. **Recommendation: drop.**

## Comparison against the Stage 3 evidence list

| Need | Promptfoo | vitest-evals | Build ourselves |
|---|---|---|---|
| Drive `runAgent` | Custom provider | `createHarness` adapter | Direct call |
| Results in our SQLite, keyed by definition identity and `status_hash`, with `project_id` | Hook or return-value import; second store unless disabled | Reporter or JSON import; Vitest in the path | Native |
| Rubric with criteria, one criterion per check | Convention over `metric` tags | Not modeled | Native, matches `GLOSSARY.md` |
| Yes/no fail-closed judge on a Pi model | Wrap `llm-rubric` with a custom grader provider; default is not fail-closed | Judge object over a Pi judge harness; fail-closed **UNVERIFIED** | Native |
| Repeat runs, mean verdict, min and max | `repeat`; verdict logic ours | Vitest repeats; verdict logic ours | Native |
| Prompt variants for ablation of instructions | Strong (labeled prompts, functions); needs mapping to `promptAppend` | Variants outside the library | Native: a variant is a `promptAppend` string |
| Per-call tokens, cost, source of cost | Provider-reported only; no `cost_basis` | `UsageSummary`; no `cost_basis` | Reuse `docs/observability` normalization |
| Static prompt audit (RTCC structure, instruction-to-criterion mapping, duplicates) | No | No | Required whichever route |
| Iteration log verification against recorded runs, red/green/refactor | No | No | Required whichever route |
| Dead-weight detection by ablation (remove an instruction, rerun, compare) | Variants make it cheap to express | Not built in | Native; reuse variants and repeats |
| Dependencies | 73 + 21 optional, native DB client | `vitest` (already ours) plus workspace packages | Few |

## How the build option stays small

- The runner is a loop around `runAgent`: for each case, build the `AgentRunSpec` (with `promptAppend` from the definition or from an ablation variant), call it with `onUsage` writing an LLM-call row, apply checks, and store check results. This reuses the observability path, so an eval run and a production run are queried the same way.
- Eval run, check result, and iteration tables follow the insert-only rule, carry `project_id`, and are keyed by definition identity and `status_hash`. Details belong to the `eval-data-model` ticket, not here.
- Judge calls go through the same Pi path, with the judge model recorded per run.
- Ablation: a variant is a prompt with one instruction removed; run both arms with the same cases and repeats; an instruction is a dead-weight candidate when removing it does not move any criterion's mean score beyond the observed run-to-run spread. This is a hypothesis generator, not proof. It uses model calls, so it is a deliberate, costed command, not part of unit tests. The Pi runner's cohort and blocked-pair rules apply: a missing or errored arm withholds the comparison instead of counting as zero.
- Unit tests use a fake `runAgent` result and an in-memory store, per `AGENTS.md`. `packages/subagents` stays unchanged.

## Open items

- Mid-tier model ids available today and rough cost and time per case: **UNVERIFIED**; measure on the first eval runs.
- vitest-evals: fail-closed judge behavior, repeat support, and the relationship between the `@mariozechner` and `@earendil-works` Pi scopes: **UNVERIFIED**.
- Promptfoo: comparison layout for variants, effect of the OpenAI ownership on roadmap, and licenses of its transitive dependencies: **UNVERIFIED**. I did not audit transitive licenses for any candidate.
- Promptfoo local database path outside Docker: not given on the pages read.

## Sources

- Promptfoo: https://github.com/promptfoo/promptfoo (README, `package.json`, `LICENSE`); https://www.promptfoo.dev/docs/providers/custom-api/ ; https://www.promptfoo.dev/docs/usage/node-package/ ; https://www.promptfoo.dev/docs/configuration/reference/ ; https://www.promptfoo.dev/docs/configuration/prompts/ ; https://www.promptfoo.dev/docs/configuration/expected-outputs/ ; https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/llm-rubric/ ; https://www.promptfoo.dev/docs/usage/self-hosting/ ; https://www.promptfoo.dev/docs/configuration/telemetry/
- vitest-evals: https://github.com/getsentry/vitest-evals (README, `docs/architecture.md`, `packages/vitest-evals/README.md`, `packages/harness-pi-ai/README.md`, package manifests)
- Pi: https://github.com/earendil-works/pi (`packages/ai/README.md`, `packages/ai/catalog/`, `packages/evals/README.md`, `packages/evals/src/harness.ts`, `packages/evals/package.json`)
- Autoevals: https://github.com/braintrustdata/autoevals ; OpenEvals: https://github.com/langchain-ai/openevals ; Mastra: https://github.com/mastra-ai/mastra (`LICENSE.md`, `packages/evals/`) ; Evalite: https://github.com/mattpocock/evalite ; Langfuse: https://github.com/langfuse/langfuse (`LICENSE`)
- Argonyx: `docs/maturity-model/stage-3.md`, `GLOSSARY.md`, `docs/definitions.md`, `docs/observability/estimation.md`, `docs/configuration.md`, `packages/subagents/src/types.ts`, `.argonyx/map/tickets/kairon-concepts-to-carry.findings.md`, `.argonyx/research/spike-01-eval-framework-comparison.md`
