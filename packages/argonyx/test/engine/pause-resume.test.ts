import { expect, test } from "vitest";
import { executeRun, resumeRun } from "../../src/engine/interpreter.js";
import { exported, harness, runEvents, startedKeys } from "../support/engine/harness.js";

const ok = { ok: {} };
const status = (...values: string[]) => values.map((s) => ({ ok: { status: s } }));

const SIMPLE = `name: t
punch_outs:
  approve-plan: { message: "Approve the plan?" }
steps:
  - id: plan-it
    agent: planner
  - id: gate
    punch_out: approve-plan
  - id: build
    agent: builder
`;

test("[pause-resume] a punch-out step returns paused with the run in the paused state and a resume position stored", async () => {
  const h = harness({ workflow: SIMPLE, script: { planner: [ok], builder: [ok] } });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({
    state: "paused",
    punchOut: "approve-plan",
    message: "Approve the plan?",
  });
  expect(h.store.getRunState(h.runId)).toBe("paused");
  const [paused] = runEvents(h.store, h.runId, "paused");
  expect(paused?.punch_out).toBe("approve-plan");
  expect(JSON.parse(paused?.detail ?? "{}")).toMatchObject({
    punch_out: "approve-plan",
    message: "Approve the plan?",
    resume: { kind: "continue", path: "1" },
  });
  expect(h.scripted.callsFor("builder")).toHaveLength(0);
  const gate = exported(h.store, h.runId).steps.find((s) => s.step_key === "gate");
  expect(gate?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "punched_out" });
});

test("[pause-resume] approval of a continue punch-out resumes after it, records the actor, and shows the human's comments to later steps", async () => {
  const h = harness({ workflow: SIMPLE, script: { planner: [ok], builder: [ok] } });
  await executeRun(h.deps, h.ctx);
  const out = await resumeRun(h.deps, h.ctx, {
    kind: "approved",
    actor: "alice",
    comments: ["Use the existing exporter."],
  });
  expect(out).toEqual({ state: "success" });
  expect(startedKeys(h.store, h.runId)).toEqual(["plan-it", "gate", "build"]);
  expect(h.scripted.callsFor("planner")).toHaveLength(1);
  expect(runEvents(h.store, h.runId, "approved")[0]?.actor).toBe("alice");
  expect(runEvents(h.store, h.runId, "resumed")).toHaveLength(1);
  expect(runEvents(h.store, h.runId, "budget_granted")).toHaveLength(0);
  expect(h.ctx.input.comments).toEqual(["Use the existing exporter."]);
  expect(h.scripted.callsFor("builder")[0]?.task).toContain("Use the existing exporter.");
  expect(h.store.getRunState(h.runId)).toBe("success");
});

test("[pause-resume] results and artifacts from before the pause are available after resume", async () => {
  const h = harness({
    workflow: `${SIMPLE}    inputs:
      plan: "\${{ steps.plan-it.artifact }}"
`,
    script: { planner: [{ ok: { artifact: "THE PLAN" } }], builder: [ok] },
  });
  await executeRun(h.deps, h.ctx);
  await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(h.scripted.callsFor("builder")[0]?.task).toContain("## plan\nTHE PLAN");
});

