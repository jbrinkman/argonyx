import { expect, test } from "vitest";
import { ORIGINAL_ISSUE_INTRO } from "../../src/actions/comments.js";
import { postCommentIntent } from "../../src/runs/projection.js";
import { actionRig, recordStep } from "./rig.js";

const PUNCH_OUT = "[AI] Argonyx paused this issue and needs you to act.";
const FAILURE = "[AI] Argonyx run failed.";
const NOTE = "[AI] Information from Argonyx, nothing to do.";

const firstLine = (body = "") => body.split("\n")[0];

test("[AC1] the first line of every run comment kind is [AI] followed by its kind header", async () => {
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
    {
      failure: { reason: "engine_error", notices: [] },
    },
  );
  const [intake, plan, text, failed] = await rig.comments();
  expect(firstLine(intake)).toBe(PUNCH_OUT);
  expect(firstLine(plan)).toBe(PUNCH_OUT);
  expect(firstLine(text)).toBe(NOTE);
  expect(firstLine(failed)).toBe(FAILURE);
});

test("[AC1] the original-issue note written by update_issue is prefixed too", async () => {
  const rig = await actionRig();
  await postCommentIntent({
    store: rig.store,
    runId: rig.runId,
    source: rig.fx.source,
    issueKey: rig.key,
    actionKey: "comment:original_issue",
    body: ORIGINAL_ISSUE_INTRO,
  });
  const [note = ""] = await rig.comments();
  expect(firstLine(note)).toBe(NOTE);
});

test("[AC4] a run comment whose body already starts with [AI] is stored with one prefix", async () => {
  const rig = await actionRig();
  await postCommentIntent({
    store: rig.store,
    runId: rig.runId,
    source: rig.fx.source,
    issueKey: rig.key,
    actionKey: "comment:text:already",
    body: `${NOTE}\nAlready prefixed.`,
  });
  const [body = ""] = await rig.comments();
  expect(firstLine(body)).toBe(NOTE);
  expect(body).not.toContain("[AI] [AI] ");
});
