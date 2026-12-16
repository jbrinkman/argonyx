import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { exported, harness, startedKeys } from "../support/engine/harness.js";

const LOOP = (max: number, onExhausted = "fail") => `name: t
punch_outs:
  review: { message: "Loop needs a human" }
steps:
  - id: setup
    agent: prep
  - loop: qa
    max_iterations: ${max}
    until: "\${{ steps.check-it.result.status == 'done' }}"
    on_exhausted: ${onExhausted}
    steps:
      - id: work
        agent: worker
      - id: check-it
        agent: checker
  - id: wrap
    agent: after
`;
const replies = (...statuses: string[]) => statuses.map((status) => ({ ok: { status } }));

test("[loops] a loop whose until becomes true stops", async () => {
  const h = harness({
    workflow: LOOP(5),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more", "done"),
      after: [{ ok: {} }],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("worker")).toHaveLength(2);
  expect(h.scripted.callsFor("after")).toHaveLength(1);
});

test("[loops] a loop that never reaches until stops at max_iterations and applies on_exhausted", async () => {
  const h = harness({
    workflow: LOOP(3),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more"),
      after: [{ ok: {} }],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed", reason: "loop_exhausted:qa" });
  expect(h.scripted.callsFor("worker")).toHaveLength(3);
  expect(h.scripted.callsFor("after")).toHaveLength(0);
});

test("[loops] a loop exhausted with a punch-out name pauses at that punch-out", async () => {
  const h = harness({
    workflow: LOOP(2, "review"),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more"),
      after: [{ ok: {} }],
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "paused", punchOut: "review", message: "Loop needs a human" });
});

test("[loops] inner step paths include the loop name and iteration", async () => {
  const h = harness({
    workflow: LOOP(5),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more", "done"),
      after: [{ ok: {} }],
    },
  });
  await executeRun(h.deps, h.ctx);
  const paths = exported(h.store, h.runId).steps.map((s) => `${s.step_key}=${s.path}`);
  expect(paths).toEqual([
    "setup=0",
    "qa=1",
    "work=1/qa/1/0",
    "check-it=1/qa/1/1",
    "work=1/qa/2/0",
    "check-it=1/qa/2/1",
    "wrap=2",
  ]);
  const steps = exported(h.store, h.runId).steps;
  const loopRow = steps.find((s) => s.step_key === "qa");
  expect(steps.find((s) => s.path === "1/qa/2/0")?.parent_step_id).toBe(loopRow?.step_id);
});

test("[loops] a step inside a loop is visible to later steps outside it, as its latest iteration", async () => {
  const h = harness({
    workflow: `${LOOP(5)}    inputs:
      last: "\${{ steps.work.artifact }}"
`,
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: { artifact: "first pass" } }, { ok: { artifact: "second pass" } }],
      checker: replies("more", "done"),
      after: [{ ok: {} }],
    },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.callsFor("after")[0]?.task).toContain("## last\nsecond pass");
});

