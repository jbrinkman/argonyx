import { expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { createFakeRun } from "../src/testing/index.js";
import { baseSpec, submit } from "./helpers.js";

const go = async (
  script: Parameters<typeof createFakeRun>[0],
  signal = new AbortController().signal,
) => {
  const fake = await createFakeRun(script);
  const result = await runAgent(baseSpec(fake), {}, signal, { modelRuntime: fake.modelRuntime });
  return { fake, result };
};

test("[fake-provider] plays text turns, tool-call turns, and an error turn as scripted", async () => {
  const { fake, result } = await go([
    { text: "first" },
    { text: "second", toolCalls: [{ name: "submit_result", arguments: { verdict: "v" } }] },
  ]);
  expect(result).toMatchObject({ status: "completed", envelope: { verdict: "v" } });
  expect(fake.callCount()).toBe(2);

  const failing = await go([{ error: "scripted failure" }]);
  expect(failing.result).toMatchObject({ status: "error", error: { message: "scripted failure" } });
});

test("[fake-provider] a call past the end of the script is an error", async () => {
  const { result } = await go([]);
  expect(result).toMatchObject({ status: "error" });
});

test("[fake-provider] a delayed turn waits, and the delay honors the abort signal", async () => {
  const started = Date.now();
  const ok = await go([{ ...submit({ verdict: "v" }), delayMs: 300 }]);
  expect(ok.result.status).toBe("completed");
  expect(Date.now() - started).toBeGreaterThanOrEqual(280);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const t = Date.now();
  const aborted = await go([{ text: "late", delayMs: 5_000 }], controller.signal);
  expect(aborted.result.status).toBe("aborted");
  expect(Date.now() - t).toBeLessThan(3_000);
});

test("[fake-provider] scripted usage and cost are reported", async () => {
  const { result } = await go([
    {
      ...submit({ verdict: "v" }),
      usage: { input: 11, output: 4, cost: 0.5, costFromProvider: true },
    },
  ]);
  expect(result.usage).toMatchObject({ input: 11, output: 4, totalTokens: 15 });
  expect(result.usage.cost.total).toBeCloseTo(0.5);
});

test("[fake-provider] the fake stream ends as aborted when the signal is already aborted", async () => {
  const fake = await createFakeRun([{ text: "never" }]);
  const model = { id: "fake-model", provider: "fake", api: "fake-api" } as never;
  const context = { messages: [] } as never;
  const controller = new AbortController();
  controller.abort();
  const stream = fake.streamSimple(model, context, { signal: controller.signal });
  const message = await stream.result();
  expect(message.stopReason).toBe("aborted");
  expect(message.content).toEqual([]);
});
