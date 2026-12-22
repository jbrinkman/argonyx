import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import { runAgent } from "../src/index.js";
import { baseSpec, fakeRun, submit } from "./helpers.js";

interface Call {
  command: string;
  cwd: string;
  timeout: number | undefined;
}

/** A recording executor that answers every command with a fixed line and exit code 0. */
function recordingOperations(calls: Call[]): BashOperations {
  return {
    exec: async (command, cwd, options) => {
      calls.push({ command, cwd, timeout: options.timeout });
      options.onData(Buffer.from(`seam-output for ${command}\n`));
      return { exitCode: 0 };
    },
  };
}

test("[executor-seam] a spec without bashOperations runs the local shell as before", async () => {
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "echo local-shell-output" } }] },
    submit({ verdict: "v" }),
  ]);
  await runAgent(baseSpec(fake, { tools: ["bash"] }), {}, new AbortController().signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(JSON.stringify(fake.requests[1]?.messages)).toContain("local-shell-output");
});

test("[executor-seam] a spec with bashOperations runs every bash command through them", async () => {
  const calls: Call[] = [];
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "echo first" } }] },
    { toolCalls: [{ name: "bash", arguments: { command: "echo second" } }] },
    submit({ verdict: "v" }),
  ]);
  const spec = baseSpec(fake, {
    tools: ["bash"],
    bashOperations: recordingOperations(calls),
    limits: { stepTimeoutMs: 10_000, toolTimeoutMs: 5_000 },
  });
  const result = await runAgent(spec, {}, new AbortController().signal, {
    modelRuntime: fake.modelRuntime,
  });
  expect(result.status).toBe("completed");
  expect(calls.map((c) => c.command)).toEqual(["echo first", "echo second"]);
  expect(calls.every((c) => c.cwd === spec.cwd)).toBe(true);
  expect(JSON.stringify(fake.requests[2]?.messages)).toContain("seam-output for echo second");
});

test("[executor-seam] bashOperations still runs under the toolTimeoutMs deadline", async () => {
  const calls: Call[] = [];
  const fake = await fakeRun([
    { toolCalls: [{ name: "bash", arguments: { command: "slow", timeout: 60 } }] },
    submit({ verdict: "v" }),
  ]);
  await runAgent(
    baseSpec(fake, {
      tools: ["bash"],
      bashOperations: recordingOperations(calls),
      limits: { stepTimeoutMs: 20_000, toolTimeoutMs: 400 },
    }),
    {},
    new AbortController().signal,
    { modelRuntime: fake.modelRuntime },
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.timeout).toBeLessThanOrEqual(0.4);
});
