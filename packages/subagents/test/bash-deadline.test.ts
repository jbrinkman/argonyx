import { expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { baseSpec, fakeRun, submit } from "./helpers.js";

// Spike 1: Pi's bash tool has a per-call `timeout` chosen by the model and no default. The package
// applies `toolTimeoutMs` through the built-in tool's own `operations` option, so the built-in
// tool and its output handling are kept and no replacement bash implementation is needed.
test("[spikes] toolTimeoutMs bounds a bash command that has no timeout of its own", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "sleep 5" } }] },
    submit({ verdict: "v" }),
  ]);
  const started = Date.now();
  const result = await runAgent(
    baseSpec(fake, { tools: ["bash"], limits: { stepTimeoutMs: 20_000, toolTimeoutMs: 400 } }),
    {},
    new AbortController().signal,
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(Date.now() - started).toBeLessThan(4_000);
  expect(JSON.stringify(fake.requests[1]?.messages)).toContain("timed out");
});

test("[spikes] toolTimeoutMs also caps a longer timeout the model asks for", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "sleep 5", timeout: 60 } }] },
    submit({ verdict: "v" }),
  ]);
  const started = Date.now();
  await runAgent(
    baseSpec(fake, { tools: ["bash"], limits: { stepTimeoutMs: 20_000, toolTimeoutMs: 400 } }),
    {},
    new AbortController().signal,
    { modelRuntime: fake.modelRuntime },
  );
  expect(Date.now() - started).toBeLessThan(4_000);
});

test("[spikes] without toolTimeoutMs a quick command runs normally", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "echo hello-from-bash" } }] },
    submit({ verdict: "v" }),
  ]);
  await runAgent(baseSpec(fake, { tools: ["bash"] }), {}, new AbortController().signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(JSON.stringify(fake.requests[1]?.messages)).toContain("hello-from-bash");
});
