# @argonyx/subagents

The agent session runner the Argonyx workflow engine calls. It starts one in-process Pi session
for an agent definition the engine has already resolved, locks the session to exactly what the
caller names, enforces a step timeout and cancellation, and returns a validated result envelope.

It knows nothing about workflows, the database, projects, or Argonyx configuration. It depends
only on the Pi SDK packages, receives its logger and every hook as parameters, and holds no
global state. It must not import `pino` or anything from `packages/argonyx`; a test and a Biome
rule enforce this.

## API

```ts
import { runAgent } from "@argonyx/subagents";

const result = await runAgent(spec, hooks, signal, { modelRuntime });
```

`runAgent(spec, hooks, signal, options?)` returns one of:

| status           | meaning                                   | fields                           |
| ---------------- | ----------------------------------------- | -------------------------------- |
| `completed`      | a valid `submit_result` was recorded      | `envelope`, `usage`, `finalText` |
| `invalid_result` | no valid result after the allowed retries | `errors`, `usage`, `finalText`   |
| `aborted`        | the caller's signal fired                 | `usage`, `finalText`             |
| `timeout`        | `limits.stepTimeoutMs` elapsed            | `usage`, `finalText`             |
| `error`          | an exception, or the model request failed | `error`, `usage`                 |

Expected outcomes are returned, never thrown.

### `AgentRunSpec`

`name`, `cwd` (the worktree), `model` (explicit Pi `provider/id`), `thinking?`, `promptAppend`
(the agent body), `tools` (exact allowlist of Pi tool names, `[]` allowed), `extensions?`
(`{ factory }` or `{ path }`), `skills?` (explicit directories), `contextFiles`
(`"project"` or `"none"`), `task`, `resultSchema` (plain JSON Schema), and `limits`
(`stepTimeoutMs`, `toolTimeoutMs?`, `maxResultRetries?`, default 2).

### Hooks

- `onEvent(event)`: Pi's own `AgentSessionEvent`, unchanged.
- `onUsage(record)`: once per assistant message, with tokens, cost parts, and
  `costFromProvider` (Pi's `cost.totalFromProvider`).
- `beforeToolCall(call)`: return `{ allow: true }` or `{ allow: false, reason }`. The agent
  receives the reason as the tool result. If the hook throws, the call is denied.
- `logger`: a structural `{ debug, info, warn, error }(obj, msg?)`.

A hook that throws or rejects is logged and never fails the run (except `beforeToolCall`, above).

### Options

`options.modelRuntime` is the Argonyx-owned Pi `ModelRuntime` (provider authentication stays with
Pi's normal configuration). Without it the package builds an isolated runtime in a temporary
directory, which is what tests use.

## `submit_result`

The result envelope comes back through a built-in `submit_result` tool whose parameters are
`resultSchema`. Pi validates arguments against the schema before the tool runs, so an invalid
call returns to the agent as a tool error. A valid call ends the run with no further model call.

- Up to `maxResultRetries` invalid calls are returned to the agent. The next invalid call ends
  the run as `invalid_result` with the collected validation errors.
- If the agent ends a turn without calling it, the runner sends one follow-up
  ("Call submit_result with your result.") per allowed retry, then returns `invalid_result` with
  `["no result submitted"]`.
- Pi coerces argument types while validating (for example `"3"` to `3`); the envelope is the
  coerced value.

The active tool list is exactly `spec.tools` plus `submit_result`.

## Isolation rules

Callers cannot pass a resource loader or discovery flags. Each run:

- uses a fresh temporary agent directory, so no `~/.pi` file is read or written, and in-memory
  settings, so no project `.pi/settings.json` applies;
- loads no discovered extension, skill, prompt template, or theme. Only `spec.extensions` and
  `spec.skills` are loaded;
- loads context files only from inside `spec.cwd` (`contextFiles: "project"`), or none. User-global
  and parent-directory `AGENTS.md` files are excluded;
- appends `promptAppend` to Pi's base system prompt;
- starts with fresh, in-memory context. Sessions are not resumable;
- disables Pi's auto-compaction and auto-retry. The engine owns retries.

`toolTimeoutMs` bounds every `bash` command, and also caps a longer `timeout` the model asks for.
It is applied through the built-in tool's `operations` option, so Pi's bash tool is kept.

Scoped file tools are not a sandbox. An agent given a shell tool can read paths outside its
worktree; the mitigation is explicit per-agent tool allowlists.

## Testing with the fake provider

`@argonyx/subagents/testing` exports a scripted Pi provider. It needs no network and no key, and
it exists for tests only.

```ts
import { runAgent } from "@argonyx/subagents";
import { createFakeRun } from "@argonyx/subagents/testing";

const fake = await createFakeRun([
  { toolCalls: [{ name: "read", arguments: { path: "a.txt" } }], usage: { input: 10, output: 3 } },
  { toolCalls: [{ name: "submit_result", arguments: { verdict: "pass" } }] },
]);

const result = await runAgent(
  {
    /* ...spec, with model: fake.model and extensions: [{ factory: fake.extension }] */
  },
  {},
  new AbortController().signal,
  { modelRuntime: fake.modelRuntime },
);
fake.callCount(); // model calls so far
fake.requests; // each call's system prompt, tool names, and messages
```

A turn is `{ text }`, `{ toolCalls, text? }`, or `{ error }`, each with optional `delayMs`
(honors the abort signal) and `usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `cost`,
`costFromProvider`). A call past the end of the script is an error.

## Tests

`pnpm --filter @argonyx/subagents test`. Every test runs unattended against the fake provider.

There is deliberately no test against a real provider. Argonyx is a fully automated workflow, and
a test that needs a person to supply a provider extension and logged-in credentials never runs in
CI. It gives no signal and can rot unnoticed. The one such test (spec 02 spike 3) was merged
without ever being run, so it was removed. Real-provider behavior is covered only if it can be
exercised automatically in CI without stored credentials.

Pi packages are pinned to an exact version. Upgrading them is a deliberate change that re-runs the
isolation tests.
