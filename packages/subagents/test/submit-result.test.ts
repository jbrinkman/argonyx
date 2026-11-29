import { expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { baseSpec, fakeRun, submit } from "./helpers.js";

const run = async (script: Parameters<typeof fakeRun>[0], maxResultRetries?: number) => {
  const fake = await fakeRun(script);
  const spec = baseSpec(fake, {
    limits: {
      stepTimeoutMs: 10_000,
      ...(maxResultRetries !== undefined ? { maxResultRetries } : {}),
    },
  });
  const result = await runAgent(spec, {}, new AbortController().signal, {
    modelRuntime: fake.modelRuntime,
  });
  return { fake, result };
};

test("[submit-result] an invalid call returns an error to the agent, which can then submit validly", async () => {
  const { fake, result } = await run([submit({ nope: 1 }), submit({ verdict: "ok" })]);
  expect(result).toMatchObject({ status: "completed", envelope: { verdict: "ok" } });
  expect(fake.callCount()).toBe(2);
  const second = JSON.stringify(fake.requests[1]?.messages);
  expect(second).toContain("Validation failed");
});

test("[submit-result] after maxResultRetries retries a further invalid call gives invalid_result with the errors", async () => {
  const bad = submit({ nope: 1 });
  const { fake, result } = await run([bad, bad, bad, submit({ verdict: "late" })], 2);
  expect(result.status).toBe("invalid_result");
  if (result.status !== "invalid_result") return;
  expect(result.errors).toHaveLength(3);
  expect(result.errors[0]).toContain("Validation failed");
  expect(fake.callCount()).toBe(3);
});

test("[submit-result] a turn with no submit_result gets one follow-up per retry, then invalid_result", async () => {
  const { fake, result } = await run(
    [{ text: "done!" }, { text: "still done" }, { text: "again" }],
    2,
  );
  expect(result).toMatchObject({ status: "invalid_result", errors: ["no result submitted"] });
  expect(fake.callCount()).toBe(3);
  expect(JSON.stringify(fake.requests[1]?.messages)).toContain(
    "Call submit_result with your result.",
  );
  if (result.status === "invalid_result") expect(result.finalText).toBe("again");
});

test("[submit-result] a follow-up can lead to a valid submission", async () => {
  const { fake, result } = await run([{ text: "thinking" }, submit({ verdict: "v" })]);
  expect(result).toMatchObject({ status: "completed", envelope: { verdict: "v" } });
  expect(fake.callCount()).toBe(2);
});

test("[submit-result] maxResultRetries 0 allows no follow-up and no retry", async () => {
  const { fake, result } = await run([{ text: "x" }, submit({ verdict: "v" })], 0);
  expect(result.status).toBe("invalid_result");
  expect(fake.callCount()).toBe(1);
});
