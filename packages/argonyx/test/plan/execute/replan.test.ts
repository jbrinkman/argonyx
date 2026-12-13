import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { PlanStep } from "../../../src/definitions/schemas.js";
import { executeRun, resumeRun } from "../../../src/engine/interpreter.js";
import { loadPlan } from "../../../src/plan/index.js";
import { replan } from "../../../src/plan/replan.js";
import { exported } from "../../support/engine/harness.js";
import { SPEC } from "../fixtures.js";
import { lim, PASS, planOf, rig, writes } from "./rig.js";

const THREE = planOf([
  { id: "one" },
  { id: "two", deps: ["one"], description: "second" },
  { id: "check", agent: "validator", deps: ["two"], scope: ["src/**"] },
]);
const REVISED = planOf(
  [
    { id: "one" },
    { id: "two", deps: ["one"], description: "second, done differently" },
    { id: "check", agent: "validator", deps: ["two"], scope: ["src/**"] },
  ],
  "revised plan",
);

const FAIL = { ok: { status: "failed", summary: "cannot do it" } };

/** `one` succeeds, then `two` leaves a partial file and fails; after the replan `two` succeeds. */
function replanRig(extra: Parameters<typeof rig>[0] extends infer T ? Partial<T> : never = {}) {
  return rig({
    limits: { max_attempts: lim(2) },
    script: {
      architect: [{ ok: THREE }, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        writes("src/report/partial.ts", "feat: partial", {
          status: "failed",
          summary: "half done",
        }),
        writes("src/report/partial.ts", "feat: partial", {
          status: "failed",
          summary: "half done",
        }),
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
    ...extra,
  });
}

test("[replan] exhausting a task triggers runPlanRound with the evidence passed by reference", async () => {
  const { h } = replanRig();
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const architect = h.scripted.callsFor("architect");
  expect(architect).toHaveLength(2);
  const task = architect[1]?.task ?? "";
  expect(task).toContain("## previous_spec");
  expect(task).toContain("## completed_tasks");
  expect(task).toContain("## evidence");
  for (const expected of ["two", "attempts_exhausted", "half done", "src/report/partial.ts"]) {
    expect(task).toContain(expected);
  }
  // The stored payload is the same text the architect received.
  const stored = Object.values(exported(h.store, h.runId).payloads ?? {});
  expect(stored.some((p) => p.includes('"reason":"attempts_exhausted"'))).toBe(true);
});

test("[replan] the failed task's uncommitted changes are discarded before the replan and committed work is kept", async () => {
  const { h, repo, wt } = replanRig();
  // What the worktree looks like at the moment the planner is called for the replan.
  const seen: Array<{ partial: boolean; one: boolean }> = [];
  const run = h.deps.runAgent;
  h.deps.runAgent = (spec, ...rest) => {
    if (spec.name === "architect") {
      seen.push({
        partial: existsSync(join(spec.cwd, "src/report/partial.ts")),
        one: existsSync(join(spec.cwd, "src/report/one.ts")),
      });
    }
    return run(spec, ...rest);
  };
  await executeRun(h.deps, h.ctx);
  // The second planner call is the replan: partial work already gone, committed work still there.
  expect(seen[1]).toEqual({ partial: false, one: true });
  const subjects = wt.commits(repo.dir);
  expect(subjects).toContain("feat: add one");
  expect(subjects).toContain("feat: add two");
  expect(existsSync(join(repo.dir, "src/report/one.ts"))).toBe(true);
  // The partial file was never committed and was removed at the replan.
  expect(existsSync(join(repo.dir, "src/report/partial.ts"))).toBe(false);
  expect(wt.dirty(repo.dir)).toEqual([]);
});

test("[replan] an accepted revision is recorded, the spec file is rewritten, and only the remaining tasks run", async () => {
  const { h, repo } = replanRig();
  await executeRun(h.deps, h.ctx);
  const revisions = exported(h.store, h.runId).plan_revisions;
  expect(revisions.map((r) => r.revision)).toEqual([1, 2]);
  expect(
    loadPlan(
      h.store,
      h.runId,
      exported(h.store, h.runId).steps.find((s) => s.step_key === "plan")?.step_id as string,
    )?.revision,
  ).toBe(2);
  const spec = readFileSync(join(repo.dir, ".argonyx", "spec", h.ctx.specFileName), "utf8");
  expect(spec).toContain("revised plan");
  // `one` completed before the replan and is not run again: one build for it, two failed attempts
  // and one success for `two`.
  expect(h.scripted.callsFor("builder")).toHaveLength(4);
  const result = JSON.parse(
    h.store.getPayload(h.store.stepResults(h.runId).get("build") as string) as string,
  );
  expect(result).toEqual({
    status: "ok",
    completed: ["one", "two", "check"],
    replans: 1,
    revisions: 1,
  });
});

test("[replan] (SC2) each accepted revision stores the open questions it carried, with that revision", async () => {
  const { h } = rig({
    limits: { max_attempts: lim(2) },
    script: {
      architect: [
        { ok: { ...THREE, questions: ["Which locale?"] } },
        { ok: { ...REVISED, questions: ["Which page?"] } },
      ],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        writes("src/report/partial.ts", "feat: partial", {
          status: "failed",
          summary: "half done",
        }),
        writes("src/report/partial.ts", "feat: partial", {
          status: "failed",
          summary: "half done",
        }),
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const exp = exported(h.store, h.runId);
  const questionsOf = (revision: number) => {
    const row = exp.plan_revisions.find((r) => r.revision === revision);
    return JSON.parse(exp.payloads?.[row?.questions_hash ?? ""] ?? "null");
  };
  expect(questionsOf(1)).toEqual(["Which locale?"]);
  expect(questionsOf(2)).toEqual(["Which page?"]);
});

test("[replan] a revision that alters a completed task or equals the previous plan is rejected by the rules and returned to the planner", async () => {
  const altered = planOf(
    [
      { id: "one", description: "changed after completion" },
      { id: "two", deps: ["one"], description: "second, again" },
      { id: "check", agent: "validator", deps: ["two"], scope: ["src/**"] },
    ],
    "altered",
  );
  const { h } = replanRig({
    script: {
      architect: [{ ok: THREE }, { ok: altered }, { ok: THREE }, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        FAIL,
        FAIL,
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const architect = h.scripted.callsFor("architect");
  expect(architect).toHaveLength(4);
  expect(architect[2]?.task).toContain(
    "completed_tasks_preserved: completed task one changed its description",
  );
  expect(architect[3]?.task).toContain("replan_not_noop");
});

test("[replan] a revision whose spec lacks a Validation section is returned to the planner", async () => {
  const noValidation = planOf(
    [
      { id: "one" },
      { id: "two", deps: ["one"], description: "second, redone" },
      { id: "check", agent: "validator", deps: ["two"], scope: ["src/**"] },
    ],
    "no validation",
  );
  const bad = { ok: { ...noValidation, artifact: SPEC.replace("## Validation", "## Checks") } };
  const { h } = replanRig({
    script: {
      architect: [{ ok: THREE }, bad, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        FAIL,
        FAIL,
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const architect = h.scripted.callsFor("architect");
  expect(architect).toHaveLength(3);
  expect(architect[2]?.task).toContain("spec_structure: the spec has no non-empty `## Validation`");
});

// ---- bounds ----

const ALWAYS_FAIL = {
  limits: { max_attempts: lim(1) },
  script: {
    architect: [
      { ok: THREE },
      { ok: REVISED },
      {
        ok: planOf(
          [
            { id: "one" },
            { id: "two", deps: ["one"], description: "a third try" },
            { id: "check", agent: "validator", deps: ["two"], scope: ["src/**"] },
          ],
          "third",
        ),
      },
    ],
    builder: [writes("src/report/one.ts", "feat: add one"), FAIL],
    validator: [PASS],
  },
};

test("[bounds-and-resume] reaching max_replans applies on_exhausted; fail ends the run with the failing task as origin and every exhausted budget emits a notice", async () => {
  const { h } = rig({ ...ALWAYS_FAIL, execute: "    on_exhausted: fail\n    max_replans: 2\n" });
  const out = await executeRun(h.deps, h.ctx);
  expect(out).toMatchObject({ state: "failed", reason: "replans_exhausted:two" });
  const rows = exported(h.store, h.runId).steps;
  const origin = rows.find((s) => s.step_id === (out as { originStepId?: string }).originStepId);
  expect(origin?.path).toMatch(/\/two\/attempt\d+$/);
  const events = exported(h.store, h.runId).limit_events;
  expect(events.filter((e) => e.limit_key === "max_attempts")).toHaveLength(3);
  const replans = events.find((e) => e.limit_key === "max_replans");
  expect(replans).toMatchObject({ value: "2" });
  expect(replans?.locator).toBeTruthy();
  expect(replans?.source).toBeTruthy();
  expect((out as { notices?: string[] }).notices?.join("\n")).toContain("max_replans");
  expect(h.scripted.callsFor("architect")).toHaveLength(3);
});

test("[bounds-and-resume] the step's max_replans lowers the limit", async () => {
  const { h } = rig({ ...ALWAYS_FAIL, execute: "    max_replans: 1\n" });
  const out = await executeRun(h.deps, h.ctx);
  expect(out.state).toBe("failed");
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
  const limit = exported(h.store, h.runId).limit_events.find((e) => e.limit_key === "max_replans");
  expect(limit).toMatchObject({ value: "1", source: "step" });
  expect(limit?.locator).toContain("steps.build.max_replans");
});

test("[bounds-and-resume] a punch-out resume gives the failing task a fresh attempt budget and resets the replan counter, and counters survive the pause", async () => {
  const { h } = rig({
    execute: "    on_exhausted: stuck\n    max_replans: 0\n",
    limits: { max_attempts: lim(2) },
    script: {
      architect: [{ ok: THREE }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        FAIL,
        FAIL,
        FAIL,
        FAIL,
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  const first = await executeRun(h.deps, h.ctx);
  expect(first).toMatchObject({ state: "paused", punchOut: "stuck" });
  expect(h.scripted.callsFor("builder")).toHaveLength(3);

  // Approval grants one fresh budget of exactly max_attempts (2), numbered after the old attempts.
  const second = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "ana" });
  expect(second).toMatchObject({ state: "paused", punchOut: "stuck" });
  expect(h.scripted.callsFor("builder")).toHaveLength(5);
  const grants = exported(h.store, h.runId).events.filter((e) => e.kind === "budget_granted");
  expect(grants).toHaveLength(1);
  const paths = exported(h.store, h.runId).steps.map((s) => s.path);
  expect(paths).toContain("1/two/attempt3");
  expect(paths).toContain("1/two/attempt4");
  expect(paths).not.toContain("1/one/attempt2");

  const third = await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "ana" });
  expect(third.state).toBe("success");
  expect(exported(h.store, h.runId).steps.map((s) => s.path)).toContain("1/two/attempt5");
  // `one` was completed before the first pause and never ran again.
  expect(h.scripted.callsFor("builder").filter((c) => c.task.includes("one: do one"))).toHaveLength(
    1,
  );
});

test("[bounds-and-resume] a resume resets the replan counter", async () => {
  const { h } = rig({
    ...ALWAYS_FAIL,
    execute: "    on_exhausted: stuck\n    max_replans: 1\n",
  });
  const first = await executeRun(h.deps, h.ctx);
  expect(first.state).toBe("paused");
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
  const second = await resumeRun(h.deps, h.ctx, { kind: "approved" });
  expect(second.state).toBe("paused");
  // Without the reset the second run would not replan again; with it, it did once more.
  expect(h.scripted.callsFor("architect")).toHaveLength(3);
});

test("[bounds-and-resume] after a pause the task's scope baseline is kept, so a rejected out-of-scope file is never committed", async () => {
  const { h, repo, wt } = rig({
    execute: "    on_exhausted: stuck\n    max_replans: 0\n",
    policies: "policies:\n  builder:\n    guards:\n      post: [schema, scope]\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: THREE }],
      // The first attempt writes outside the scope; later attempts leave the file as it is.
      builder: [
        writes("outside/a.ts", "feat: add outside"),
        { ok: { status: "done", summary: "unchanged", commit_message: "feat: keep it" } },
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("paused");
  expect((await resumeRun(h.deps, h.ctx, { kind: "approved" })).state).toBe("paused");
  expect(wt.committedPaths(repo.dir)).not.toContain("outside/a.ts");
  expect(wt.commits(repo.dir)).not.toContain("feat: keep it");
  expect(existsSync(join(repo.dir, "outside/a.ts"))).toBe(true);
});

test("[bounds-and-resume] resume state survives task ids the credential redactor would mask", async () => {
  const doc = "The exact handoff text.";
  const plan = planOf([
    { id: "refresh-token" },
    { id: "next-step", deps: ["refresh-token"] },
    { id: "check", agent: "validator", deps: ["next-step"], scope: ["src/**"] },
  ]);
  const { h } = rig({
    execute: "    on_exhausted: stuck\n    max_replans: 0\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: plan }],
      builder: [
        writes("src/report/token.ts", "feat: add token", { artifact: doc }),
        FAIL,
        writes("src/report/next.ts", "feat: add next"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("paused");
  expect((await resumeRun(h.deps, h.ctx, { kind: "approved" })).state).toBe("success");
  const builds = h.scripted.callsFor("builder");
  // The completed task was skipped, and its artifact is still the exact stored text.
  expect(builds).toHaveLength(3);
  expect(builds[2]?.task).toContain("## upstream:refresh-token");
  expect(builds[2]?.task).toContain(doc);
});

test("[replan] the planner receives the stored, redacted evidence, never the raw text", async () => {
  const leak = {
    ok: { status: "failed", summary: "the login failed with password=hunter2hunter2" },
  };
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: THREE }, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        leak,
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const prompt = h.scripted.callsFor("architect")[1]?.task ?? "";
  expect(prompt).toContain("## evidence");
  expect(prompt).toContain("the login failed with");
  expect(prompt).not.toContain("hunter2hunter2");
  expect(prompt).toContain("[REDACTED]");
});

test("[replan] a run cancelled before the replan keeps the failed task's uncommitted work", async () => {
  const { h, repo } = rig({ script: { architect: [{ ok: THREE }] } });
  const planStep = h.ctx.workflow.steps[0] as PlanStep;
  writeFileSync(join(repo.dir, "partial.ts"), "half done\n");
  h.controller.abort();
  const out = await replan({
    deps: h.deps,
    ctx: h.ctx,
    view: {
      stepId: "s",
      path: "1",
      results: new Map(),
      artifacts: new Map(),
      baseline: () => ({ attempts: 0, iterations: 0 }),
    },
    step: { kind: "execute_plan", id: "build", executePlan: "plan" },
    planStep,
    planStepRowId: "p",
    ordinal: 1,
    current: { plan: THREE.plan as never, spec: "spec" },
    completed: [],
    completedTasks: "[]",
    evidence: "{}",
    failingTaskId: "two",
  });
  expect(out).toEqual({ k: "cancelled" });
  expect(existsSync(join(repo.dir, "partial.ts"))).toBe(true);
  expect(h.scripted.callsFor("architect")).toHaveLength(0);
});

// A replan whose planner never produces a valid result in its attempts.
const plannerStuck = (execute: string) =>
  rig({
    execute,
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: THREE }, { invalid: ["not a plan"] }],
      builder: [writes("src/report/one.ts", "feat: add one"), FAIL],
      validator: [PASS],
    },
  });

test("[bounds-and-resume] a planner that exhausts its attempts in a replan applies on_exhausted", async () => {
  const stuck = plannerStuck("    on_exhausted: stuck\n");
  expect(await executeRun(stuck.h.deps, stuck.h.ctx)).toMatchObject({
    state: "paused",
    punchOut: "stuck",
  });
  const failing = plannerStuck("    on_exhausted: fail\n");
  expect(await executeRun(failing.h.deps, failing.h.ctx)).toMatchObject({ state: "failed" });
});

test("[bounds-and-resume] a planner failure that is not an exhausted budget still fails the run", async () => {
  const { h } = rig({
    execute: "    on_exhausted: stuck\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: THREE }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        // The planner disappears before the replan, which no human approval can repair.
        () => {
          h.deps.definitions.agents.delete("architect");
          return FAIL;
        },
      ],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: expect.stringContaining("unknown_agent:architect"),
  });
});

test("[bounds-and-resume] a pause after a replan discarded the work does not keep a stale scope baseline", async () => {
  const { h } = rig({
    execute: "    on_exhausted: stuck\n",
    policies: "policies:\n  builder:\n    guards:\n      post: [schema, scope]\n",
    limits: { max_attempts: lim(1) },
    script: {
      // The planner cannot produce a revision, so the replan pauses at `stuck`.
      architect: [{ ok: THREE }, { invalid: ["not a plan"] }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        FAIL,
        writes("src/report/two.ts", "feat: add two"),
      ],
      validator: [PASS],
    },
  });
  // A tracked file was dirty when task `two` started (say, after a step that does not commit).
  const real = h.deps.snapshot as NonNullable<typeof h.deps.snapshot>;
  h.deps.snapshot = async (worktreePath) => {
    const snap = await real(worktreePath);
    const atStartOfTwo =
      h.scripted.callsFor("builder").length === 1 && h.scripted.callsFor("architect").length === 1;
    return atStartOfTwo
      ? { ...snap, files: { ...snap.files, "a.txt": "dirty-before-the-task" } }
      : snap;
  };
  expect((await executeRun(h.deps, h.ctx)).state).toBe("paused");
  // The replan discarded every uncommitted change, so a.txt is clean now. The resumed attempt
  // changes only in-scope files and must not be blamed for the old baseline's a.txt.
  expect((await resumeRun(h.deps, h.ctx, { kind: "approved" })).state).toBe("success");
});

test("[replan] a revision whose last unfinished task changes code is rejected by validation_task", async () => {
  const z = { id: "z" };
  const v = { id: "v", agent: "validator", deps: ["z"], scope: ["src/**"] };
  const withValidator = (description: string) => [
    z,
    v,
    { id: "b", deps: ["v"], description },
    { id: "r", agent: "validator", deps: ["b"], scope: ["src/**"] },
  ];
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [
        { ok: planOf(withValidator("first try"), "v1") },
        // z and v are done. In the full order this ends on the validator v, but only b would run.
        { ok: planOf([z, { id: "b", description: "second try" }, v], "no validator after b") },
        { ok: planOf(withValidator("third try"), "with a validator") },
      ],
      builder: [
        writes("src/report/z.ts", "feat: add z"),
        FAIL,
        writes("src/report/b.ts", "feat: add b"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const architect = h.scripted.callsFor("architect");
  expect(architect).toHaveLength(3);
  expect(architect[2]?.task).toContain("validation_task");
});

test("[replan] a later step reading the plan artifact gets the latest accepted spec, not the original", async () => {
  const { h } = replanRig({
    execute: `  - id: qa
    agent: validator
    inputs:
      plan: \${{ steps.plan.artifact }}
`,
    script: {
      architect: [{ ok: THREE }, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        writes("src/report/partial.ts", "feat: partial", { status: "failed", summary: "half" }),
        writes("src/report/partial.ts", "feat: partial", { status: "failed", summary: "half" }),
        writes("src/report/two.ts", "feat: add two"),
      ],
      // The plan's `check` task, then the qa step.
      validator: [PASS, PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const qa = h.scripted.callsFor("validator")[1]?.task ?? "";
  expect(qa).toContain("<!-- revised plan -->");
  expect(qa).not.toContain("<!-- a plan -->");
});

test("[replan] after a pause and approval, a later step reading the plan artifact still gets the latest accepted spec", async () => {
  const { h } = replanRig({
    execute: `  - id: qa
    agent: validator
    inputs:
      plan: \${{ steps.plan.artifact }}
  - id: hold
    punch_out: stuck
  - id: qa-again
    agent: validator
    inputs:
      plan: \${{ steps.plan.artifact }}
`,
    script: {
      architect: [{ ok: THREE }, { ok: REVISED }],
      builder: [
        writes("src/report/one.ts", "feat: add one"),
        writes("src/report/partial.ts", "feat: partial", { status: "failed", summary: "half" }),
        writes("src/report/partial.ts", "feat: partial", { status: "failed", summary: "half" }),
        writes("src/report/two.ts", "feat: add two"),
      ],
      // The plan's `check` task, the first qa step, then the qa step after the approval.
      validator: [PASS, PASS, PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({ state: "paused", punchOut: "stuck" });
  expect(await resumeRun(h.deps, h.ctx, { kind: "approved", actor: "ana" })).toMatchObject({
    state: "success",
  });
  const after = h.scripted.callsFor("validator")[2]?.task ?? "";
  expect(after).toContain("<!-- revised plan -->");
  expect(after).not.toContain("<!-- a plan -->");
});

// ---- builder back pressure on the plan's scope (vibe-arg-20) ----

const REQUEST = {
  status: "replan",
  summary: "the task scope is too narrow",
  needed_paths: ["test/config/validate-config-repo.test.ts"],
  reason: "five existing tests fail and live outside the scope",
};
const REQUEST_REPLY = { ok: REQUEST };
const BUILD_REVISED = planOf(
  [
    { id: "build", description: "same, with a wider scope", scope: ["src/report/**", "test/**"] },
    { id: "validate", agent: "validator", deps: ["build"], scope: ["src/**"] },
  ],
  "wider plan",
);
const BUILD_TWO = planOf([
  { id: "build" },
  { id: "validate", agent: "validator", deps: ["build"], scope: ["src/**"] },
]);

test("[replan] a builder-requested replan happens without consuming its attempt budget", async () => {
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: BUILD_TWO }, { ok: BUILD_REVISED }],
      builder: [REQUEST_REPLY, writes("src/report/a.ts")],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
  const exp = exported(h.store, h.runId);
  // With max_attempts 1, a request that used the attempt would have ended in attempts_exhausted.
  expect(exp.limit_events.map((e) => e.limit_key)).not.toContain("max_attempts");
  const attempt = exp.steps.find((s) => s.path === "1/build/attempt1");
  expect(attempt?.events.find((e) => e.kind === "finished")).toMatchObject({
    outcome: "completed",
    reason: "replan",
  });
});

test("[replan] the request-evidence reaches the architect: the needed paths and the reason", async () => {
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: BUILD_TWO }, { ok: BUILD_REVISED }],
      builder: [REQUEST_REPLY, writes("src/report/a.ts")],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  const task = h.scripted.callsFor("architect")[1]?.task ?? "";
  expect(task).toContain("test/config/validate-config-repo.test.ts");
  expect(task).toContain("five existing tests fail and live outside the scope");
  const hash = exported(h.store, h.runId)
    .steps.flatMap((s) => s.events)
    .find((e) => e.kind === "retry" && e.outcome === "replan")?.result_hash;
  const evidence = JSON.parse(h.store.getPayload(hash as string) as string);
  expect(evidence).toMatchObject({
    task: "build",
    reason: "agent_requested_replan",
    needed_paths: REQUEST.needed_paths,
    request_reason: REQUEST.reason,
  });
});

test("[replan] a builder-requested replan counts against max_replans and then on_exhausted applies", async () => {
  const { h } = rig({
    execute: "    max_replans: 1\n    on_exhausted: stuck\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: BUILD_TWO }, { ok: BUILD_REVISED }],
      builder: [REQUEST_REPLY, REQUEST_REPLY],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "paused",
    punchOut: "stuck",
  });
  // One revision was made; the second request found the budget spent, so no third planner call.
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
  expect(h.scripted.callsFor("builder")).toHaveLength(2);
});

test("[replan] with on_exhausted fail, an exhausted replan bound after builder requests fails the run", async () => {
  const { h } = rig({
    execute: "    max_replans: 0\n",
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: BUILD_TWO }],
      builder: [REQUEST_REPLY],
      validator: [PASS],
    },
  });
  expect(await executeRun(h.deps, h.ctx)).toMatchObject({
    state: "failed",
    reason: "replans_exhausted:build",
  });
});

// ---- a malformed builder request is corrected inside the attempt budget ----

/** The library builder's result schema: `needed_paths` is declared, and cannot be required. */
const REQUESTING_BUILDER = {
  plannable: true,
  tools: ["read", "write", "edit", "bash"],
  result: {
    type: "object",
    required: ["status", "summary"],
    properties: {
      status: { type: "string" },
      summary: { type: "string" },
      needed_paths: { type: "array", items: { type: "string" } },
      reason: { type: "string" },
    },
  },
} as never;

for (const [label, incomplete] of [
  ["empty needed_paths", { ...REQUEST, needed_paths: [] }],
  ["no needed_paths", { ...REQUEST, needed_paths: undefined }],
  ["no reason", { ...REQUEST, reason: undefined }],
  ["a blank reason", { ...REQUEST, reason: "  " }],
] as const) {
  test(`[replan] a builder replan with ${label} is retried with feedback inside the attempt budget`, async () => {
    const { h } = rig({
      limits: { max_attempts: lim(2) },
      agents: { builder: REQUESTING_BUILDER },
      script: {
        architect: [{ ok: BUILD_TWO }, { ok: BUILD_REVISED }],
        builder: [{ ok: incomplete }, REQUEST_REPLY, writes("src/report/a.ts")],
        validator: [PASS],
      },
    });
    expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
    const builders = h.scripted.callsFor("builder");
    // The incomplete request spent attempt 1 and its feedback names both fields; the complete
    // request on attempt 2 then replanned, and the evidence carries the paths and the reason.
    expect(builders[1]?.task).toContain("needed_paths");
    expect(builders[1]?.task).toContain("reason");
    expect(h.scripted.callsFor("architect")).toHaveLength(2);
    const task = h.scripted.callsFor("architect")[1]?.task ?? "";
    expect(task).toContain(REQUEST.needed_paths[0]);
    expect(task).toContain(REQUEST.reason);
  });
}

test("[replan] a replan from an agent that declares no needed_paths replans at once", async () => {
  // Such an agent says the design is wrong through its findings; it never names paths.
  const { h } = rig({
    limits: { max_attempts: lim(1) },
    script: {
      architect: [{ ok: BUILD_TWO }, { ok: BUILD_REVISED }],
      builder: [
        { ok: { status: "replan", summary: "s", artifact: "The design is wrong." } },
        writes("src/report/a.ts"),
      ],
      validator: [PASS],
    },
  });
  expect((await executeRun(h.deps, h.ctx)).state).toBe("success");
  expect(h.scripted.callsFor("architect")).toHaveLength(2);
});
