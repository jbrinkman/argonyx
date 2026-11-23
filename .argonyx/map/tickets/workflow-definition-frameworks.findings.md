# Research: Workflow definition styles (declarative YAML/JSON vs code) and the Argonyx choice

All facts below were read from fetched pages in this run. Where I could not find evidence I say "not verified" or "none found". Snippets are quoted from the cited page. Where the fetch tool flattened whitespace I restored YAML indentation and say so. Several snippets are prose quotes because the page text was the clearest verbatim material.

## Recommendation (lead)

Choose the hybrid: a declarative YAML file that holds the structure (step ids, allowed transitions, required steps, named human punch-out points, guard names), with guards and step bodies as references to TypeScript functions, all enforced by an engine that owns the state machine. The LLM orchestrator only proposes the next step, and the engine checks the proposal against the compiled transition table and runs the named guard before accepting it.

Tradeoff: you pay for a loader, a JSON Schema, and a reference resolver (a registry of named TS guards), and you accept that guard logic is not statically analyzable, only its existence and signature are. In return you get a graph that a validator can fully enumerate, a plain-text diff that overrides and forks cleanly per project, and typed TS for the logic your team already writes.

What rests on sources versus inference:
- Sources: pure-declarative systems validate and lint structure offline (Argo `argo lint`, ASL Statelint, actionlint); code-first systems cannot list their graph without executing or compiling code, except builder APIs that serialize a graph (Mastra `serializedStepGraph`); frameworks themselves say complex custom logic belongs in code (Microsoft Agent Framework table); handoffs in the OpenAI Agents SDK are tools the LLM calls, and guardrails are code with tripwires.
- Inference (mine, no source states it): that the hybrid is the best fit for Argonyx; that the engine, not the LLM, must own transitions; that references to TS functions give per-project override and fork; that a TS team will prefer TS guards over a YAML expression language. No framework I fetched documents exactly this hybrid with an LLM orchestrator that cannot bypass transitions, so treat the recommendation as a design judgement.

## Comparison table (for the Argonyx use case)

| Criterion | Pure YAML | TypeScript code | Hybrid (YAML structure + TS guard refs) |
|---|---|---|---|
| (a) Static validation of full graph | Strong (schema, lint offline: Argo, ASL, actionlint) | Weak unless a builder serializes the graph (Mastra) or you write a TS analyzer; control flow in plain `if` is opaque | Strong for structure; guard bodies opaque but their names and signatures are checkable |
| (b) Engine-enforced transitions, required steps, guards, punch-outs | Possible, but guards need an expression language (Kestra Pebble, MAF PowerFx, ASL JSONata); no custom logic | Enforcement exists only if every author routes through the engine API; easy to bypass by writing arbitrary code (inference) | Engine reads the table; guards are real TS; LLM output is only a proposal (inference) |
| (c) Git diff, per-project override and fork | Best: small text diffs, file-level override | Fine in Git, but override means patching code or subclassing (inference) | Good: override the YAML file, or just one guard module |
| (d) TypeScript team | Learning a DSL and expression language | Native | Native for logic, light YAML for structure |
| Main risk | DSL growth into a bad programming language (inference; MAF recommends code for complex logic) | Graph is not data; hard to audit required steps | Name-to-function drift, so the validator must resolve every ref at load |

## Per-framework notes

For each: expression of steps/handoffs/branching; guards and approval; pre-run validation; diffability; limits evidence; static analyzability.

### Declarative

