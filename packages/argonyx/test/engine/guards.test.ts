import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { exported, harness } from "../support/engine/harness.js";

const WF = (guards: string, extra = "") => `name: t
punch_outs:
  review: { message: "A human must decide" }
steps:
  - id: build
    agent: builder
${extra}    guards:
${guards}
`;

test("[guards-apply] a retry verdict re-runs the step with the reason as feedback within max_attempts", async () => {
  const h = harness({
    workflow: WF("      post: [quality]"),
    script: { builder: [{ ok: { n: 1 } }, { ok: { n: 2 } }] },
    guards: {
      quality: [
        { outcome: "retry", reason: "tests are missing" },
        { outcome: "pass", reason: "fine" },
      ],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.calls).toHaveLength(2);
  expect(h.scripted.calls[1]?.task).toContain("## feedback\ntests are missing");
});

test("[guards-apply] a retry verdict that never passes exhausts max_attempts and fails the run", async () => {
  const h = harness({
    workflow: WF("      post: [quality]"),
    script: { builder: [{ ok: {} }] },
    guards: { quality: [{ outcome: "retry", reason: "still wrong" }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed" });
  expect(h.scripted.calls).toHaveLength(3);
});

test("[guards-apply] fail ends the run with the origin step", async () => {
  const h = harness({
    workflow: WF("      post: [scope]"),
    script: { builder: [{ ok: {} }] },
    guards: { scope: [{ outcome: "fail", reason: "touched a protected path" }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  const row = exported(h.store, h.runId).steps.at(-1);
  expect(out).toMatchObject({ state: "failed", originStepId: row?.step_id });
  expect(out.state === "failed" ? out.reason : "").toContain("touched a protected path");
  expect(h.scripted.calls).toHaveLength(1);
});

test("[guards-apply] pass continues to the next step", async () => {
  const h = harness({
    workflow: `${WF("      post: [scope]")}  - id: next
    agent: after
`,
    script: { builder: [{ ok: {} }], after: [{ ok: {} }] },
    guards: { scope: [{ outcome: "pass", reason: "in scope" }] },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("after")).toHaveLength(1);
});

test("[guards-apply] a punch_out verdict naming an undeclared punch-out fails the run", async () => {
  const h = harness({
    workflow: WF("      post: [risky]"),
    script: { builder: [{ ok: {} }] },
    guards: { risky: [{ outcome: "punch_out", reason: "looks risky", punchOut: "nowhere" }] },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "undeclared_punch_out:nowhere",
  });
  expect(h.store.getRunState(h.runId)).toBe("failed");
});

test("[guards-apply] a punch_out verdict that names no punch-out fails the run", async () => {
  const h = harness({
    workflow: WF("      post: [risky]"),
    script: { builder: [{ ok: {} }] },
    guards: { risky: [{ outcome: "punch_out", reason: "?" }] },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "failed" });
});

test("[guards-apply] a punch_out verdict naming a declared punch-out pauses the run", async () => {
  const h = harness({
    workflow: WF("      post: [risky]"),
    script: { builder: [{ ok: {} }] },
    guards: { risky: [{ outcome: "punch_out", reason: "looks risky", punchOut: "review" }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({
    state: "paused",
    punchOut: "review",
    message: "A human must decide",
  });
  expect(h.store.getRunState(h.runId)).toBe("paused");
});

test("[guards-apply] every verdict is recorded with its evidence payload", async () => {
  const evidence = { files: ["a.ts"], detail: { n: 2 } };
  const h = harness({
    workflow: WF("      pre: [prep]\n      post: [quality]"),
    script: { builder: [{ ok: {} }] },
    guards: {
      prep: [{ outcome: "pass", reason: "ready" }],
      quality: [{ outcome: "pass", reason: "good", evidence }],
    },
  });
  await executeRun(h.deps, h.ctx);
  const exp = exported(h.store, h.runId);
  expect(exp.guard_results.map((g) => [g.guard, g.phase, g.outcome, g.reason])).toEqual([
    ["prep", "pre", "pass", "ready"],
    ["quality", "post", "pass", "good"],
  ]);
  const withEvidence = exp.guard_results.find((g) => g.guard === "quality");
  expect(JSON.parse(exp.payloads?.[withEvidence?.evidence_hash ?? ""] ?? "null")).toEqual(evidence);
});

test("[guards-apply] pre guards run before the agent and merge addInputs into the task", async () => {
  const h = harness({
    workflow: WF("      pre: [prep]"),
    script: { builder: [{ ok: {} }] },
    guards: {
      prep: [{ outcome: "pass", reason: "ok", addInputs: { gate_results: "lint: pass" } }],
    },
  });
  await executeRun(h.deps, h.ctx);
  expect(h.scripted.calls[0]?.task).toContain("## gate_results\nlint: pass");
});

test("[guards-apply] a pre guard that fails stops the run before any runner call", async () => {
  const h = harness({
    workflow: WF("      pre: [prep]"),
    script: { builder: [{ ok: {} }] },
    guards: { prep: [{ outcome: "fail", reason: "no worktree" }] },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("failed");
  expect(h.scripted.calls).toHaveLength(0);
});

test("[guards-apply] an unresolvable guard fails the run", async () => {
  const h = harness({
    workflow: WF("      post: [ghost]"),
    script: { builder: [{ ok: {} }] },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "unknown_guard:ghost",
  });
});

test("[guards-apply] the gates shorthand expands into gates_run (pre) and gates_verify (post)", async () => {
  const h = harness({
    workflow: `name: t
steps:
  - id: build
    agent: builder
    gates: final
`,
    script: { builder: [{ ok: {} }] },
    guards: {
      "gates_run:final": [{ outcome: "pass", reason: "ran" }],
      "gates_verify:final": [{ outcome: "pass", reason: "verified" }],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const seen = (
    h.deps.guards as unknown as { seen: Array<{ name: string; input: { phase: string } }> }
  ).seen;
  expect(seen.map((s) => [s.name, s.input.phase])).toEqual([
    ["gates_run:final", "pre"],
    ["gates_verify:final", "post"],
  ]);
});

test("[guards-apply] one worktree snapshot is taken per step and handed to the guards of every attempt", async () => {
  let taken = 0;
  const h = harness({
    workflow: WF("      post: [quality]"),
    script: { builder: [{ ok: {} }, { ok: {} }] },
    guards: {
      quality: [
        { outcome: "retry", reason: "again" },
        { outcome: "pass", reason: "ok" },
      ],
    },
    deps: { snapshot: async () => ({ head: `sha${++taken}`, files: {} }) },
  });
  await executeRun(h.deps, h.ctx);
  expect(taken).toBe(1);
  const seen = (
    h.deps.guards as unknown as { seen: Array<{ input: { snapshotBefore?: { head: string } } }> }
  ).seen;
  expect(seen.map((s) => s.input.snapshotBefore?.head)).toEqual(["sha1", "sha1"]);
});

test("[guards-apply] a guard cannot be named, skipped, or reordered by agent output", async () => {
  const h = harness({
    workflow: WF("      post: [first, second]"),
    script: { builder: [{ ok: { guards: [], skip_guards: true, post: ["second"] } }] },
    guards: {
      first: [{ outcome: "pass", reason: "1" }],
      second: [{ outcome: "pass", reason: "2" }],
    },
  });
  await executeRun(h.deps, h.ctx);
  const seen = (h.deps.guards as unknown as { seen: Array<{ name: string }> }).seen;
  expect(seen.map((s) => s.name)).toEqual(["first", "second"]);
});
