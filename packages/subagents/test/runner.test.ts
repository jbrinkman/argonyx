import { expect, test, vi } from "vitest";
import { runAgent, type StructuredLogger, type UsageRecord } from "../src/index.js";
import { baseSpec, fakeRun, submit, writeTree } from "./helpers.js";

test("[runner] a valid submit_result completes the run with the envelope and no further model call", async () => {
  const fake = await fakeRun([submit({ verdict: "pass", score: 3 }), { text: "should never run" }]);
  const result = await runAgent(baseSpec(fake), {}, new AbortController().signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(result).toMatchObject({ status: "completed", envelope: { verdict: "pass", score: 3 } });
  expect(fake.callCount()).toBe(1);
});

const ok = () => new AbortController().signal;

test("[runner] onUsage fires once per assistant message and the totals sum them", async () => {
  const fake = await fakeRun([
    {
      text: "hm",
      toolCalls: [{ name: "read", arguments: { path: "missing.txt" } }],
      usage: {
        input: 10,
        output: 5,
        cacheRead: 2,
        cacheWrite: 1,
        cost: 0.01,
        costFromProvider: true,
      },
    },
    { ...submit({ verdict: "v" }), usage: { input: 20, output: 7, cost: 0.02 } },
  ]);
  const records: UsageRecord[] = [];
  const result = await runAgent(
    baseSpec(fake, { tools: ["read"] }),
    { onUsage: (u) => void records.push(u) },
    ok(),
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(records).toHaveLength(2);
  expect(records[0]).toMatchObject({
    provider: "fake",
    model: "fake-model",
    input: 10,
    output: 5,
    cacheRead: 2,
    cacheWrite: 1,
    totalTokens: 18,
    costFromProvider: true,
  });
  expect(records[0]?.cost.total).toBeCloseTo(0.01);
  expect(records[1]?.costFromProvider).toBe(false);
  expect(result.usage).toMatchObject({ input: 30, output: 12, totalTokens: 45, messages: 2 });
  expect(result.usage.cost.total).toBeCloseTo(0.03);
});

test("[runner] onEvent receives Pi's own session events", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const types = new Set<string>();
  await runAgent(baseSpec(fake), { onEvent: (e) => void types.add(e.type) }, ok(), {
    modelRuntime: fake.modelRuntime,
  });
  expect(types).toContain("message_end");
  expect(types).toContain("tool_execution_end");
});

test("[runner] a denied tool call is blocked and the agent receives the reason", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "read", arguments: { path: "secret.txt" } }] },
    submit({ verdict: "v" }),
  ]);
  const spec = baseSpec(fake, { tools: ["read"] });
  writeTree(spec.cwd, { "secret.txt": "TOP-SECRET-CONTENT" });
  const calls: string[] = [];
  const result = await runAgent(
    spec,
    {
      beforeToolCall: (call) => {
        calls.push(call.toolName);
        return call.toolName === "read"
          ? { allow: false, reason: "reads are forbidden here" }
          : { allow: true };
      },
    },
    ok(),
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(calls).toEqual(["read", "submit_result"]);
  const seen = JSON.stringify(fake.requests[1]?.messages);
  expect(seen).toContain("reads are forbidden here");
  expect(seen).not.toContain("TOP-SECRET-CONTENT");
});

test("[runner] an allowed tool call executes", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "read", arguments: { path: "note.txt" } }] },
    submit({ verdict: "v" }),
  ]);
  const spec = baseSpec(fake, { tools: ["read"] });
  writeTree(spec.cwd, { "note.txt": "VISIBLE-CONTENT" });
  await runAgent(spec, { beforeToolCall: () => ({ allow: true }) }, ok(), {
    modelRuntime: fake.modelRuntime,
  });
  expect(JSON.stringify(fake.requests[1]?.messages)).toContain("VISIBLE-CONTENT");
});

test("[runner] a beforeToolCall hook that throws denies the call and is logged", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "read", arguments: { path: "note.txt" } }] },
    submit({ verdict: "v" }),
  ]);
  const spec = baseSpec(fake, { tools: ["read"] });
  writeTree(spec.cwd, { "note.txt": "VISIBLE-CONTENT" });
  const warnings: object[] = [];
  const result = await runAgent(
    spec,
    {
      beforeToolCall: (call) => {
        if (call.toolName === "read") throw new Error("boom");
        return { allow: true };
      },
      logger: logger(warnings),
    },
    ok(),
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(JSON.stringify(fake.requests[1]?.messages)).not.toContain("VISIBLE-CONTENT");
  expect(warnings.length).toBeGreaterThan(0);
});

test("[runner] onEvent and onUsage hooks that throw or reject are logged and do not fail the run", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const warnings: object[] = [];
  const result = await runAgent(
    baseSpec(fake),
    {
      onEvent: () => {
        throw new Error("event boom");
      },
      onUsage: () => Promise.reject(new Error("usage boom")),
      logger: logger(warnings),
    },
    ok(),
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(warnings.length).toBeGreaterThan(0);
});