test("[pause-resume] the artifact of a plan step from before the pause is available after resume", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  approve-plan: { message: "Approve the plan?" }
steps:
  - id: plan-it
    plan:
      planner: planner
      reviewers: []
      max_rounds: 2
      on_exhausted: fail
  - id: gate
    punch_out: approve-plan
  - id: build
    agent: builder
    inputs:
      plan: "\${{ steps.plan-it.artifact }}"
`,
    script: { builder: [ok] },
    handlers: {
      plan: async () => ({ kind: "completed", result: { status: "ok" }, artifact: "THE SPEC" }),
    },
  });
  await executeRun(h.deps, h.ctx);
  const out = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.callsFor("builder")[0]?.task).toContain("## plan\nTHE SPEC");
});

test("[pause-resume] rejection finishes the run failed with reason rejected", async () => {
  const h = harness({
    workflow: SIMPLE,
    script: { planner: [ok], builder: [ok] },
  });
  await executeRun(h.deps, h.ctx);
  const out = await resumeRun(h.deps, h.ctx, { kind: "rejected", actor: "bob", comments: ["No."] });
  expect(out).toMatchObject({ state: "failed", reason: "rejected" });
  expect(h.store.getRunState(h.runId)).toBe("failed");
  expect(runEvents(h.store, h.runId, "rejected")[0]?.actor).toBe("bob");
  expect(h.scripted.callsFor("builder")).toHaveLength(0);
});

test("[pause-resume] rejection runs the on_failure actions", async () => {
  const h = harness({
    workflow: `${SIMPLE}on_failure:\n  actions: [notify]\n`,
    script: { planner: [ok] },
    actions: { notify: { ok: true } },
  });
  await executeRun(h.deps, h.ctx);
  await resumeRun(h.deps, h.ctx, { kind: "rejected" });
  const calls = (
    h.deps.actions as unknown as { calls: Array<{ name: string; failure?: { reason: string } }> }
  ).calls;
  expect(calls).toMatchObject([{ name: "notify", failure: { reason: "rejected" } }]);
});

test("[pause-resume] resuming a run that is not paused returns an error value", async () => {
  const h = harness({ workflow: SIMPLE, script: { planner: [ok], builder: [ok] } });
  const running = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(running).toMatchObject({ state: "error" });
  await executeRun(h.deps, h.ctx);
  await resumeRun(h.deps, h.ctx, { kind: "approved" });
  const finished = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(finished).toMatchObject({ state: "error" });
  expect(finished.state === "error" ? finished.error : "").toContain("not paused");
});

test("[pause-resume] counters persist across resume and are not reset except by a grant", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  stop: { message: "Stop" }
steps:
  - id: one
    agent: alpha
  - id: gate
    punch_out: stop
  - id: two
    agent: beta
  - id: three
    agent: gamma
`,
    script: { alpha: [ok], beta: [ok], gamma: [ok] },
    // one(1) + gate(2) before the pause; two(3) after; three would be the 4th.
    limits: {
      max_step_executions: { value: 3, source: "user_settings", locator: "settings.yaml" },
    },
  });
  await executeRun(h.deps, h.ctx);
  const out = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(out).toMatchObject({ state: "failed", reason: "step_cap_exceeded" });
  expect(h.scripted.callsFor("gamma")).toHaveLength(0);
});

const EXHAUST = (max: number) => `name: t
punch_outs:
  review: { message: "Loop is stuck; allow more rounds?" }
steps:
  - loop: qa
    max_iterations: ${max}
    until: "\${{ steps.check-it.result.status == 'done' }}"
    on_exhausted: review
    steps:
      - id: work
        agent: worker
      - id: check-it
        agent: checker
  - id: wrap
    agent: after
`;

test("[pause-resume] approval of an on_exhausted punch-out grants one fresh budget, records budget_granted with actor, and re-enters the exhausted construct", async () => {
  const h = harness({
    workflow: EXHAUST(2),
    // Iterations 1 and 2 fail; the granted budget allows iterations 3 and 4; iteration 3 succeeds.
    script: { worker: [ok], checker: status("more", "more", "done"), after: [ok] },
  });
  const first = await executeRun(h.deps, h.ctx);
  expect(first).toMatchObject({ state: "paused", punchOut: "review" });
  const [paused] = runEvents(h.store, h.runId, "paused");
  expect(JSON.parse(paused?.detail ?? "{}").resume).toEqual({
    kind: "retry",
    path: "0",
    budgetKey: "0",
  });

  const out = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "carol" });
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.callsFor("worker")).toHaveLength(3);
  const [grant] = runEvents(h.store, h.runId, "budget_granted");
  expect(grant?.actor).toBe("carol");
  expect(grant?.at).toBeTruthy();
  expect(JSON.parse(grant?.detail ?? "{}")).toMatchObject({ budgetKey: "0", iterations: 2 });
  // The loop is re-entered: its row is reused and iteration numbering continues.
  const paths = exported(h.store, h.runId).steps.map((s) => s.path);
  expect(paths).toContain("0/qa/3/0");
  expect(paths.filter((p) => p === "0")).toHaveLength(1);
});

