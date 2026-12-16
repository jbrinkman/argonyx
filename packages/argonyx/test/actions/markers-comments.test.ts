import { describe, expect, test } from "vitest";
import { WORKFLOW_COMMENT_KINDS } from "../../src/actions/comments.js";
import { executeRun } from "../../src/engine/interpreter.js";
import { setMarkerIntent } from "../../src/runs/projection.js";
import { REPLACE } from "../issues/fixtures.js";
import { workflow } from "../support/engine/harness.js";
import { actionRig, PLAN, recordStep, seedPlan } from "./rig.js";

const runLine = (runId: string, key: string) => `argonyx-run: ${runId}/${key}`;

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

// The first line of every comment is the AI prefix followed by the kind header.
const PUNCH_OUT_HEADER = "[AI] Argonyx paused this issue and needs you to act.";
const FAILURE_HEADER = "[AI] Argonyx run failed.";
const NOTE_HEADER = "[AI] Information from Argonyx, nothing to do.";
/** The text before the Details heading, which holds plain words only. */
const prose = (body: string) => body.split("\nDetails\n")[0] ?? "";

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

  // [AC3] plan_summary is gone: its kind is not offered, and a step naming it is refused with the new name.
  test("[AC3] plan_summary is refused as unsupported_kind, names plan_questions, and posts nothing", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    const out = await rig.run("post_comment", { kind: "plan_summary", from: "plan" });
    expect(out).toMatchObject({ ok: false, detail: { reason: "unsupported_kind" } });
    expect(JSON.stringify(out)).toContain("plan_questions");
    expect(await rig.comments()).toEqual([]);
    expect(WORKFLOW_COMMENT_KINDS).not.toContain("plan_summary");
    expect(WORKFLOW_COMMENT_KINDS).toContain("plan_questions");
  });

  // [AC3] A blocked plan's questions are a punch-out: paused, the summary, numbered questions, how to resume.
  test("[AC3] plan_questions for a blocked plan opens with the punch-out header and lists the summary, numbered questions and resume step", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "blocked",
      summary: "Cannot plan: the export format is unknown.",
      questions: ["Which format?", "Which page?"],
    });
    expect(await rig.run("post_comment", { kind: "plan_questions", from: "plan" })).toMatchObject({
      ok: true,
    });
    const [body = ""] = await rig.comments();
    expect(body.split("\n")[0]).toBe(PUNCH_OUT_HEADER);
    expect(prose(body)).toContain("Cannot plan: the export format is unknown.");
    expect(body).toContain("Questions:\n1. Which format?\n2. Which page?");
    expect(prose(body)).toMatch(/answer/i);
    expect(prose(body)).toContain("remove the needs-human label");
    expect(body).not.toMatch(/revision/i);
    const key = rig.intents().find((i) => i.action_key.startsWith("comment:plan_questions:"));
    expect(key?.action_key).toMatch(/^comment:plan_questions:[0-9a-f]{12}$/);
    expect(body.trimEnd().split("\n").at(-1)).toBe(runLine(rig.runId, key?.action_key ?? ""));
  });

  // [AC3] No comment is posted for an accepted plan: the pull request body is its record.
  test("[AC3] plan_questions for an accepted plan posts nothing and returns a failure", async () => {
    const rig = await actionRig();
    seedPlan(rig);
    expect(await rig.run("post_comment", { kind: "plan_questions", from: "plan" })).toMatchObject({
      ok: false,
      detail: { reason: "no_questions" },
    });
    expect(await rig.comments()).toEqual([]);
  });

  test("[AC3] a repeated plan_questions for the same blocked plan is posted once", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "blocked",
      summary: "blocked",
      questions: ["Which format?"],
    });
    await rig.run("post_comment", { kind: "plan_questions", from: "plan" });
    await rig.run("post_comment", { kind: "plan_questions", from: "plan" });
    expect(await rig.comments()).toHaveLength(1);
  });

  // [AC2] every kind a workflow posts opens with its kind header.
  test("[AC2] every workflow-posted kind opens with its kind header", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "intake", "agent", {
      status: "blocked",
      summary: "The issue names no page.",
      questions: ["Which page?"],
    });
    await rig.run("post_comment", { kind: "intake_questions", from: "intake" });
    recordStep(rig.store, rig.runId, "plan", "plan", {
      status: "blocked",
      summary: "blocked",
      questions: ["Which format?"],
    });
    await rig.run("post_comment", { kind: "plan_questions", from: "plan" });
    await rig.run("post_comment", { kind: "text", text: "Heads up." }, { stepId: "n", index: 0 });
    await rig.run(
      "post_comment",
      { kind: "failure" },
      { failure: { reason: "engine_error", notices: [] } },
    );
    const [intake = "", plan = "", text = "", failed = ""] = await rig.comments();
    expect(intake.split("\n")[0]).toBe(PUNCH_OUT_HEADER);
    expect(plan.split("\n")[0]).toBe(PUNCH_OUT_HEADER);
    expect(text.split("\n")[0]).toBe(NOTE_HEADER);
    expect(failed.split("\n")[0]).toBe(FAILURE_HEADER);
  });

  test("[AC2] a follow_ups note opens with the note header and lists the created issues", async () => {
    const rig = await actionRig();
    seedPlan(rig, {
      plan: {
        ...PLAN,
        follow_ups: [
          {
            key: "docs",
            title: "Document it",
            body: REPLACE("# Add CSV export to the report page", "# Document it"),
            epic: "mvp",
          },
        ],
      },
    });
    expect(await rig.run("create_issues", { from: "plan" })).toMatchObject({ ok: true });
    expect(await rig.run("post_comment", { kind: "follow_ups", from: "plan" })).toMatchObject({
      ok: true,
    });
    const [body = ""] = await rig.comments();
    expect(body.split("\n")[0]).toBe(NOTE_HEADER);
    expect(body).toContain("Document it");
  });

  test("intake_questions is a punch-out: the summary, numbered questions and the resume step follow the header", async () => {
    const rig = await actionRig();
    recordStep(rig.store, rig.runId, "intake", "agent", {
      status: "blocked",
      summary: "The issue names no page.",
      questions: ["Which page?", "Which format?"],
    });
    await rig.run("post_comment", { kind: "intake_questions", from: "intake" });
    const [body = ""] = await rig.comments();
    expect(body.split("\n")[0]).toBe(PUNCH_OUT_HEADER);
    expect(body).toContain("The issue names no page.");
    expect(body).toContain("1. Which page?");
    expect(body).toContain("2. Which format?");
    expect(prose(body)).toContain("remove the needs-human label");
    expect(
      rig.intents().some((i) => /^comment:intake_questions:[0-9a-f]{12}$/.test(i.action_key)),
    ).toBe(true);
  });

  test("a pull_request comment is refused as unsupported_kind and posts nothing, even when a PR exists", async () => {
    const rig = await actionRig();
    await rig.host.openPullRequest({
      branch: "arg/1-add-export",
      base: "main",
      title: "t",
      body: "b",
    });
    expect(await rig.run("post_comment", { kind: "pull_request" })).toMatchObject({
      ok: false,
      detail: { reason: "unsupported_kind" },
    });
    expect(await rig.comments()).toEqual([]);
    expect(rig.intents().map((i) => i.action_key)).not.toContain("comment:pull_request");
  });

  // [AC4] [AC5] [CN2] failure: plain prose first, the retry step, codes only in Details, secrets redacted.
  test("[AC4] [AC5] failure opens with plain prose and says to re-add the trigger; the reason, origin and notices sit in Details", async () => {
    const rig = await actionRig();
    const notice =
      "LIMIT HIT: attempts per step (max_attempts)\nWhere: run x password=hunter2hunter2";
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
    expect(body.split("\n")[0]).toBe(FAILURE_HEADER);
    expect(prose(body)).toContain("A step in the workflow failed while it was running an action.");
    expect(prose(body)).toContain("re-add the trigger label");
    expect(prose(body)).not.toContain("action_failed");
    expect(prose(body)).not.toContain(rig.runId);
    expect(body).toContain("\nDetails\n");
    expect(body).toContain(`Run: ${rig.runId}`);
    expect(body).toContain("Reason: action_failed:open_pull_request");
    expect(body).toContain("Origin step: deliver");
    expect(body).toContain("LIMIT HIT: attempts per step (max_attempts)");
    expect(body).not.toContain("hunter2hunter2");
    expect(rig.intents().map((i) => i.action_key)).toContain("comment:failure");
    expect(await rig.run("post_comment", { kind: "failure" })).toMatchObject({ ok: false });
  });

  test("[AC5] a failure with an unknown reason code gets the generic explanation and the re-add step", async () => {
    const rig = await actionRig();
    await rig.run(
      "post_comment",
      { kind: "failure" },
      { failure: { reason: "mystery_code:xyz", notices: [] } },
    );
    const [body = ""] = await rig.comments();
    expect(prose(body)).not.toContain("mystery_code");
    expect(prose(body)).toContain("unexpected problem");
    expect(prose(body)).toContain("re-add the trigger label");
    expect(body).toContain("Reason: mystery_code:xyz");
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
      - open_pull_request: { plan: plan }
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