test("[runner] aborting the signal ends the run with status aborted", async () => {
  const fake = await fakeRun([{ text: "slow", delayMs: 5_000 }]);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const started = Date.now();
  const result = await runAgent(baseSpec(fake), {}, controller.signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(result.status).toBe("aborted");
  expect(Date.now() - started).toBeLessThan(3_000);
});

test("[runner] an already-aborted signal returns aborted without calling the model", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const controller = new AbortController();
  controller.abort();
  const result = await runAgent(baseSpec(fake), {}, controller.signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(result.status).toBe("aborted");
  expect(fake.callCount()).toBe(0);
});

test("[runner] the step timeout ends the run with status timeout", async () => {
  const fake = await fakeRun([{ text: "slow", delayMs: 5_000 }]);
  const started = Date.now();
  const result = await runAgent(baseSpec(fake, { limits: { stepTimeoutMs: 150 } }), {}, ok(), {
    modelRuntime: fake.modelRuntime,
  });
  expect(result.status).toBe("timeout");
  expect(Date.now() - started).toBeLessThan(3_000);
});

test("[runner] a model error turn gives status error", async () => {
  const fake = await fakeRun([{ error: "upstream exploded" }]);
  const result = await runAgent(baseSpec(fake), {}, ok(), { modelRuntime: fake.modelRuntime });
  expect(result).toMatchObject({
    status: "error",
    error: { name: "ModelError", message: "upstream exploded" },
  });
});

test("[runner] a transient-looking model error is not retried by the runner; the engine owns retries", async () => {
  const fake = await fakeRun([
    { error: "429 rate limit exceeded, retry later" },
    submit({ verdict: "v" }),
  ]);
  const result = await runAgent(baseSpec(fake), {}, ok(), { modelRuntime: fake.modelRuntime });
  expect(result.status).toBe("error");
  expect(fake.callCount()).toBe(1);
});

test("[runner] an unknown model gives status error", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const result = await runAgent(baseSpec(fake, { model: "nope/none" }), {}, ok(), {
    modelRuntime: fake.modelRuntime,
  });
  expect(result).toMatchObject({
    status: "error",
    error: { message: expect.stringContaining("model not found") },
  });
});

test("[runner] concurrent runs with different cwd and tools do not cross, and aborting one leaves the other", async () => {
  const slowFake = await fakeRun([{ text: "slow", delayMs: 5_000 }]);
  const fastFake = await fakeRun([
    { toolCalls: [{ name: "read", arguments: { path: "mine.txt" } }] },
    submit({ verdict: "fast" }),
  ]);
  const slowSpec = baseSpec(slowFake, { tools: ["bash"] });
  const fastSpec = baseSpec(fastFake, { tools: ["read"] });
  writeTree(fastSpec.cwd, { "mine.txt": "FAST-FILE" });
  const controller = new AbortController();
  const slow = runAgent(slowSpec, {}, controller.signal, { modelRuntime: slowFake.modelRuntime });
  const fast = runAgent(fastSpec, {}, ok(), { modelRuntime: fastFake.modelRuntime });
  setTimeout(() => controller.abort(), 100);
  const [slowResult, fastResult] = await Promise.all([slow, fast]);
  expect(slowResult.status).toBe("aborted");
  expect(fastResult).toMatchObject({ status: "completed", envelope: { verdict: "fast" } });
  expect(JSON.stringify(fastFake.requests[1]?.messages)).toContain("FAST-FILE");
  expect(slowFake.requests[0]?.toolNames).toContain("bash");
  expect(slowFake.requests[0]?.toolNames).not.toContain("read");
  expect(fastFake.requests[0]?.toolNames).not.toContain("bash");
  // Pi prints the cwd with forward slashes on every platform.
  const slashed = (path: string) => path.replaceAll("\\", "/");
  expect(slowFake.requests[0]?.systemPrompt).toContain(slashed(slowSpec.cwd));
  expect(fastFake.requests[0]?.systemPrompt).toContain(slashed(fastSpec.cwd));
});

function logger(sink: object[]): StructuredLogger {
  const push = (obj: object) => void sink.push(obj);
  return { debug: push, info: push, warn: push, error: push };
}

test("[runner] a failing temp dir returns an error status and clears the timer", async () => {
  const fake = await fakeRun([submit({ verdict: "v" })]);
  const spec = baseSpec(fake);
  const clear = vi.spyOn(globalThis, "clearTimeout");
  // os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) {
    vi.stubEnv(name, "/nonexistent-argonyx-tmp/none");
  }
  try {
    const result = await runAgent(spec, {}, ok(), { modelRuntime: fake.modelRuntime });
    expect(result.status).toBe("error");
    expect(clear).toHaveBeenCalled();
    expect(fake.callCount()).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    clear.mockRestore();
  }
});

test("[runner] async onUsage hooks run in order and finish before runAgent returns", async () => {
  const fake = await fakeRun([
    {
      text: "hm",
      toolCalls: [{ name: "read", arguments: { path: "missing.txt" } }],
      usage: { input: 1, output: 1, cost: 0.01 },
    },
    { ...submit({ verdict: "v" }), usage: { input: 2, output: 2, cost: 0.02 } },
  ]);
  const started: number[] = [];
  const finished: number[] = [];
  const delays = [40, 0];
  let i = 0;
  const result = await runAgent(
    baseSpec(fake, { tools: ["read"] }),
    {
      onUsage: async (u) => {
        const n = i++;
        started.push(u.input);
        await new Promise((r) => setTimeout(r, delays[n] ?? 0));
        finished.push(u.input);
      },
    },
    ok(),
    { modelRuntime: fake.modelRuntime },
  );
  expect(result.status).toBe("completed");
  expect(started).toEqual([1, 2]);
  expect(finished).toEqual([1, 2]);
});
