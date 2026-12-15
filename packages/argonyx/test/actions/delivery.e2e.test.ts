import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { deliveryEvidence } from "../../src/actions/delivery-evidence.js";
import { storedResult } from "../../src/actions/stored.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { agent, workflow } from "../support/engine/harness.js";
import { scriptedAgents } from "../support/engine/scripted-agents.js";
import { actionRig, PLAN, seedGateRun, seedPlan } from "./rig.js";

const DELIVER = `name: deliver
steps:
  - id: deliver
    actions:
      - post_comment: { kind: plan_summary, from: plan }
      - commit_and_push: {}
      - open_pull_request: { from: plan }
      - post_comment: { kind: pull_request }
      - set_marker: { marker: done }
      - clear_marker: { marker: running }
`;

test("[e2e-and-docs] a scripted run ends with a pushed branch, an opened PR, the done marker and a plan summary comment; a repeat changes nothing", async () => {
  const rig = await actionRig({ labels: ["enhancement"] });
  seedPlan(rig, { commitType: "docs" });
  seedGateRun(rig, { name: "test", exitCode: 0, durationMs: 900 });

  const out = await executeRun(
    { ...rig.deps, actions: rig.registry },
    { ...rig.ctx, workflow: workflow(DELIVER, "deliver") },
  );
  expect(out).toEqual({ state: "success" });

  expect(rig.remote.heads.get("arg/1-add-export")).toBe(rig.branchSha());
  expect(rig.host.opened).toHaveLength(1);
  expect(rig.host.opened[0]?.title).toBe("chore: add export");
  expect(await rig.markers()).toContain("done");
  expect(await rig.markers()).not.toContain("running");
  const comments = await rig.comments();
  expect(comments).toHaveLength(2);
  expect(comments[0]).toContain(PLAN.summary);
  expect(comments[1]).toContain("https://example.test/pr/1");

  const before = {
    intents: rig.intents().map((i) => `${i.action_key}:${i.state}`),
    pushes: rig.git.calls.filter((c) => c.method === "push").length,
    comments,
    markers: await rig.markers(),
  };
  for (const [name, args] of [
    ["post_comment", { kind: "plan_summary", from: "plan" }],
    ["commit_and_push", {}],
    ["open_pull_request", { from: "plan" }],
    ["post_comment", { kind: "pull_request" }],
    ["set_marker", { marker: "done" }],
    ["clear_marker", { marker: "running" }],
  ] as const) {
    expect((await rig.run(name, args)).ok).toBe(true);
  }
  expect(rig.host.opened).toHaveLength(1);
  expect(rig.git.calls.filter((c) => c.method === "push").length).toBe(before.pushes);
  expect(await rig.comments()).toEqual(before.comments);
  expect(await rig.markers()).toEqual(before.markers);
  expect(rig.intents().map((i) => `${i.action_key}:${i.state}`)).toEqual(before.intents);
});

test.each([
  { label: "enhancement", type: "docs", mixed: false, reason: "Only documentation changed." },
  { label: "enhancement", type: "feat", mixed: true, reason: "The delivered change adds export." },
  { label: "bug", type: "fix", mixed: true, reason: "The delivered change repairs export." },
])(
  "[#101 AC1, AC2, AC4] delivers $type from a scripted decision with $label evidence",
  async ({ label, type, mixed, reason }) => {
    const rig = await actionRig({ labels: [label] });
    seedPlan(rig, { commitType: "chore" });
    const cwd = rig.ctx.worktreePath;
    const baseSha = await rig.git.resolveCommit(cwd, "HEAD");
    if (baseSha === undefined) throw new Error("test commit not found");

    const commit = async (path: string, message: string) => {
      writeFileSync(join(cwd, path), message);
      expect(await rig.git.addAll(cwd)).toMatchObject({ ok: true });
      expect(await rig.git.commit(cwd, { message, timeoutMs: 1000 })).toMatchObject({ ok: true });
    };

    await commit("notes.md", "docs: add notes token=fixture-hidden-text");
    await commit("guide.md", "docs: add export guide");
    await commit("readme.md", "docs: update usage");
    if (mixed) {
      await commit("export.ts", `${type}: change export`);
      await commit("export.test.ts", "test: cover export");
    }

    const scripted = scriptedAgents({
      "delivery-title": [
        (spec) => {
          expect(spec.task).toContain('"issue": "Please."');
          expect(spec.task).toContain(label);
          expect(spec.task).toContain("docs: add export guide");
          expect(spec.task).toContain("guide.md");
          expect(spec.task).toContain("[REDACTED]");
          expect(spec.task).not.toContain("fixture-hidden-text");
          if (mixed) {
            expect(spec.task).toContain("export.ts");
            expect(spec.task).toContain("export.test.ts");
          }
          return { ok: { status: "selected", commit_type: type, reason } };
        },
      ],
    });
    const ctx = {
      ...rig.ctx,
      baseSha,
      workflow: workflow(
        DELIVER.replace(
          "steps:\n",
          `steps:\n  - id: delivery-evidence
    check: delivery_evidence
  - id: decide-title
    agent: delivery-title
    inputs:
      evidence: \${{ steps.delivery-evidence.artifact }}
`,
        ),
        "delivery-title",
      ),
    };
    const out = await executeRun(
      {
        ...rig.deps,
        definitions: {
          ...rig.deps.definitions,
          agents: new Map([["delivery-title", agent("delivery-title")]]),
        },
        checks: {
          resolve: (name) => (name === "delivery_evidence" ? deliveryEvidence(rig.git) : undefined),
        },
        runAgent: scripted.run,
        actions: rig.registry,
      },
      ctx,
    );

    expect(out).toEqual({ state: "success" });
    expect(rig.host.opened[0]?.title).toBe(`${type}: add export`);
    expect(storedResult(rig.store, rig.runId, "decide-title")).toEqual({
      status: "selected",
      commit_type: type,
      reason,
    });
    expect(storedResult(rig.store, rig.runId, "deliver")).toMatchObject({
      actions: expect.arrayContaining([
        expect.objectContaining({
          name: "open_pull_request",
          detail: {
            url: "https://example.test/pr/1",
            titleDecision: { commit_type: type, reason, source: "agent" },
          },
        }),
      ]),
    });
  },
);