test("[pause-resume] a grant is one fresh budget only: the construct can exhaust and pause again", async () => {
  const h = harness({
    workflow: EXHAUST(2),
    script: { worker: [ok], checker: status("more"), after: [ok] },
  });
  await executeRun(h.deps, h.ctx);
  const second = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "carol" });
  expect(second).toMatchObject({ state: "paused", punchOut: "review" });
  expect(h.scripted.callsFor("worker")).toHaveLength(4);
  const third = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "carol" });
  expect(third).toMatchObject({ state: "paused" });
  expect(h.scripted.callsFor("worker")).toHaveLength(6);
  expect(runEvents(h.store, h.runId, "budget_granted")).toHaveLength(2);
});

test("[pause-resume] an exhausted agent step reached through a guard punch-out gets a fresh attempt budget on approval", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  review: { message: "Guard wants a human" }
steps:
  - id: build
    agent: builder
    guards:
      post: [risky]
`,
    script: { builder: [ok] },
    guards: {
      risky: [
        { outcome: "punch_out", reason: "needs eyes", punchOut: "review" },
        { outcome: "pass", reason: "fine now" },
      ],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "review" });
  const out = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "dana" });
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
  expect(runEvents(h.store, h.runId, "budget_granted")[0]?.actor).toBe("dana");
});

test("[pause-resume] a punch-out that is the last step of a loop body continues with the until check and the next iteration", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  review: { message: "Look at this round" }
steps:
  - loop: lp
    max_iterations: 5
    until: "\${{ steps.work.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: work
        agent: worker
      - id: look
        punch_out: review
  - id: wrap
    agent: after
`,
    script: { worker: status("more", "done"), after: [ok] },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused" });
  const [first] = runEvents(h.store, h.runId, "paused");
  expect(JSON.parse(first?.detail ?? "{}").resume).toEqual({ kind: "continue", path: "0/lp/1/1" });

  // Until is false after iteration 1: iteration 2 runs and pauses again at its own punch-out.
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toMatchObject({ state: "paused" });
  expect(h.scripted.callsFor("worker")).toHaveLength(2);
  // Until is true after iteration 2: the loop ends and the run continues.
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved" })).toEqual({ state: "success" });
  expect(h.scripted.callsFor("worker")).toHaveLength(2);
  expect(h.scripted.callsFor("after")).toHaveLength(1);
});

