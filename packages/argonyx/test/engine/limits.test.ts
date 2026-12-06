import { expect, test } from "vitest";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { effectiveStepTimeout, lowered } from "../../src/engine/limits.js";
import {
  agent,
  exported,
  harness,
  limits,
  runEvents,
  workflow,
} from "../support/engine/harness.js";

const ok = { ok: {} };
const ONE = `name: t
steps:
  - id: build
    agent: builder
`;
const src = (value: number, locator = "settings.yaml: limits.defaults") => ({
  value,
  source: "user_settings" as const,
  locator,
});

test("[limits-cancel] exceeding max_step_executions fails the run with step_cap_exceeded and never punches out", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  review: { message: "?" }
steps:
  - loop: lp
    max_iterations: 10
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: review
    steps:
      - id: work
        agent: worker
`,
    script: { worker: [{ ok: { status: "more" } }] },
    limits: { max_step_executions: src(4, "settings.yaml: limits.defaults.max_step_executions") },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed", reason: "step_cap_exceeded" });
  expect(runEvents(h.store, h.runId, "paused")).toHaveLength(0);
  expect(h.store.getRunState(h.runId)).toBe("failed");
  // The step that hit the cap is the origin.
  const rows = exported(h.store, h.runId).steps;
  expect(out.state === "failed" ? out.originStepId : "").toBe(rows.at(-1)?.step_id);
});

test("[limits-cancel] a step cap hit after a resume still fails the run and never punches out", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  stop: { message: "Stop" }
steps:
  - id: gate
    punch_out: stop
  - id: a
    agent: alpha
  - id: b
    agent: alpha
`,
    script: { alpha: [ok] },
    limits: { max_step_executions: src(2) },
  });
  await executeRun(h.deps, h.ctx);
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toMatchObject({
    state: "failed",
    reason: "step_cap_exceeded",
  });
});

test("[limits-cancel] hitting the step cap records a limit event and logs the full notice naming the limit, value, source, effect, and what to change", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - id: a
    agent: alpha
  - id: b
    agent: alpha
`,
    script: { alpha: [ok] },
    limits: { max_step_executions: src(1, "settings.yaml: limits.defaults.max_step_executions") },
  });
  const out = await executeRun(h.deps, h.ctx);
  const events = h.store.recentLimitEvents("p1");
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    run_id: h.runId,
    limit_key: "max_step_executions",
    value: "1",
    source: "user_settings",
    locator: "settings.yaml: limits.defaults.max_step_executions",
  });
  const text = h.store.getPayload(events[0]?.notice_hash ?? "") ?? "";
  expect(text).toContain("LIMIT HIT: step executions per run (max_step_executions)");
  expect(text).toContain("settings.yaml: limits.defaults.max_step_executions");
  expect(text).toContain("Effect:");
  expect(text).toContain("raise limits.defaults.max_step_executions");
  expect(h.warnings).toContain(text);
  expect(out.state === "failed" ? out.notices : []).toEqual([text]);
});

test("[limits-cancel] hitting a step timeout records a limit event and logs the notice with the source file and key", async () => {
  const h = harness({
    workflow: ONE,
    agents: { builder: { timeoutSeconds: 120 } },
    script: { builder: [{ timeout: true }, ok] },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const [event] = h.store.recentLimitEvents("p1");
  expect(event).toMatchObject({
    limit_key: "step_timeout_seconds",
    value: "120",
    source: "agent",
    locator: "agents/builder/agent.md: timeout_seconds",
    ceiling: "7200",
  });
  const text = h.store.getPayload(event?.notice_hash ?? "") ?? "";
  expect(text).toContain("LIMIT HIT: step timeout (step_timeout_seconds)");
  expect(text).toContain("Where: run ");
  expect(text).toContain("(agent builder)");
  expect(text).toContain(
    "Limit: 120 seconds, set by agents/builder/agent.md: timeout_seconds (ceiling 7200)",
  );
  expect(text).toContain("2 attempts remain");
  expect(text).toContain("limits.ceilings.step_timeout_seconds (7200)");
  expect(h.warnings).toContain(text);
});

test("[limits-cancel] a step timeout never exceeds the configured ceiling", async () => {
  const h = harness({
    workflow: ONE,
    agents: { builder: { timeoutSeconds: 99_999 } },
    script: { builder: [ok] },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.calls[0]?.limits.stepTimeoutMs).toBe(7200 * 1000);
});

test("[limits-cancel] a step's own timeout beats the agent's, and a workflow or project value can only lower it", () => {
  const a = agent("builder", { timeoutSeconds: 300 });
  const step = (timeoutSeconds?: number) =>
    ({
      kind: "agent",
      id: "build",
      agent: "builder",
      commit: false,
      context: "fresh",
      ...(timeoutSeconds ? { timeoutSeconds } : {}),
    }) as never;
  const defaults = limits().step_timeout_seconds;
  expect(effectiveStepTimeout(defaults, step(), agent("builder"), "w").value).toBe(600);
  expect(effectiveStepTimeout(defaults, step(), a, "w")).toMatchObject({
    value: 300,
    source: "agent",
  });
  expect(effectiveStepTimeout(defaults, step(100), a, "w")).toMatchObject({
    value: 100,
    source: "step",
    locator: "w",
  });
  const lowerDefault = {
    ...defaults,
    value: 200,
    source: "workflow" as const,
    locator: "workflow.yaml: limits.step_timeout_seconds",
  };
  expect(effectiveStepTimeout(lowerDefault, step(), a, "w")).toMatchObject({
    value: 200,
    source: "workflow",
  });
  expect(effectiveStepTimeout(lowerDefault, step(100), a, "w").value).toBe(100);
  // A plain settings default is a base, not a ceiling on an agent's own value.
  expect(effectiveStepTimeout({ ...defaults, value: 50 }, step(), a, "w").value).toBe(300);
});

test("[limits-cancel] lowered keeps the resolved limit unless the step's own value is lower", () => {
  const resolved = limits().max_iterations;
  expect(lowered(resolved, undefined)).toBe(resolved);
  expect(lowered(resolved, { value: 9, locator: "x" })).toBe(resolved);
  expect(lowered(resolved, { value: 2, locator: "wf: loop qa.max_iterations" })).toMatchObject({
    value: 2,
    source: "step",
    locator: "wf: loop qa.max_iterations",
    ceiling: 20,
  });
});

test("[limits-cancel] aborting the signal finishes the run cancelled and records the in-flight step as cancelled", async () => {
  const h = harness({ workflow: ONE, script: { builder: [{ hang: true }] } });
  const running = executeRun(h.deps, h.ctx);
  await new Promise((r) => setTimeout(r, 20));
  h.controller.abort();
  expect(await running).toEqual({ state: "cancelled" });
  const [row] = exported(h.store, h.runId).steps;
  expect(row?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "cancelled" });
  expect(h.store.getRunState(h.runId)).toBe("cancelled");
});

test("[limits-cancel] the signal is checked before each step", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - id: a
    agent: alpha
  - id: b
    agent: alpha
`,
    script: { alpha: [ok] },
    deps: {},
  });
  const original = h.deps.runAgent;
  h.deps.runAgent = (async (spec, hooks, signal, options) => {
    const result = await original(spec, hooks, signal, options);
    h.controller.abort();
    return result;
  }) as typeof original;
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "cancelled" });
  expect(h.scripted.calls).toHaveLength(1);
});

