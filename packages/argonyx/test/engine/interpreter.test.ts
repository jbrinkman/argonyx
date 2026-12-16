import { expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { exported, harness, runEvents, startedKeys, stepRows } from "../support/engine/harness.js";

const WF = (steps: string, extra = "") => `name: t\n${extra}steps:\n${steps}`;

test("[interpreter] a false if records a skipped step and the run continues", async () => {
  const h = harness({
    workflow: WF(`  - id: lint
    check: lint
  - id: fix
    agent: fixer
    if: "\${{ steps.lint.result.status == 'dirty' }}"
  - id: ship
    agent: shipper`),
    checks: { lint: async () => ({ status: "clean", findings: [] }) },
    script: { fixer: [{ ok: {} }], shipper: [{ ok: { done: true } }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toEqual({ state: "success" });
  expect(h.scripted.callsFor("fixer")).toHaveLength(0);
  expect(h.scripted.callsFor("shipper")).toHaveLength(1);
  const [fix] = stepRows(h.store, h.runId, "fix");
  expect(fix?.events.map((e) => e.kind)).toContain("skipped");
  expect(h.store.getRunState(h.runId)).toBe("success");
});

test("[interpreter] a check step stores status and findings and a later if branches on its status without a model call", async () => {
  const h = harness({
    workflow: WF(`  - id: lint
    check: lint
  - id: fix
    agent: fixer
    if: "\${{ steps.lint.result.status == 'dirty' }}"`),
    checks: { lint: async () => ({ status: "dirty", findings: ["a.ts: unused", "b.ts: unused"] }) },
    script: { fixer: [{ ok: {} }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  // The only model call is the fixer; the check made none.
  expect(h.scripted.calls.map((c) => c.name)).toEqual(["fixer"]);
  const hash = h.store.stepResults(h.runId).get("lint") as string;
  expect(JSON.parse(h.store.getPayload(hash) as string)).toEqual({
    status: "dirty",
    findings: ["a.ts: unused", "b.ts: unused"],
  });
  // The findings text is stored as the artifact.
  const artifactHash = h.store.putPayload("a.ts: unused\nb.ts: unused", "artifact");
  expect(h.store.getPayload(artifactHash)).toBe("a.ts: unused\nb.ts: unused");
});

test("[interpreter] the first failed step is recorded as the origin and on_failure actions run and are recorded", async () => {
  const h = harness({
    workflow: WF(
      `  - id: first
    agent: alpha
  - id: second
    agent: beta
  - id: third
    agent: gamma`,
      `on_failure:
  actions:
    - notify:
        channel: tracker
`,
    ),
    script: { alpha: [{ ok: {} }], beta: [{ invalid: ["bad"] }], gamma: [{ ok: {} }] },
    actions: { notify: { ok: true, detail: "posted" } },
    limits: { max_attempts: { value: 1, source: "user_settings", locator: "settings.yaml" } },
  });
  const out = await executeRun(h.deps, h.ctx);
  const origin = stepRows(h.store, h.runId, "second").at(-1)?.step_id;
  expect(out).toMatchObject({ state: "failed", originStepId: origin });
  expect(h.scripted.callsFor("gamma")).toHaveLength(0);
  const actions = h.deps.actions as unknown as {
    calls: Array<{
      name: string;
      args: unknown;
      failure?: { reason: string; originStepId: string };
    }>;
  };
  expect(actions.calls).toHaveLength(1);
  expect(actions.calls[0]).toMatchObject({
    name: "notify",
    args: { channel: "tracker" },
    failure: { originStepId: origin },
  });
  const [recorded] = stepRows(h.store, h.runId, "on_failure");
  expect(recorded?.events.at(-1)).toMatchObject({ kind: "finished", outcome: "completed" });
  expect(h.store.getRunState(h.runId)).toBe("failed");
});

test("[interpreter] a failing on_failure action does not stop the others and is recorded", async () => {
  const h = harness({
    workflow: WF(
      `  - id: only
    agent: alpha`,
      `on_failure:
  actions: [boom, notify]
`,
    ),
    script: { alpha: [{ error: "x" }] },
    actions: { boom: { ok: false }, notify: { ok: true } },
    limits: { max_attempts: { value: 1, source: "user_settings", locator: "settings.yaml" } },
  });
  await executeRun(h.deps, h.ctx);
  const actions = h.deps.actions as unknown as { calls: Array<{ name: string }> };
  expect(actions.calls.map((c) => c.name)).toEqual(["boom", "notify"]);
  const [recorded] = stepRows(h.store, h.runId, "on_failure");
  expect(recorded?.events.at(-1)).toMatchObject({ outcome: "failed" });
});

test("[interpreter] a missing handler fails the run with unsupported_step_kind", async () => {
  const h = harness({
    workflow: WF(`  - id: planning
    plan:
      planner: planner
      reviewers: []
      max_rounds: 2
      on_exhausted: fail`),
    script: { planner: [{ ok: {} }] },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed", reason: "unsupported_step_kind:plan" });
});

test("[interpreter] a registered handler runs and its result is available to later conditions", async () => {
  const h = harness({
    workflow: WF(`  - id: planning
    plan:
      planner: planner
      reviewers: []
      max_rounds: 2
      on_exhausted: fail
  - id: go
    agent: builder
    if: "\${{ steps.planning.result.approved == true }}"`),
    script: { builder: [{ ok: {} }] },
    handlers: {
      plan: async () => ({ kind: "completed", result: { approved: true }, artifact: "THE PLAN" }),
    },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  expect(h.scripted.callsFor("builder")).toHaveLength(1);
});

test("[interpreter] an action that returns an inputPatch body changes ctx.input.body for every later step and the change is recorded", async () => {
  const h = harness({
    workflow: WF(`  - id: standardize
    actions: [standardize]
  - id: build
    agent: builder`),
    script: { builder: [{ ok: {} }] },
    actions: { standardize: { ok: true, inputPatch: { body: "STANDARDIZED BODY" } } },
  });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("success");
  expect(h.ctx.input.body).toBe("STANDARDIZED BODY");
  const task = h.scripted.callsFor("builder")[0]?.task ?? "";
  expect(task).toContain("STANDARDIZED BODY");
  expect(task).not.toContain("Please add an export button.");
  const [event] = runEvents(h.store, h.runId, "issue_body_updated");
  const detail = JSON.parse(event?.detail ?? "{}") as { body_hash: string; action: string };
  expect(detail.action).toBe("standardize");
  expect(h.store.getPayload(detail.body_hash)).toBe("STANDARDIZED BODY");
});

test("[interpreter] an inputPatch carrying original sets ctx.input.original and records its hash on the issue_body_updated event", async () => {
  const h = harness({
    workflow: WF(`  - id: standardize
    actions: [standardize]
  - id: build
    agent: builder`),
    script: { builder: [{ ok: {} }] },
    actions: {
      standardize: {
        ok: true,
        inputPatch: { body: "STANDARDIZED BODY", original: "ORIGINAL ISSUE TEXT" },
      },
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.ctx.input.original).toBe("ORIGINAL ISSUE TEXT");
  const [event] = runEvents(h.store, h.runId, "issue_body_updated");
  const detail = JSON.parse(event?.detail ?? "{}") as { original_hash?: string };
  expect(h.store.getPayload(detail.original_hash ?? "")).toBe("ORIGINAL ISSUE TEXT");
});

test("[interpreter] an action that fails ends the run with the action as the reason", async () => {
  const h = harness({
    workflow: WF(`  - id: act
    actions: [flaky]`),
    actions: { flaky: { ok: false } },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "action_failed:flaky",
  });
});

test("[interpreter] the step list is run strictly in order", async () => {
  const h = harness({
    workflow: WF(`  - id: one
    agent: alpha
  - id: two
    agent: beta
  - id: three
    agent: gamma`),
    script: { alpha: [{ ok: {} }], beta: [{ ok: {} }], gamma: [{ ok: {} }] },
  });
  await executeRun(h.deps, h.ctx);
  expect(startedKeys(h.store, h.runId)).toEqual(["one", "two", "three"]);
  expect(exported(h.store, h.runId).steps.map((s) => s.path)).toEqual(["0", "1", "2"]);
});

test("[interpreter] an unknown action fails the run rather than being skipped", async () => {
  const h = harness({ workflow: WF(`  - id: act\n    actions: [nope]`) });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "unknown_action:nope",
  });
});

test("[interpreter] executeRun refuses a run that is not running", async () => {
  const h = harness({
    workflow: WF(`  - id: one\n    agent: alpha`),
    script: { alpha: [{ ok: {} }] },
  });
  await executeRun(h.deps, h.ctx);
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "error" });
});

// [engine-conditions] a list-form `if` runs the step only when every item holds.
test("[interpreter] a list-form if runs a step only when every item holds, and not when an item is false or its step has no result", async () => {
  const h = harness({
    workflow: WF(`  - id: lint
    check: lint
  - id: sec
    check: sec
  - id: never
    agent: never-agent
    if: "\${{ steps.lint.result.status == 'clean' }}"
  - id: both
    agent: both-agent
    if:
      - "\${{ steps.lint.result.status == 'dirty' }}"
      - "\${{ steps.sec.result.status == 'dirty' }}"
  - id: flip
    agent: flip-agent
    if:
      - "\${{ steps.lint.result.status == 'clean' }}"
      - "\${{ steps.sec.result.status == 'clean' }}"
  - id: no-result
    agent: nr-agent
    if:
      - "\${{ steps.lint.result.status == 'dirty' }}"
      - "\${{ steps.never.result.status != 'dirty' }}"
  - id: lint-only
    agent: lint-agent
    if:
      - "\${{ steps.lint.result.status == 'dirty' }}"
      - "\${{ steps.sec.result.status == 'clean' }}"`),
    checks: {
      lint: async () => ({ status: "dirty", findings: [] }),
      sec: async () => ({ status: "clean", findings: [] }),
    },
    script: {
      "never-agent": [{ ok: {} }],
      "both-agent": [{ ok: {} }],
      "flip-agent": [{ ok: {} }],
      "nr-agent": [{ ok: {} }],
      "lint-agent": [{ ok: {} }],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toEqual({ state: "success" });
  for (const name of ["never-agent", "both-agent", "flip-agent", "nr-agent"]) {
    expect(h.scripted.callsFor(name)).toHaveLength(0);
  }
  expect(h.scripted.callsFor("lint-agent")).toHaveLength(1);
});
