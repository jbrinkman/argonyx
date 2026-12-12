import { describe, expect, test } from "vitest";
import { executeRun } from "../../src/engine/interpreter.js";
import { setMarkerIntent } from "../../src/runs/projection.js";
import { workflow } from "../support/engine/harness.js";
import { type ActionRig, actionRig, PLAN, recordStep, seedPlan } from "./rig.js";

const runLine = (runId: string, key: string) => `argonyx-run: ${runId}/${key}`;

/**
 * Records the plan step as the plan step does: its stored result once, then one `plan_revisions`
 * row per accepted revision, each with the questions that revision carried.
 */
function recordPlanWithRevisions(
  rig: ActionRig,
  stored: Record<string, unknown>,
  revisions: Array<{ revision: number; questions: string[] }>,
): void {
  const stepId = recordStep(rig.store, rig.runId, "plan", "plan", {
    status: "ok",
    risk: "low",
    summary: "architect summary",
    task_count: 2,
    follow_up_count: 0,
    ...stored,
  });
  for (const r of revisions) {
    // A variable, not an object literal: the input type gains `questions` with this change.
    const input = {
      stepId,
      revision: r.revision,
      specText: "# spec",
      planText: JSON.stringify(PLAN),
      reason: r.revision === 1 ? "initial" : `replan:${r.revision}`,
      questions: r.questions,
    };
    rig.store.recordPlanRevision(input);
  }
}

describe("marker actions (R1)", () => {
  test("set_marker and clear_marker write through the tracker once per canonical key", async () => {
    const rig = await actionRig();
    expect(await rig.run("set_marker", { marker: "done" })).toMatchObject({ ok: true });
    expect(await rig.run("set_marker", { marker: "done" })).toMatchObject({ ok: true });
    expect(await rig.markers()).toContain("done");
    expect(rig.intents().filter((i) => i.action_key === "marker:set:done")).toHaveLength(1);

    expect(await rig.run("clear_marker", { marker: "running" })).toMatchObject({ ok: true });
    expect(await rig.markers()).not.toContain("running");
    expect(rig.intents().map((i) => i.action_key)).toContain("marker:clear:running");
  });

  test("a marker name outside the abstract vocabulary is an action failure, not a throw", async () => {
    const rig = await actionRig();
    expect(await rig.run("set_marker", { marker: "urgent" })).toMatchObject({
      ok: false,
      detail: { reason: "invalid_marker" },
    });
    expect(await rig.run("set_marker", {})).toMatchObject({ ok: false });
  });

  test("a manager-written failed marker and a workflow set_marker failed are one intent", async () => {
    const rig = await actionRig();
    await setMarkerIntent({
      store: rig.store,
      runId: rig.runId,
      source: rig.fx.source,
      issueKey: rig.key,
      marker: "failed",
    });
    expect(await rig.run("set_marker", { marker: "failed" })).toMatchObject({ ok: true });
    expect(rig.intents().filter((i) => i.action_key === "marker:set:failed")).toHaveLength(1);
    expect(await rig.markers()).toContain("failed");
  });
});