test("[limit-notices] a notice is emitted once when a budget is exhausted, not on every retry", async () => {
  const h = harness({ workflow: ONE, script: { builder: [{ invalid: ["bad"] }] } });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(h.scripted.calls).toHaveLength(3);
  const events = h.store.recentLimitEvents("p1");
  expect(events.map((e) => e.limit_key)).toEqual(["max_attempts"]);
  expect(h.warnings).toHaveLength(1);
  const text = h.store.getPayload(events[0]?.notice_hash ?? "") ?? "";
  expect(text).toContain("LIMIT HIT: attempts per step (max_attempts)");
  expect(text).toContain(
    "Limit: 3 attempts, set by settings.yaml: limits.defaults.max_attempts (ceiling 10)",
  );
  expect(out.state === "failed" ? out.notices : []).toEqual([text]);
});

test("[limit-notices] a loop exhaustion notice is recorded once and carried by the pause outcome", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  review: { message: "Stuck" }
steps:
  - loop: qa
    max_iterations: 2
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: review
    steps:
      - id: work
        agent: worker
`,
    script: { worker: [{ ok: { status: "more" } }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("paused");
  const events = h.store.recentLimitEvents("p1");
  expect(events.map((e) => e.limit_key)).toEqual(["max_iterations"]);
  const text = h.store.getPayload(events[0]?.notice_hash ?? "") ?? "";
  expect(text).toContain(
    "Limit: 2 iterations, set by workflows/t/workflow.yaml: loop qa.max_iterations (ceiling 20)",
  );
  expect(text).toContain("paused at punch-out review");
  expect(out.state === "paused" ? out.notices : []).toEqual([text]);
});

test("[limit-notices] a workflow loop bound above the resolved limit is lowered to it", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - loop: qa
    max_iterations: 50
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: work
        agent: worker
`,
    script: { worker: [{ ok: { status: "more" } }] },
    limits: { max_iterations: src(2, "settings.yaml: limits.defaults.max_iterations") },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.callsFor("worker")).toHaveLength(2);
  expect(workflow(`name: t\nsteps: []`).steps).toEqual([]);
});