test("[e2e-and-docs] a failing delivery action fails the run and the on_failure actions share the canonical keys", async () => {
  const rig = await actionRig({ remoteBranchAt: "e".repeat(40) });
  seedPlan(rig, { commitType: "feat" });
  const failing = workflow(
    `${DELIVER}on_failure:
  actions:
    - set_marker: { marker: failed }
    - post_comment: { kind: failure }
`,
    "deliver",
  );
  const out = await executeRun(
    { ...rig.deps, actions: rig.registry },
    { ...rig.ctx, workflow: failing },
  );
  expect(out).toMatchObject({ state: "failed", reason: "action_failed:commit_and_push" });
  expect(rig.host.opened).toHaveLength(0);
  expect(await rig.markers()).toContain("failed");
  expect(rig.intents().map((i) => i.action_key)).toEqual(
    expect.arrayContaining(["marker:set:failed", "comment:failure"]),
  );
});

test("[cancellation] a cancel during a delivery action stops the later actions and ends the run cancelled", async () => {
  const rig = await actionRig();
  seedPlan(rig, { commitType: "feat" });
  // The person cancels while the first action is still running.
  const registry = {
    resolve(name: string) {
      const found = rig.registry.resolve(name);
      if (!found || name !== "post_comment") return found;
      return {
        ...found,
        async run(...args: Parameters<typeof found.run>) {
          const out = await found.run(...args);
          rig.controller.abort();
          return out;
        },
      };
    },
  };
  const out = await executeRun(
    { ...rig.deps, actions: registry },
    {
      ...rig.ctx,
      workflow: workflow(
        `name: t
steps:
  - id: deliver
    actions:
      - post_comment: { kind: text, text: hello }
      - commit_and_push: {}
      - open_pull_request: { from: plan }
      - set_marker: { marker: done }
`,
        "deliver",
      ),
    },
  );
  expect(out).toEqual({ state: "cancelled" });
  expect(await rig.comments()).toHaveLength(1);
  expect(rig.git.calls.filter((c) => c.method === "push")).toHaveLength(0);
  expect(rig.host.opened).toHaveLength(0);
  expect(await rig.markers()).not.toContain("done");
});

test("[loop] a text comment inside a loop is posted on every iteration, and keeps one identity per iteration", async () => {
  const rig = await actionRig();
  let passes = 0;
  const checks = {
    resolve: () => async () => ({ status: ++passes < 2 ? "more" : "done", findings: [] }),
  };
  const out = await executeRun(
    { ...rig.deps, actions: rig.registry, checks },
    {
      ...rig.ctx,
      workflow: workflow(
        `name: t
steps:
  - loop: qa
    max_iterations: 3
    until: "\${{ steps.again.result.status == 'done' }}"
    on_exhausted: fail
    steps:
      - id: say
        actions:
          - post_comment: { kind: text, text: still working }
      - id: again
        check: more
`,
        "qa",
      ),
    },
  );
  expect(out).toEqual({ state: "success" });
  expect(await rig.comments()).toHaveLength(2);
  const keys = rig.intents().map((i) => i.action_key);
  expect(new Set(keys.filter((k) => k.startsWith("comment:text:"))).size).toBe(2);
});