test("[loops] a loop is one step execution for the cap and every inner step counts too", async () => {
  const h = harness({
    workflow: LOOP(5),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more", "done"),
      after: [{ ok: {} }],
    },
    // setup 1 + loop 1 + 2 iterations x 2 inner + wrap 1 = 7 executions.
    limits: {
      max_step_executions: { value: 7, source: "user_settings", locator: "settings.yaml" },
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(startedKeys(h.store, h.runId)).toHaveLength(7);

  const tight = harness({
    workflow: LOOP(5),
    script: {
      prep: [{ ok: {} }],
      worker: [{ ok: {} }],
      checker: replies("more", "done"),
      after: [{ ok: {} }],
    },
    limits: {
      max_step_executions: { value: 6, source: "user_settings", locator: "settings.yaml" },
    },
  });
  expect(await executeRun(tight.deps, tight.ctx)).toMatchObject({
    state: "failed",
    reason: "step_cap_exceeded",
  });
});

test("[loops] counters for steps inside a loop start fresh in each iteration", async () => {
  // Each iteration's `work` fails once and then succeeds; with max_attempts 2 that only works if
  // attempts are counted per iteration.
  let call = 0;
  const h = harness({
    workflow: LOOP(5),
    script: {
      prep: [{ ok: {} }],
      worker: [() => (++call % 2 === 1 ? { invalid: ["flaky"] } : { ok: {} })],
      checker: replies("more", "more", "done"),
      after: [{ ok: {} }],
    },
    limits: { max_attempts: { value: 2, source: "user_settings", locator: "settings.yaml" } },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("worker")).toHaveLength(6);
});

test("[loops] an if on a loop skips the whole loop", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - id: gate
    check: gate
  - loop: qa
    if: "\${{ steps.gate.result.status == 'open' }}"
    max_iterations: 2
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: work
        agent: worker
`,
    checks: { gate: async () => ({ status: "closed", findings: [] }) },
    script: { worker: replies("done") },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("worker")).toHaveLength(0);
});

test("[loops] a step that fails inside the loop body finishes the loop row failed, and a pause leaves it open", async () => {
  const failing = harness({
    workflow: LOOP(5),
    script: { prep: [{ ok: {} }], worker: [{ invalid: ["bad"] }], checker: replies("done") },
    limits: { max_attempts: { value: 1, source: "user_settings", locator: "settings.yaml" } },
  });
  const out = await executeRun(failing.deps, failing.ctx);
  expect(out.state).toBe("failed");
  const loopRow = exported(failing.store, failing.runId).steps.find((s) => s.kind === "loop");
  expect(loopRow?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "failed" });

  const paused = harness({
    workflow: `name: t
punch_outs:
  ask: { message: "Ask" }
steps:
  - loop: qa
    max_iterations: 3
    until: "\${{ steps.check-it.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: gate
        punch_out: ask
      - id: check-it
        agent: checker
`,
    script: { checker: replies("done") },
  });
  expect((await executeRun(paused.deps, paused.ctx)).state).toBe("paused");
  const openRow = exported(paused.store, paused.runId).steps.find((s) => s.kind === "loop");
  expect(openRow?.events.some((e) => e.kind === "finished")).toBe(false);
});

// [engine-conditions] a loop body step reads a later step of its loop: false on iteration 1, the previous iteration's result after.
test("[loops] a loop body step reads a later step of the same loop from the previous iteration", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - loop: qa
    max_iterations: 3
    until: "\${{ steps.review.result.status == 'pass' }}"
    on_exhausted: fail
    steps:
      - id: fix
        agent: fixer
        if: "\${{ steps.review.result.status == 'fail' }}"
      - id: review
        agent: checker
`,
    script: {
      fixer: [{ ok: {} }, { ok: {} }],
      checker: replies("fail", "fail", "pass"),
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  // Iteration 1 has no review result, so fix is skipped; iterations 2 and 3 read the earlier fail.
  expect(h.scripted.callsFor("fixer")).toHaveLength(2);
  expect(h.scripted.callsFor("checker")).toHaveLength(3);
});

// [engine-conditions] the "false on the first iteration" rule holds for every invocation of a loop.
test("[loops] an inner loop that starts again in a later outer iteration does not read the later step's result from its earlier invocation", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - loop: outer
    max_iterations: 2
    until: "\${{ steps.last.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - loop: inner
        max_iterations: 2
        until: "\${{ steps.review.result.status == 'pass' }}"
        on_exhausted: fail
        steps:
          - id: note
            agent: noter
            if: "\${{ steps.review.result.status == 'pass' }}"
          - id: review
            agent: checker
      - id: last
        agent: closer
`,
    script: {
      noter: [{ ok: {} }],
      checker: replies("pass", "pass"),
      closer: replies("more", "done"),
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  expect(h.scripted.callsFor("checker")).toHaveLength(2);
  // Each invocation of the inner loop starts with no result for `review`, so `note` never runs.
  expect(h.scripted.callsFor("noter")).toHaveLength(0);
});
