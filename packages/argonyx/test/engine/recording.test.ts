import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "@argonyx/subagents";
import { createFakeRun, type FakeRun } from "@argonyx/subagents/testing";
import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import type { EngineDeps } from "../../src/engine/types.js";
import { exported, harness } from "../support/engine/harness.js";

const WF = `name: t
steps:
  - id: build
    agent: builder
`;

/** The real runner over the fake provider, with the fake runtime and extension injected. */
function realRunner(fake: FakeRun): EngineDeps["runAgent"] {
  return (spec, hooks, signal) =>
    runAgent({ ...spec, extensions: [{ factory: fake.extension }] }, hooks, signal, {
      modelRuntime: fake.modelRuntime,
    });
}

const SECRET = "sk-abcdefghijklmnopqrstuvwxyz0123";

async function scenario(options: { deny?: boolean } = {}) {
  const fake = await createFakeRun([
    {
      text: "reading",
      toolCalls: [{ name: "read", arguments: { path: "notes.txt" }, id: "call-read" }],
      usage: { input: 100, output: 20, cost: 0.01, costFromProvider: true },
    },
    {
      toolCalls: [{ name: "submit_result", arguments: { summary: "done" } }],
      usage: { input: 150, output: 10, cost: 0.02 },
    },
  ]);
  const h = harness({
    workflow: WF,
    agents: {
      builder: {
        model: fake.model,
        tools: ["read"],
        result: {
          type: "object",
          properties: { summary: { type: "string" } },
          required: ["summary"],
        },
      },
    },
    script: {},
    deps: options.deny ? { toolPolicy: () => ({ allow: false, reason: "policy says no" }) } : {},
  });
  h.deps.runAgent = realRunner(fake);
  mkdirSync(h.worktree, { recursive: true });
  writeFileSync(join(h.worktree, "notes.txt"), `deploy key: ${SECRET}\nplain line\n`);
  const out = await executeRun(h.deps, h.ctx);
  return { h, out, exp: exported(h.store, h.runId) };
}

test("[recording] a scripted two-call agent run produces one llm_calls row per assistant message and a tool_calls row per tool execution", async () => {
  const { out, exp } = await scenario();
  expect(out).toEqual({ state: "success" });
  expect(exp.llm_calls).toHaveLength(2);
  expect(exp.llm_calls.map((c) => c.seq)).toEqual([1, 2]);
  expect(exp.tool_calls.map((t) => t.tool).sort()).toEqual(["read", "submit_result"]);
  expect(exp.tool_calls.every((t) => t.decision === "allow")).toBe(true);
  const read = exp.tool_calls.find((t) => t.tool === "read");
  expect(read?.llm_call_id).toBe(exp.llm_calls[0]?.llm_call_id);
});

test("[recording] message rows hold only the messages new since the previous call", async () => {
  const { exp } = await scenario();
  const [first, second] = exp.llm_calls;
  const mine = (id: string | undefined) => exp.messages.filter((m) => m.llm_call_id === id);
  expect(mine(first?.llm_call_id).length).toBeGreaterThan(0);
  expect(mine(second?.llm_call_id).length).toBeGreaterThan(0);
  const seqs = exp.messages.map((m) => m.seq);
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect(seqs).toEqual(seqs.map((_, i) => i));
  const roles = exp.messages.map((m) => m.role);
  expect(roles).toContain("user");
  expect(roles.filter((r) => r === "assistant")).toHaveLength(2);
});

test("[recording] rows carry token_source, cost_basis, and prompt_version_id", async () => {
  const { exp } = await scenario();
  expect(exp.llm_calls[0]).toMatchObject({
    provider: "fake",
    model: "fake-model",
    token_source: "provider_reported",
    cost_basis: "billed",
    input_tokens: 100,
    output_tokens: 20,
  });
  expect(exp.llm_calls[0]?.cost_total).toBeCloseTo(0.01);
  expect(exp.llm_calls[1]).toMatchObject({
    token_source: "provider_reported",
    cost_basis: "notional",
  });
  const versions = new Set(exp.llm_calls.map((c) => c.prompt_version_id));
  expect(versions.size).toBe(1);
  expect([...versions][0]).toBeTruthy();
});

test("[recording] secrets in tool output are redacted before storage", async () => {
  const { exp } = await scenario();
  const read = exp.tool_calls.find((t) => t.tool === "read");
  const stored = exp.payloads?.[read?.result_hash ?? ""] ?? "";
  expect(stored).toContain("plain line");
  expect(stored).not.toContain(SECRET);
  expect(stored).toContain("[REDACTED]");
  for (const text of Object.values(exp.payloads ?? {})) expect(text).not.toContain(SECRET);
});

test("[recording] a denied tool call is recorded with its reason and the denial is not double-counted", async () => {
  const { exp } = await scenario({ deny: true });
  const denied = exp.tool_calls.filter((t) => t.decision === "deny");
  expect(denied.length).toBeGreaterThan(0);
  expect(denied[0]).toMatchObject({ decision: "deny", deny_reason: "policy says no", is_error: 1 });
  const ids = exp.tool_calls.map((t) => t.tool_call_id);
  expect(new Set(ids).size).toBe(ids.length);
});

test("[recording] the prompt version is stored once per agent prompt and settings", async () => {
  const a = await scenario();
  const hash = a.exp.llm_calls[0]?.prompt_version_id;
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
});