**GitHub Actions** (https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions). Jobs run in parallel by default; ordering is `needs`, and `if` conditions gate jobs. Approval points are modeled by `jobs.<job_id>.environment`, with the page noting deployment protection rules must pass (the sentence was truncated in my fetch). Validation: the actionlint repo (https://github.com/rhysd/actionlint) describes itself as "a static checker for GitHub Actions workflow files" with "Syntax check for workflow files" and "Strong type check for `${{ }}` expressions". That is third-party; GitHub's own server-side validation behavior was not verified. Diffable: plain YAML in Git. Limits pushing users to code: none found. Static analysis: jobs and `needs` edges are enumerable from the YAML; required-job or allowed-transition enforcement is not a built-in feature (not verified, inference).
> "To run jobs sequentially, you can define dependencies on other jobs using the `jobs.<job_id>.needs` keyword."

**Argo Workflows** (https://argo-workflows.readthedocs.io/en/latest/walk-through/steps/). Steps via nested lists (double dash is sequential, single dash is parallel); DAG templates also exist. Validation: `argo lint` validates manifests, supports `--offline` and `--strict` (default true) (https://argo-workflows.readthedocs.io/en/latest/cli/argo_lint/). Diffable as Kubernetes YAML. Limits: none found in what I fetched. Static analysis: step names and templates are enumerable; policy checks beyond lint need custom tooling (inference).
```yaml
  templates:
  - name: hello-hello-hello
    steps:
    - - name: hello1            # hello1 is run before the following steps
        template: print-message
    - - name: hello2a           # double dash => run after previous step
        template: print-message
      - name: hello2b           # single dash => run in parallel with previous step
        template: print-message
```
(Arguments blocks omitted from the original.)

**Tekton** (https://tekton.dev/docs/pipelines/pipelines/). Pipeline tasks with `runAfter` for ordering and `when` expressions as guards; a `manual-approval` task with `runAfter` is shown as the approval pattern. Documented limit: "It's not possible to configure or modify the execution order of the `finally` tasks." Pipelines must be acyclic ("without getting stuck in an infinite loop"). Cluster-side validation was not verified. Static analysis: the task graph is fully enumerable; required steps are not a built-in check (inference). Snippet (indentation restored):
```yaml
tasks:
  - name: build-app
    taskRef:
      name: kaniko-build
    runAfter:
      - test-app
```

**Kestra** (https://kestra.io/docs/workflow-components/flow). "Flows are defined declaratively in YAML or built using the No Code editor." Required: `id`, `namespace`, `tasks`. A `checks` section holds "assertions that must pass before an execution is created" (https://kestra.io/docs/workflow-components/checks), with `when` Pebble expression and `behavior` `BLOCK_EXECUTION`, `FAIL_EXECUTION`, or `CREATE_EXECUTION`; these check inputs, not transitions. Every change creates a revision and Git sync exists. Limits: none found. Static analysis: tasks enumerable from YAML; flow validation API not verified. Snippet (whitespace restored):
```yaml
id: hello-world
namespace: company.team
tasks:
  - id: hello
    type: io.kestra.plugin.core.log.Log
    message: "Hello, {{ inputs['my-value'] }}!"
```

**AWS Step Functions (ASL)** (https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html). "a JSON-based, structured language" with `Task`, `Choice`, `Fail` states; transitions via `Next`, branching via `Choice` and `Default`. Validation: docs point to the ASL specification and Statelint, "a tool that validates Amazon States Language code." Human approval: `.waitForTaskToken` callback pattern, supported on Standard workflows (https://docs.aws.amazon.com/step-functions/latest/dg/connect-to-resource.html). Limits: none found. Static analysis: strong; states and transitions are explicit data.
```json
"Send message to SQS": {
  "Type": "Task",
  "Resource": "arn:aws:states:::sqs:sendMessage.waitForTaskToken",
  "Parameters": {
    "QueueUrl": "https://sqs.us-east-2.amazonaws.com/123456789012/myQueue",
    "MessageBody": { "Message": "Hello from Step Functions!", "TaskToken.$": "$$.Task.Token" }
  },
  "Next": "NEXT_STATE"
}
```

**Microsoft Agent Framework declarative workflows** (https://learn.microsoft.com/en-us/agent-framework/workflows/declarative). "Declarative workflows allow you to define workflow logic using YAML configuration files instead of writing programmatic code." Actions: `ConditionGroup` (switch-like), `GotoAction`, `InvokeAzureAgent` for routing to agents, `Question` and `RequestExternalInput` for human-in-the-loop. Guards are PowerFx expressions (`=...`). Validation: the docs describe input validation done inside the workflow with `SetVariable` and `If`; no offline schema or lint tool was found on the page. Limits (direct evidence): the page's table recommends Programmatic for "Complex custom logic" and "Maximum flexibility and control". Static analysis: action ids and kinds enumerable; allowed-transition enforcement not documented (not verified). Note `GotoAction` allows arbitrary jumps, which weakens transition guarantees (inference).
```yaml
- kind: RequestExternalInput
  id: request_approval
  displayName: Request manager approval
  prompt:
    text: "Please provide approval for this request."
  variable: Local.approvalResult
  default: "pending"
```

**Microsoft Agent Framework declarative agents** (https://learn.microsoft.com/en-us/agent-framework/agents/declarative). "Declarative agents allow you to define agent configuration using YAML or JSON files instead of writing programmatic code." This defines an agent (instructions, model options, output schema), not a workflow. Loaded via `ChatClientPromptAgentFactory.CreateFromYamlAsync`. Schema validation not verified.
```yaml
kind: Prompt
name: Assistant
description: Helpful assistant
instructions: You are a helpful assistant. You answer questions in the language specified by the user.
model:
    options:
        temperature: 0.9
        topP: 0.95
```
(Lines trimmed; `instructions` sentence shortened by removing its last clause.)

**CrewAI** (https://docs.crewai.com/en/concepts/tasks). Tasks listed in order; `context` lists prior tasks and "forward references are rejected so sequential context stays explicit" (static check evidence). `ConditionalTask` exists for branching. Human review: `human_input` boolean. Guards: `guardrail` and `guardrails` take Python callables, or strings that create an LLM-based guardrail; retries via `guardrail_max_retries`. Notably, the docs now say new projects use `crew.jsonc` ("JSONC project configuration (recommended for new crews)"), and classic `config/tasks.yaml` "remains supported for existing YAML projects". The reason for the move is not stated (not verified). Whether guardrail callables can be referenced from the config file by name was not verified. This is a partial hybrid precedent: declarative structure with code guards (interpretation).
```yaml
analysis_task:
  description: >
    Analyze the market data and create a detailed report
  expected_output: >
    A comprehensive analysis with charts and key findings
  agent: analyst
  markdown: true
```

**Dify DSL**. Official export docs (https://docs.dify.ai/en/use-dify/workspace/app-management) say an export is an `.ifpkg` package containing an `app.yaml` DSL file, and that DSL compatibility depends on Dify version. Routing, approval and validation internals were not documented on that page (not verified). The structure below is from a community example repo, not official docs (https://github.com/lingyichen-ai/workflow-skill/blob/main/skills/dify-workflow/examples/simple-chatbot.yml). It shows the DSL is a serialized visual graph with edges, positions, and ids, which makes diffs noisy (interpretation). Static analysis: nodes and edges are enumerable from YAML.
```yaml
version: "0.6.0"
kind: app
workflow:
 graph:
 edges:
 - id: "1711536487001-source-1711536522001-target"
 source: "1711536487001"
 target: "1711536522001"
```
(Indentation as flattened by the search tool; keys elided.)

### Code

**LangGraph** (https://docs.langchain.com/oss/python/langgraph/graph-api). Nodes, edges, `add_conditional_edges` with a routing function, and `Command(goto=...)`. "Compilation checks the graph structure (for example for orphaned nodes)." Human approval: `interrupt()` (dynamic, conditional) and static `interrupt_before` and `interrupt_after` set at compile time; docs say static interrupts are not recommended for human-in-the-loop (https://docs.langchain.com/oss/python/langgraph/interrupts). Nodes re-execute from the start after an interrupt. Conditional routing functions are opaque code, so a destination list is only known with an explicit map (interpretation). Python docs fetched; a TypeScript equivalent exists per the library but was not checked here.
```python
graph = (
    StateGraph(State)
    .add_node("node_a", node_a)
    .add_edge(START, "node_a")
    .add_edge("node_a", END)
    .compile()
)
```

**Temporal** (https://docs.temporal.io/workflows, https://docs.temporal.io/workflow-definition). "those steps are defined by writing code, known as a Workflow Definition". Workflow code must be deterministic for replay; non-deterministic work goes into Activities. Code changes can cause nondeterminism errors on running executions, so versioning or patching is needed. Approvals via signals (not re-verified in this run). No compile-time graph; the sequence is what the code does at runtime, so no static step listing (interpretation). Limits that pushed users toward other models: none found.
> "A Workflow Definition must be deterministic to support replay."

**Mastra (TypeScript)** (https://mastra.ai/docs/workflows/control-flow, https://mastra.ai/docs/workflows/human-in-the-loop). Builder API: `createStep` with Zod (or Valibot, ArkType) input and output schemas, then `.then()`, `.parallel()`, `.branch()`, `.foreach()`, `.dountil()`, `.commit()`. Human approval: `suspend()` with `suspendSchema` and `resumeSchema`, resumed via `run.resume()`, and `bail()` for rejection. Type check at compile time via TS and schemas. Branch conditions are arbitrary async functions and "every condition that returns `true` runs its step", so a run can take multiple branches. Control-flow entries carry `id`, `description`, `metadata` that "survive serialization and storage and appear in `serializedStepGraph`", so the step graph is serializable (direct evidence), though conditions are not.
```typescript
.then(step1)
.branch([
  [async ({ inputData: { value } }) => value > 10, stepA],
  [async ({ inputData: { value } }) => value <= 10, stepB]
])
.commit();
```

**Microsoft Agent Framework workflows in code** (https://learn.microsoft.com/en-us/agent-framework/concepts/workflows/, https://learn.microsoft.com/en-us/agent-framework/concepts/workflows/edges). "Agent Framework workflows define explicit, inspectable execution paths". .NET and Go use graph builders (`WorkflowBuilder`, typed executors, edges with `condition:`), and Python has a graph builder plus an experimental functional API using native `if` and loops. Python graph is described as "type-validated". Human input via `RequestInfoExecutor` (graph) or `ctx.request_info()` (functional). A capabilities page lists "Visualization: Render and export workflow topology" (https://learn.microsoft.com/en-us/agent-framework/workflows/). Switch-case groups use `Default` so messages never get stuck. Graph form is statically inspectable; the functional form is not (interpretation).
```csharp
var workflow = new WorkflowBuilder(spamDetectionExecutor)
    .AddEdge(spamDetectionExecutor, emailAssistantExecutor, condition: GetCondition(expectedResult: false))
    .AddEdge(spamDetectionExecutor, handleSpamExecutor, condition: GetCondition(expectedResult: true))
    .WithOutputFrom(handleSpamExecutor, sendEmailExecutor)
    .Build();
```

**OpenAI Agents SDK** (https://openai.github.io/openai-agents-python/handoffs/, https://openai.github.io/openai-agents-python/guardrails/). "Handoffs are represented as tools to the LLM", so the LLM chooses the handoff. Guardrails are code: input guardrails (parallel by default, or blocking with `run_in_parallel=False`), output guardrails, and tool guardrails; a tripwire raises an exception and halts. Approval for function tools is referenced in the guardrails page. No pre-run graph validation was found; handoffs are listed in `handoffs=[...]` so the reachable agents are inspectable, but the LLM controls which is taken (interpretation). This is the model Argonyx wants to avoid for transitions (inference).
```python
triage_agent = Agent(name="Triage agent", handoffs=[billing_agent, handoff(refund_agent)])
```

**Vercel Workflow DevKit** (https://useworkflow.dev/docs/foundations/workflows-and-steps). Workflow function with `"use workflow"` and step functions with `"use step"`; conditionals, loops, `Promise.all` are native JS. Workflow code runs in a sandbox and "Must be **deterministic** to allow resuming after failures." Steps persist to an event log. No static graph (interpretation).
```typescript
export async function processOrderWorkflow(orderId: string) {
  "use workflow";
  const order = await fetchOrder(orderId);
  const payment = await chargePayment(order);
  return { orderId, status: "completed" };
}
```

**Inngest** (https://www.inngest.com/docs/learn/inngest-functions). `inngest.createFunction` with `step.run` and `step.waitForEvent` (with timeout and match expression) for approval-like waits. Replays the handler and returns saved step results; docs warn "Code outside a step can run again each time the handler replays." No static graph (interpretation).
```typescript
const cancellation = await step.waitForEvent("wait-for-cancellation", {
  event: "shop/order.cancelled",
  if: "event.data.orderId == async.data.orderId",
  timeout: "6h",
});
```

## Contradictions

- Mastra `.branch()` runs every true condition, while MAF `Case` routing "stops at the first truthy result". Not a source conflict, but a semantic difference to define explicitly in any Argonyx engine.
- LangGraph offers static interrupts but advises against them for human-in-the-loop (same page); static breakpoints are for debugging.
- CrewAI docs recommend JSONC config for new crews while still supporting YAML; no stated reason (not verified).

## Missing evidence

- GitHub's own server-side workflow validation, Kestra and Tekton offline validation, and MAF declarative schema/lint: not verified.
- Temporal signal-based approval and Inngest or WDK static analysis: not re-verified in this run beyond the quoted passages.
- Evidence of users migrating specifically from YAML to code or the reverse: only MAF's recommendation table and CrewAI's config shift were found; no user reports.
- LangGraph TypeScript docs were not fetched; Python docs were used.
- Dify official docs on node-level routing and validation: not found; snippet is from a community repo.
- No source documents a framework where an LLM orchestrator is structurally prevented from bypassing an engine-owned transition table; that part is design inference.

## Sources

- Kept: GitHub Actions workflow syntax (https://docs.github.com/en/actions/writing-workflows/workflow-syntax-for-github-actions); actionlint (https://github.com/rhysd/actionlint); Argo steps and lint (URLs above); Tekton Pipelines (https://tekton.dev/docs/pipelines/pipelines/); Kestra flow and checks; AWS ASL and service integration patterns; MAF declarative workflows, declarative agents, workflow concepts, edges, capabilities; CrewAI tasks (https://docs.crewai.com/en/concepts/tasks); Dify export docs; LangGraph graph API and interrupts; Temporal workflows and workflow definition; Mastra control flow and HITL; OpenAI Agents SDK handoffs and guardrails; useworkflow.dev; Inngest durable workflows. All are official docs or repos.
- Deprioritized: community Dify DSL examples (used only for shape, labeled as non-official); my first Dify docs URL (404).

## Next steps

- Prototype the hybrid in a spike: YAML schema plus a TS registry resolver, and have the validator fail on unresolved guard refs, unreachable steps, and missing required steps.
- Verify the open items above (Kestra and MAF validation tooling, LangGraph JS) only if a decision depends on them.

```acceptance-report
{
  "criteriaSatisfied": [
    {
      "id": "criterion-1",
      "status": "satisfied",
      "evidence": "Findings file written with recommendation first, comparison table, per-framework notes with URL citations and snippets, and separate source versus inference labeling; residual risks listed."
    }
  ],
  "changedFiles": [
    "/Users/jbrinkman/.pi/agent/sessions/--Users-jbrinkman-projects-argonyx--/subagent-artifacts/outputs/7740b9aa-4d26-4c65-adb5-3d7804c08c88/.argonyx/map/tickets/workflow-definition-frameworks.findings.md"
  ],
  "testsAddedOrUpdated": [],
  "commandsRun": [],
  "validationOutput": [
    "Fetched official docs via fetch_content and read passages via get_search_content; no source_check used."
  ],
  "residualRisks": [
    "Some snippets are prose quotes or whitespace-restored from flattened fetch output",
    "Several validation and static-analysis capabilities are marked not verified",
    "Dify DSL snippet is from a community repo, not official docs",
    "Hybrid recommendation is design inference, not documented by any source"
  ],
  "noStagedFiles": true,
  "diffSummary": "Created one new findings markdown file.",
  "reviewFindings": [
    "no blockers"
  ],
  "manualNotes": "Web tools worked. Temporal signals, GitHub environment approval wording (truncated), and LangGraph TypeScript were not fully verified."
}
```