describe("post_comment (R2)", () => {
  test("every comment ends with the argonyx-run line and is redacted", async () => {
    const rig = await actionRig();
    const out = await rig.run(
      "post_comment",
      { kind: "text", text: "see password=hunter2hunter2 now" },
      { stepId: "notify", index: 0 },
    );
    expect(out.ok).toBe(true);
    const [body] = await rig.comments();
    expect(body).not.toContain("hunter2hunter2");
    expect(body?.trimEnd().split("\n").at(-1)).toBe(runLine(rig.runId, "comment:text:notify:0"));
  });

  test("running a comment action twice with the same canonical key writes once", async () => {
    const rig = await actionRig();
    const info = { stepId: "notify", index: 0 };
    await rig.run("post_comment", { kind: "text", text: "hello" }, info);
    await rig.run("post_comment", { kind: "text", text: "hello" }, info);
    expect(await rig.comments()).toHaveLength(1);
    expect(rig.intents().filter((i) => i.action_key === "comment:text:notify:0")).toHaveLength(1);
  });

  test("a second text comment from another step or index is its own intent", async () => {
    const rig = await actionRig();
    await rig.run("post_comment", { kind: "text", text: "a" }, { stepId: "notify", index: 0 });
    await rig.run("post_comment", { kind: "text", text: "b" }, { stepId: "notify", index: 1 });
    expect(await rig.comments()).toHaveLength(2);
  });

  test("an unknown kind and the kinds only the engine itself writes are refused", async () => {
    const rig = await actionRig();
    for (const kind of ["bogus", "original_issue", "pause"]) {
      expect(await rig.run("post_comment", { kind, text: "x" })).toMatchObject({
        ok: false,
        detail: { reason: "unsupported_kind" },
      });
    }
    expect(await rig.comments()).toEqual([]);
  });

  test("the plan_summary comment lists tasks, follow-up count and revision number from stored artifacts", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      revision: 2,
      plan: {
        ...PLAN,
        follow_ups: [
          { key: "docs", title: "Document it", body: "# Document it\n", epic: "mvp" },
          { key: "perf", title: "Speed it up", body: "# Speed it up\n", epic: "mvp" },
        ],
      },
    });
    const out = await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    expect(out.ok).toBe(true);
    const [body = ""] = await rig.comments();
    expect(body).toContain("Add a CSV export to the report page.");
    expect(body).toContain("build (builder): implement the export");
    expect(body).toContain("validate (validator): verify the export");
    expect(body).toMatch(/follow-ups?:? 2/i);
    expect(body).toMatch(/revision:? 2/i);
    const key = rig.intents().find((i) => i.action_key.startsWith("comment:plan_summary:"));
    expect(key?.action_key).toMatch(/^comment:plan_summary:[0-9a-f]{12}$/);
    expect(body.trimEnd().split("\n").at(-1)).toBe(runLine(rig.runId, key?.action_key ?? ""));
  });

  test("a plan_summary for a blocked plan carries the summary and numbered questions only", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "blocked",
      summary: "Cannot plan: the export format is unknown.",
      questions: ["Which format?", "Which page?"],
    });
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Cannot plan: the export format is unknown.");
    expect(body).toContain("1. Which format?");
    expect(body).toContain("2. Which page?");
    expect(body).not.toMatch(/revision/i);
  });

  test("a blocked-plan comment and the later accepted-plan comment are different intents; a repeat is not posted twice", async () => {
    const rig = await actionRig();
    const blocked = recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "blocked",
      summary: "blocked",
      questions: ["Which format?"],
    });
    expect(blocked).toBeTruthy();
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    expect(await rig.comments()).toHaveLength(1);
    seedPlan(rig);
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    expect(await rig.comments()).toHaveLength(2);
    expect(
      new Set(
        rig
          .intents()
          .filter((i) => i.action_key.startsWith("comment:plan_summary:"))
          .map((i) => i.action_key),
      ).size,
    ).toBe(2);
  });

  test("plan_summary after a replan that resolves the open question drops the Open questions section (AC1)", async () => {
    const rig = await actionRig();
    recordPlanWithRevisions(rig, { questions: ["Which locale?"] }, [
      { revision: 1, questions: ["Which locale?"] },
      { revision: 2, questions: [] },
    ]);
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Plan revision: 2");
    expect(body).not.toContain("Open questions");
    expect(body).not.toContain("Which locale?");
  });

  test("plan_summary after a replan that raises a new question lists it under the new revision number (AC2)", async () => {
    const rig = await actionRig();
    recordPlanWithRevisions(rig, {}, [
      { revision: 1, questions: [] },
      { revision: 2, questions: ["Which page links to the export?"] },
    ]);
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Open questions:\n1. Which page links to the export?");
    expect(body).toContain("Plan revision: 2");
  });

  test("plan_summary with no replan still lists the original plan's open questions (AC3)", async () => {
    const rig = await actionRig();
    recordPlanWithRevisions(rig, { questions: ["Which locale?"] }, [
      { revision: 1, questions: ["Which locale?"] },
    ]);
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Open questions:\n1. Which locale?");
    expect(body).toContain("Plan revision: 1");
  });

  test("plan_summary for a revision recorded before migration 0004 keeps the stored result's open questions (AC3)", async () => {
    const rig = await actionRig();
    recordPlanWithRevisions(rig, { questions: ["Which locale?"] }, [
      { revision: 1, questions: ["Unrelated per-revision question?"] },
    ]);
    // A revision recorded before the migration has no questions hash: show the export that way.
    const exportRun = rig.store.exportRun.bind(rig.store);
    rig.store.exportRun = (...args: Parameters<typeof exportRun>) => {
      const exported = exportRun(...args);
      return (
        exported && {
          ...exported,
          plan_revisions: exported.plan_revisions.map((p) => ({ ...p, questions_hash: null })),
        }
      );
    };
    await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    const [body = ""] = await rig.comments();
    expect(body).toContain("Open questions:\n1. Which locale?");
    expect(body).not.toContain("Unrelated per-revision question?");
    expect(body).toContain("Plan revision: 1");
  });

  test("intake_questions carries the introduction, the summary and numbered questions", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "intake", "agent", {
      status: "blocked",
      summary: "The issue names no page.",
      questions: ["Which page?", "Which format?"],
    });
    await rig.run("post_comment", { kind: "intake_questions", from: "intake" });
    const [body = ""] = await rig.comments();
    expect(body).toContain(
      "The issue is missing information needed to standardize it. Answer each question in a comment (or add the details to the issue), then remove the needs-human label.",
    );
    expect(body).toContain("The issue names no page.");
    expect(body).toContain("1. Which page?");
    expect(body).toContain("2. Which format?");
    expect(
      rig.intents().some((i) => /^comment:intake_questions:[0-9a-f]{12}$/.test(i.action_key)),
    ).toBe(true);
  });

  test("pull_request carries the PR URL and fails when no PR exists", async () => {
    const rig = await actionRig();
    expect(await rig.run("post_comment", { kind: "pull_request" })).toMatchObject({ ok: false });
    await rig.host.openPullRequest({
      branch: "arg/1-add-export",
      base: "main",
      title: "t",
      body: "b",
    });
    expect(await rig.run("post_comment", { kind: "pull_request" })).toMatchObject({ ok: true });
    const [body = ""] = await rig.comments();
    expect(body).toContain("https://example.test/pr/1");
    expect(rig.intents().map((i) => i.action_key)).toContain("comment:pull_request");
  });

  test("failure carries the reason, origin step and run id, and the limit notice text", async () => {
    const rig = await actionRig();
    const notice = "LIMIT HIT: attempts per step (max_attempts)\nWhere: run x";
    await rig.run(
      "post_comment",
      { kind: "failure" },
      {
        failure: {
          reason: "action_failed:open_pull_request",
          originStepId: "deliver",
          notices: [notice],
        },
      },
    );
    const [body = ""] = await rig.comments();
    expect(body).toContain(`Run ${rig.runId} failed: action_failed:open_pull_request.`);
    expect(body).toContain("Origin step: deliver");
    expect(body).toContain(notice);
    expect(rig.intents().map((i) => i.action_key)).toContain("comment:failure");
    expect(await rig.run("post_comment", { kind: "failure" })).toMatchObject({ ok: false });
  });

  test("the failure comment names the origin step by its workflow path, not its database id", async () => {
    const rig = await actionRig();
    const out = await executeRun(
      { ...rig.deps, actions: rig.registry },
      {
        ...rig.ctx,
        workflow: workflow(
          `name: t
steps:
  - id: deliver
    actions:
      - open_pull_request: { from: plan }
on_failure:
  actions:
    - post_comment: { kind: failure }
`,
          "deliver",
        ),
      },
    );
    expect(out).toMatchObject({ state: "failed", reason: "action_failed:open_pull_request" });
    const origin = rig.store.exportRun(rig.runId)?.steps.find((s) => s.step_key === "deliver");
    if (!origin) throw new Error("no deliver step recorded");
    const [body = ""] = await rig.comments();
    expect(body).toContain(`Origin step: ${origin.path} (deliver)`);
    expect(body).not.toContain(origin.step_id);
  });
});