test("[pause-resume] on_exhausted inside a nested loop resumes into the right iteration of the right loop", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  review: { message: "Inner loop is stuck" }
steps:
  - id: start
    agent: starter
  - loop: outer
    max_iterations: 3
    until: "\${{ steps.finish.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: prepare
        agent: preparer
      - loop: inner
        max_iterations: 1
        until: "\${{ steps.probe.result.status == 'good' }}"
        on_exhausted: review
        steps:
          - id: probe
            agent: prober
      - id: finish
        agent: finisher
  - id: wrap
    agent: after
`,
    script: {
      starter: [ok],
      preparer: [ok],
      prober: status("bad", "good"),
      finisher: status("done"),
      after: [ok],
    },
  });
  const first = await executeRun(h.deps, h.ctx);
  expect(first).toMatchObject({ state: "paused", punchOut: "review" });
  const [paused] = runEvents(h.store, h.runId, "paused");
  expect(JSON.parse(paused?.detail ?? "{}").resume).toEqual({
    kind: "retry",
    path: "1/outer/1/1",
    budgetKey: "1/outer/1/1",
  });

  const out = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "erin" });
  expect(out).toEqual({ state: "success" });
  // The outer loop did not start a second iteration and `prepare` did not run again.
  expect(h.scripted.callsFor("preparer")).toHaveLength(1);
  expect(h.scripted.callsFor("prober")).toHaveLength(2);
  expect(h.scripted.callsFor("starter")).toHaveLength(1);
  const paths = exported(h.store, h.runId).steps.map((s) => s.path);
  expect(paths).toContain("1/outer/1/1/inner/2/0");
  expect(paths).toContain("1/outer/1/2");
  expect(paths.some((p) => p.startsWith("1/outer/2"))).toBe(false);
});

test("[pause-resume] a resumed run keeps working in the same worktree", async () => {
  const h = harness({ workflow: SIMPLE, script: { planner: [ok], builder: [ok] } });
  await executeRun(h.deps, h.ctx);
  await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(h.scripted.callsFor("planner")[0]?.cwd).toBe(h.worktree);
  expect(h.scripted.callsFor("builder")[0]?.cwd).toBe(h.worktree);
});

test("[pause-resume] a resume with a freshly built context restores the patched issue body and the comments from every earlier approval", async () => {
  const h = harness({
    workflow: `name: t
punch_outs:
  first: { message: "First?" }
  second: { message: "Second?" }
steps:
  - id: standardize
    actions: [standardize]
  - id: gate-one
    punch_out: first
  - id: middle
    agent: planner
  - id: gate-two
    punch_out: second
  - id: build
    agent: builder
`,
    script: { planner: [ok], builder: [ok] },
    actions: { standardize: { ok: true, inputPatch: { body: "STANDARDIZED BODY" } } },
  });
  await executeRun(h.deps, h.ctx);
  const second = await resumeRun(h.deps, h.ctx, { kind: "approved", comments: ["Answer one."] });
  expect(second).toMatchObject({ state: "paused", punchOut: "second" });

  // The human acts later, in a new process: the context is rebuilt from the original input only.
  const fresh = {
    ...h.ctx,
    input: { ...h.ctx.input, body: "Please add an export button.", comments: [] },
  };
  const out = await resumeRun(h.deps, fresh, { kind: "approved", comments: ["Answer two."] });
  expect(out).toEqual({ state: "success" });
  expect(fresh.input.body).toBe("Please add an export button.");
  expect(fresh.input.comments).toEqual(["Answer one.", "Answer two."]);
  const task = h.scripted.callsFor("builder")[0]?.task ?? "";
  expect(task).toContain("Please add an export button.");
  expect(task).not.toContain("STANDARDIZED BODY");
  expect(task).toContain("Answer one.");
  expect(task).toContain("Answer two.");
});

test("[pause-resume] resume restores the original issue text from the stored issue_body_updated record, and does not replay the stored body", async () => {
  const ORIGINAL = "Please add an export button that keeps the audit column.";
  const STANDARDIZED = "# Standardized\n\nThe rewritten issue body.";
  const h = harness({ workflow: SIMPLE, script: { planner: [ok], builder: [ok] } });
  await executeRun(h.deps, h.ctx);
  const fetched = h.ctx.input.body;
  expect(h.ctx.input.original).toBeUndefined();
  h.store.appendRunEvent({
    runId: h.runId,
    kind: "issue_body_updated",
    detail: {
      action: "update_issue",
      body_hash: h.store.putPayload(STANDARDIZED, "issue_body"),
      original_hash: h.store.putPayload(ORIGINAL, "original_issue"),
    },
  });
  await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(h.ctx.input.body).toBe(fetched);
  expect(h.ctx.input.body).not.toBe(STANDARDIZED);
  expect(h.ctx.input.original).toBe(ORIGINAL);
});
